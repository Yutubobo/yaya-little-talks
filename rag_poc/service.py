"""Loopback-only HTTP adapter for the local RAG POC.

This is the formal bridge behind the feature-flagged ``/api/knowledge/search``
route. It is intentionally stdlib-only on top of the existing POC modules:
token required, loopback bind only, no CORS, bounded body, no query logging.
"""

from __future__ import annotations

import hmac
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from .search import SearchOptions, search_index
from .store import StoreError, describe_database

MAX_BODY_BYTES = 16 * 1024


class ServiceRequestError(ValueError):
    """A client sent an invalid search payload."""


class KnowledgeBackend:
    def __init__(
        self,
        db_path: str | Path,
        *,
        embedder: Any = None,
        embedder_unavailable_reason: str | None = None,
        reranker: Any = None,
        reranker_unavailable_reason: str | None = None,
    ) -> None:
        self.db_path = str(db_path)
        self.embedder = embedder
        self.embedder_unavailable_reason = embedder_unavailable_reason
        self.embedding_ready = embedder is not None
        self.embedding_device = getattr(getattr(embedder, "info", None), "device", None)
        self.embedding_reason = embedder_unavailable_reason
        self.reranker = reranker
        self.reranker_unavailable_reason = reranker_unavailable_reason
        self.rerank_ready = reranker is not None

    def search(self, payload: dict[str, Any]) -> dict[str, Any]:
        options = SearchOptions(
            mode="hybrid",
            top_k=int(payload.get("top_k", 5)),
            language=payload.get("language"),
            age_months=payload.get("age_months"),
            collection_ids=tuple(payload.get("collection_ids", ())),
            source_ids=tuple(payload.get("source_ids", ())),
            concept_ids=tuple(payload.get("concept_ids", ())),
            rerank=bool(payload.get("rerank", False)),
        )
        return search_index(
            self.db_path,
            str(payload["query"]),
            options=options,
            embedder=self.embedder,
            embedder_unavailable_reason=self.embedder_unavailable_reason,
            reranker=self.reranker,
            reranker_unavailable_reason=self.reranker_unavailable_reason,
        )

    def health(self) -> dict[str, Any]:
        status = describe_database(self.db_path)
        return {
            "status": "ok",
            "ready": True,
            "generation_id": status["active_generation"]["generation_id"],
            "embedding_ready": self.embedding_ready,
            "embedding_device": self.embedding_device,
            "embedding_reason": self.embedding_reason,
            "rerank_ready": self.rerank_ready,
        }


