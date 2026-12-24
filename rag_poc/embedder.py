"""Local-only embedding adapter for the RAG POC.

The model is downloaded only when the caller explicitly passes
``allow_download=True``.  Queries and documents never call a hosted embedding
API, and normal operation loads the pinned local snapshot with networking
disabled.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Sequence

DEFAULT_MODEL_ID = "BAAI/bge-m3"
_HEX_REVISION = re.compile(r"^[0-9a-f]{40,64}$")


class EmbedderUnavailable(RuntimeError):
    """The local embedding model or requested device is unavailable."""


@dataclass(frozen=True)
class EmbeddingInfo:
    model_id: str
    revision: str | None
    dimension: int
    normalized: bool
    device: str


class LocalBgeM3Embedder:
    """SentenceTransformer adapter with lazy dependency imports."""

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL_ID,
        *,
        device: str = "auto",
        batch_size: int = 16,
        allow_download: bool = False,
    ) -> None:
        if not 1 <= batch_size <= 128:
            raise ValueError("batch_size 必须在 1–128 之间。")

        try:
            import torch
            from huggingface_hub import snapshot_download
            from sentence_transformers import SentenceTransformer
        except ImportError as error:
            raise EmbedderUnavailable(
                "缺少本地 embedding 依赖；请按 docs/rag-poc/README.md 创建 POC 虚拟环境。"
            ) from error

        if device == "auto":
            resolved_device = "cuda" if torch.cuda.is_available() else "cpu"
        else:
            resolved_device = device
        if resolved_device.startswith("cuda") and not torch.cuda.is_available():
            raise EmbedderUnavailable("请求了 CUDA，但 PyTorch 看不到可用显卡。")
        if not (resolved_device == "cpu" or resolved_device.startswith("cuda")):
            raise ValueError("device 只能是 auto、cpu 或 cuda[:编号]。")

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
                    raise EmbedderUnavailable(f"无法下载本地 embedding 模型：{error}") from error
                raise EmbedderUnavailable(
                    "本地模型缓存里没有该 embedding。首次使用请显式加 --allow-model-download，"
                    "之后会固定使用本地缓存。"
                ) from error
            model_source = snapshot
            candidate_revision = Path(snapshot).name
            if _HEX_REVISION.fullmatch(candidate_revision):
                revision = candidate_revision

        try:
            self.model = SentenceTransformer(
                model_source,
                device=resolved_device,
                local_files_only=True,
            )
            get_dimension = getattr(self.model, "get_embedding_dimension", None)
            dimension = get_dimension() if callable(get_dimension) else self.model.get_sentence_embedding_dimension()
            if not isinstance(dimension, int) or dimension <= 0:
                raise RuntimeError("模型返回了无效的向量维度。")
        except Exception as error:
            raise EmbedderUnavailable(f"无法在本机加载 embedding 模型：{error}") from error

        self.batch_size = batch_size
        self._info = EmbeddingInfo(
            model_id=model_id,
            revision=revision,
            dimension=dimension,
            normalized=True,
            device=str(self.model.device),
        )

    @property
    def info(self) -> EmbeddingInfo:
        return self._info

    def encode(self, texts: Sequence[str]) -> Any:
        if not texts:
            raise ValueError("没有可生成向量的文本。")
        if any(not isinstance(text, str) or not text for text in texts):
            raise ValueError("向量输入必须是非空字符串。")
        import numpy as numpy

        vectors = self.model.encode(
            list(texts),
            batch_size=self.batch_size,
            show_progress_bar=False,
            normalize_embeddings=True,
            convert_to_numpy=True,
        )
        array = numpy.asarray(vectors, dtype=numpy.float32)
        expected = (len(texts), self._info.dimension)
        if array.shape != expected:
            raise RuntimeError(f"embedding 输出形状异常：{array.shape} != {expected}")
        if not numpy.isfinite(array).all():
            raise RuntimeError("embedding 输出包含非有限数值。")
        norms = numpy.linalg.norm(array, axis=1)
        if not numpy.allclose(norms, numpy.ones_like(norms), rtol=0.0, atol=2e-3):
            raise RuntimeError("embedding 输出没有正确归一化。")
        return array
