"""Killable local embedding worker for warm, bounded runtime queries.

Offline building may load the embedding model in-process.  Runtime queries use
a separate process and a loopback-only, token-authenticated socket so a slow
inference can be terminated at the vector budget without accumulating threads.
The socket transport also avoids inheriting OS pipes in restricted shells.
"""

from __future__ import annotations

import json
import multiprocessing
import secrets
import socket
import time
from dataclasses import asdict
from typing import Any

from .embedder import DEFAULT_MODEL_ID, EmbeddingInfo, LocalBgeM3Embedder


class EmbeddingClientUnavailable(RuntimeError):
    """The warm embedding worker is not available."""


class EmbeddingTimeout(EmbeddingClientUnavailable):
    """The warm embedding worker exceeded its per-query budget."""


def _send_json(writer: Any, payload: dict[str, Any]) -> None:
    writer.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    writer.flush()


def _worker_main(host: str, port: int, token: str, options: dict[str, Any]) -> None:
    try:
        connection = socket.create_connection((host, port), timeout=10.0)
        reader = connection.makefile("r", encoding="utf-8", newline="\n")
        writer = connection.makefile("w", encoding="utf-8", newline="\n")
    except OSError:
        return
    try:
        _send_json(writer, {"type": "hello", "token": token})
        embedder = LocalBgeM3Embedder(
            options["model_id"],
            device=options["device"],
            batch_size=options["batch_size"],
            allow_download=options.get("allow_download", False),
        )
        # Pay CUDA/kernel and allocator warm-up inside the cold-start budget,
        # never inside the 300ms per-query vector budget.
        embedder.encode(["本地检索预热"])
        _send_json(writer, {"type": "ready", "info": asdict(embedder.info)})
        for line in reader:
            if not line.strip():
                continue
            try:
                message = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(message, dict):
                continue
            if message.get("type") == "stop":
                break
            if message.get("type") != "encode":
                continue
            request_id = message.get("id")
            try:
                encoded = embedder.encode(message.get("texts", []))
                _send_json(
                    writer,
                    {
                        "type": "ok",
                        "id": request_id,
                        "vectors": [[float(item) for item in row] for row in encoded],
                    },
                )
            except Exception as error:
                _send_json(
                    writer,
                    {
                        "type": "error",
                        "id": request_id,
                        "message": f"{type(error).__name__}: {error}",
                    },
                )
    except BaseException as error:
        try:
            _send_json(
                writer,
                {"type": "error", "message": f"{type(error).__name__}: {error}"},
            )
        except Exception:
            pass
    finally:
        for handle in (reader, writer, connection):
            try:
                handle.close()
            except OSError:
                pass


