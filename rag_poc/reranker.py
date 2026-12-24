"""Optional local BGE reranker for the RAG POC.

Loaded only when explicitly requested; it never downloads at runtime and never
replaces the RRF result if unavailable.  First-call CUDA warm-up is paid in the
constructor so it is excluded from query latency measurements.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

DEFAULT_RERANKER_MODEL = "BAAI/bge-reranker-v2-m3"
_HEX_REVISION = re.compile(r"^[0-9a-f]{40,64}$")


class RerankerUnavailable(RuntimeError):
    """The optional local reranker cannot be loaded."""


@dataclass(frozen=True)
class RerankerInfo:
    model_id: str
    revision: str | None
    device: str
    max_length: int


class LocalBgeReranker:
    def __init__(
        self,
        model_id: str = DEFAULT_RERANKER_MODEL,
        *,
        device: str = "auto",
        max_length: int = 512,
        batch_size: int = 8,
        allow_download: bool = False,
    ) -> None:
        if not 1 <= batch_size <= 64:
            raise ValueError("reranker batch_size 必须在 1–64 之间。")
        if not 64 <= max_length <= 8192:
            raise ValueError("reranker max_length 必须在 64–8192 之间。")
        try:
            import torch
            from huggingface_hub import snapshot_download
            from sentence_transformers import CrossEncoder
        except ImportError as error:
            raise RerankerUnavailable("缺少本地 reranker 依赖。") from error

        if device == "auto":
            resolved_device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            resolved_device = device
        if resolved_device.startswith("cuda") and not torch.cuda.is_available():
            raise RerankerUnavailable("请求了 CUDA，但 PyTorch 看不到可用显卡。")
        if not (resolved_device == "cpu" or resolved_device.startswith("cuda")):
            raise ValueError("reranker device 只能是 auto、cpu 或 cuda[:编号]。")

        local_path = Path(model_id).expanduser()
        revision: str | None = None
        if local_path.is_dir():
            model_source = str(local_path.resolve())
        else:
            try:
                snapshot = snapshot_download(
                    repo_id=model_id,
                    local_files_only=not allow_download,
                )
            except Exception as error:
                if allow_download:
                    raise RerankerUnavailable(f"无法下载 reranker 模型：{error}") from error
                raise RerankerUnavailable(
                    "本地模型缓存里没有该 reranker。首次使用请显式加 --allow-reranker-download。"
                ) from error
            model_source = snapshot
            candidate_revision = Path(snapshot).name
            if _HEX_REVISION.fullmatch(candidate_revision):
                revision = candidate_revision

        try:
            model_kwargs = {"torch_dtype": torch.float16} if resolved_device.startswith("cuda") else None
            self.model = CrossEncoder(
                model_source,
                device=resolved_device,
                model_kwargs=model_kwargs,
                max_length=max_length,
            )
            # Warm up CUDA kernels outside the search latency budget.
            self.model.predict(
                [("warm up", "warm up")],
                batch_size=1,
                show_progress_bar=False,
            )
        except Exception as error:
            raise RerankerUnavailable(f"无法在本机加载 reranker 模型：{error}") from error
        self.batch_size = batch_size
        self._info = RerankerInfo(
            model_id=model_id,
            revision=revision,
            device=str(self.model.device),
            max_length=max_length,
        )

    @property
    def info(self) -> RerankerInfo:
        return self._info

    def rerank(self, query: str, documents: Sequence[str]) -> list[float]:
        if not documents:
            return []
        pairs = [(query, document) for document in documents]
        scores: Any = self.model.predict(
            pairs,
            batch_size=self.batch_size,
            show_progress_bar=False,
        )
        values = [float(score) for score in scores]
        if len(values) != len(documents):
            raise RerankerUnavailable("reranker 返回数量与候选数量不一致。")
        return values