def validate_service_search(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ServiceRequestError("请求必须是 JSON 对象。")
    allowed = {"query", "top_k", "language", "age_months", "source_ids", "collection_ids", "concept_ids", "rerank"}
    if any(key not in allowed for key in raw):
        raise ServiceRequestError("请求包含不支持的字段。")
    query = raw.get("query")
    if not isinstance(query, str):
        raise ServiceRequestError("query 必须是字符串。")
    query = " ".join(query.split())
    if not query or len(query) > 300 or any(ord(char) < 32 or ord(char) == 127 for char in query):
        raise ServiceRequestError("query 不能为空、不能超过 300 字符且不能含控制字符。")
    top_k = raw.get("top_k", 5)
    if not isinstance(top_k, int) or isinstance(top_k, bool) or not 1 <= top_k <= 20:
        raise ServiceRequestError("top_k 必须是 1–20 的整数。")
    language = raw.get("language")
    if language is not None and language not in ("zh", "en", "mixed", "unknown"):
        raise ServiceRequestError("language 不受支持。")
    age_months = raw.get("age_months")
    if age_months is not None and (
        not isinstance(age_months, int)
        or isinstance(age_months, bool)
        or not 0 <= age_months <= 120
    ):
        raise ServiceRequestError("age_months 必须是 0–120 的整数。")
    source_ids = raw.get("source_ids", [])
    if (
        not isinstance(source_ids, list)
        or len(source_ids) > 20
        or any(not isinstance(item, str) or not item or len(item) > 200 for item in source_ids)
    ):
        raise ServiceRequestError("source_ids 格式不正确。")
    collection_ids = raw.get("collection_ids", [])
    if (
        not isinstance(collection_ids, list)
        or len(collection_ids) > 20
        or any(
            not isinstance(item, str)
            or not item
            or len(item) > 80
            or any(char not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-" for char in item)
            for item in collection_ids
        )
    ):
        raise ServiceRequestError("collection_ids 格式不正确。")
    rerank = raw.get("rerank", False)
    if not isinstance(rerank, bool):
        raise ServiceRequestError("rerank 必须是布尔值。")
    concept_ids = raw.get("concept_ids", [])
    if (
        not isinstance(concept_ids, list)
        or len(concept_ids) > 20
        or any(
            not isinstance(item, str)
            or not item.strip()
            or len(item) > 120
            or any(ord(char) < 32 or ord(char) == 127 for char in item)
            for item in concept_ids
        )
    ):
        raise ServiceRequestError("concept_ids 格式不正确。")
    return {
        "query": query,
        "top_k": top_k,
        "language": language,
        "age_months": age_months,
        "source_ids": source_ids,
        "collection_ids": collection_ids,
        "concept_ids": concept_ids,
        "rerank": rerank,
    }


class KnowledgeRequestHandler(BaseHTTPRequestHandler):
    server_version = "YayaKnowledgePOC/1.0"
    sys_version = ""
    timeout = 10

    def log_message(self, _format: str, *_args: Any) -> None:
        # Never let BaseHTTPRequestHandler log request lines or headers.
        return

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self) -> bool:
        supplied = self.headers.get("X-Yaya-Knowledge-Token", "")
        expected = str(getattr(self.server, "token", ""))
        if not expected or not supplied or not hmac.compare_digest(supplied, expected):
            self._send_json(401, {"error": {"code": "unauthorized", "message": "知识服务密钥不正确。"}})
            return False
        return True

    def _route_path(self) -> str:
        return urlsplit(self.path).path

    def do_GET(self) -> None:
        if self._route_path() != "/health":
            self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在。"}})
            return
        if not self._authorized():
            return
        backend: KnowledgeBackend = self.server.backend  # type: ignore[attr-defined]
        try:
            self._send_json(200, backend.health())
        except StoreError:
            self._send_json(503, {"error": {"code": "service_not_ready", "message": "知识服务尚未就绪。"}})

    def do_POST(self) -> None:
        if self._route_path() != "/search":
            self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在。"}})
            return
        if not self._authorized():
            return
        content_type = self.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if content_type != "application/json":
            self._send_json(415, {"error": {"code": "unsupported_media_type", "message": "只接受 application/json。"}})
            return
        length_header = self.headers.get("Content-Length")
        try:
            length = int(length_header) if length_header is not None else -1
        except ValueError:
            length = -1
        if length < 0:
            self._send_json(411, {"error": {"code": "length_required", "message": "缺少请求体长度。"}})
            return
        if length > MAX_BODY_BYTES:
            self._send_json(413, {"error": {"code": "payload_too_large", "message": "请求体过大。"}})
            return
        try:
            raw = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeError, json.JSONDecodeError):
            self._send_json(400, {"error": {"code": "invalid_json", "message": "请求不是有效的 JSON。"}})
            return
        try:
            payload = validate_service_search(raw)
            backend: KnowledgeBackend = self.server.backend  # type: ignore[attr-defined]
            result = backend.search(payload)
        except ServiceRequestError as error:
            self._send_json(400, {"error": {"code": "invalid_request", "message": str(error)}})
            return
        except StoreError:
            self._send_json(503, {"error": {"code": "service_not_ready", "message": "知识服务尚未就绪。"}})
            return
        except Exception:
            # Local CLI errors may contain paths or model internals; never echo them.
            self._send_json(500, {"error": {"code": "internal_error", "message": "知识检索处理失败。"}})
            return
        self._send_json(200, result)


def create_server(
    host: str,
    port: int,
    token: str,
    backend: KnowledgeBackend,
) -> HTTPServer:
    if host != "127.0.0.1":
        raise ValueError("RAG POC 服务只允许绑定 127.0.0.1。")
    if not token:
        raise ValueError("RAG POC 服务必须配置非空密钥。")
    server = HTTPServer((host, port), KnowledgeRequestHandler)
    server.backend = backend  # type: ignore[attr-defined]
    server.token = token  # type: ignore[attr-defined]
    return server


def serve_forever(server: HTTPServer) -> None:
    try:
        server.serve_forever(poll_interval=0.25)
    finally:
        server.server_close()