class EmbeddingWorkerClient:
    """Parent-side handle for one warm, kill-on-timeout embedding worker."""

    def __init__(
        self,
        *,
        model_id: str = DEFAULT_MODEL_ID,
        device: str = "auto",
        batch_size: int = 16,
        allow_download: bool = False,
        startup_timeout_ms: int = 120_000,
    ) -> None:
        if startup_timeout_ms <= 0:
            raise ValueError("startup_timeout_ms 必须大于 0。")
        self.info: EmbeddingInfo
        self._socket: socket.socket | None = None
        self._reader: Any = None
        self._writer: Any = None
        self._process: Any = None
        self._dead = True
        self._next_id = 1

        listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        host, port = listener.getsockname()
        token = secrets.token_hex(24)
        context = multiprocessing.get_context("spawn")
        process = context.Process(
            target=_worker_main,
            args=(
                host,
                port,
                token,
                {
                    "model_id": model_id,
                    "device": device,
                    "batch_size": batch_size,
                    "allow_download": allow_download,
                },
            ),
            daemon=True,
        )
        process.start()
        self._process = process
        try:
            accepted, accepted_reader = self._accept_worker(listener, token, startup_timeout_ms)
        except Exception:
            try:
                listener.close()
            except OSError:
                pass
            self._kill()
            raise
        listener.close()
        self._socket = accepted
        try:
            self._reader = accepted_reader
            self._writer = accepted.makefile("w", encoding="utf-8", newline="\n")
            accepted.settimeout(startup_timeout_ms / 1000.0)
            ready_line = self._reader.readline()
            if not ready_line:
                raise EmbeddingClientUnavailable("本地 embedding worker 在加载模型时退出。")
            message = json.loads(ready_line)
        except (OSError, ValueError, json.JSONDecodeError, EmbeddingClientUnavailable) as error:
            self._kill()
            if isinstance(error, EmbeddingClientUnavailable):
                raise
            raise EmbeddingClientUnavailable("本地 embedding worker 启动失败。") from error
        if message.get("type") != "ready":
            self._kill()
            raise EmbeddingClientUnavailable(
                f"本地 embedding worker 启动失败：{message.get('message', '未知错误')}"
            )
        payload = message.get("info", {})
        self.info = EmbeddingInfo(
            model_id=str(payload["model_id"]),
            revision=payload.get("revision"),
            dimension=int(payload["dimension"]),
            normalized=bool(payload["normalized"]),
            device=str(payload["device"]),
        )
        accepted.settimeout(None)
        self._dead = False

    def _accept_worker(
        self, listener: socket.socket, token: str, timeout_ms: int
    ) -> tuple[socket.socket, Any]:
        deadline = time.monotonic() + timeout_ms / 1000.0
        listener.settimeout(0.2)
        while time.monotonic() < deadline:
            try:
                connection, _address = listener.accept()
            except socket.timeout:
                if self._process is not None and not self._process.is_alive():
                    raise EmbeddingClientUnavailable("本地 embedding worker 启动时退出。")
                continue
            except OSError as error:
                raise EmbeddingClientUnavailable("无法连接本地 embedding worker。") from error
            remaining = max(0.001, deadline - time.monotonic())
            connection.settimeout(remaining)
            reader = connection.makefile("r", encoding="utf-8", newline="\n")
            try:
                hello = json.loads(reader.readline())
            except (OSError, ValueError, json.JSONDecodeError) as error:
                reader.close()
                connection.close()
                raise EmbeddingClientUnavailable("本地 embedding worker 握手失败。") from error
            if not isinstance(hello, dict) or hello.get("type") != "hello":
                reader.close()
                connection.close()
                continue
            if not secrets.compare_digest(str(hello.get("token", "")), token):
                reader.close()
                connection.close()
                continue
            return connection, reader
        raise EmbeddingClientUnavailable("本地 embedding worker 启动超时。")

    def encode_query(self, text: str, timeout_ms: int) -> list[float]:
        if self._dead or self._socket is None or self._reader is None or self._writer is None:
            raise EmbeddingClientUnavailable("本地 embedding worker 已停止。")
        request_id = self._next_id
        self._next_id += 1
        try:
            self._socket.settimeout(max(1, timeout_ms) / 1000.0)
            _send_json(self._writer, {"type": "encode", "id": request_id, "texts": [text]})
            line = self._reader.readline()
        except (TimeoutError, socket.timeout) as error:
            self._kill()
            raise EmbeddingTimeout("本地 embedding 超过向量时间预算。") from error
        except (BrokenPipeError, OSError) as error:
            self._kill()
            raise EmbeddingClientUnavailable("本地 embedding worker 连接中断。") from error
        if not line:
            self._kill()
            raise EmbeddingClientUnavailable("本地 embedding worker 连接中断。")
        try:
            message = json.loads(line)
        except json.JSONDecodeError as error:
            self._kill()
            raise EmbeddingClientUnavailable("本地 embedding worker 返回了无效数据。") from error
        if message.get("type") == "ok" and message.get("id") == request_id:
            vectors = message.get("vectors")
            if (
                not isinstance(vectors, list)
                or len(vectors) != 1
                or len(vectors[0]) != self.info.dimension
            ):
                self._kill()
                raise EmbeddingClientUnavailable("本地 embedding worker 返回了异常向量。")
            return [float(item) for item in vectors[0]]
        if message.get("type") == "error":
            raise EmbeddingClientUnavailable(
                f"本地 embedding 查询失败：{message.get('message', '未知错误')}"
            )
        self._kill()
        raise EmbeddingClientUnavailable("本地 embedding worker 返回了无法识别的响应。")

    def _kill(self) -> None:
        self._dead = True
        for name in ("_reader", "_writer", "_socket"):
            handle = getattr(self, name, None)
            setattr(self, name, None)
            if handle is not None:
                try:
                    handle.close()
                except OSError:
                    pass
        process = self._process
        self._process = None
        if process is not None:
            try:
                if process.is_alive():
                    process.terminate()
            except (OSError, ValueError):
                pass
            try:
                process.join(timeout=3.0)
            except (OSError, ValueError):
                pass

    def close(self) -> None:
        process = self._process
        if process is not None and not self._dead and self._writer is not None and self._socket is not None:
            try:
                self._socket.settimeout(0.5)
                _send_json(self._writer, {"type": "stop"})
            except (BrokenPipeError, OSError):
                pass
            try:
                process.join(timeout=2.0)
            except (OSError, ValueError):
                pass
        self._kill()

    def __enter__(self) -> "EmbeddingWorkerClient":
        return self

    def __exit__(self, _exc_type: Any, _exc: Any, _tb: Any) -> None:
        self.close()
