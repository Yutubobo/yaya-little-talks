from __future__ import annotations

import hashlib
import math
from typing import Any

from rag_poc.embedder import EmbeddingInfo
from rag_poc.snapshot import validate_snapshot, sha256_text


def make_snapshot_dict(
    *,
    kind: str = "pdf",
    source_id: str | None = None,
    title: str = "测试资料",
    pages: list[str] | None = None,
    text: str | None = None,
    page_count: int | None = None,
    page_by_line: list[int] | None = None,
    language: str = "mixed",
    collection_ids: list[str] | None = None,
    concept_ids: list[str] | None = None,
) -> dict[str, Any]:
    if kind == "pdf":
        if pages is None:
            pages = ["# Title\nHello there. 小狗在这里。"]
        lines: list[str] = []
        mapping: list[int] = []
        for page_number, page in enumerate(pages, start=1):
            if lines:
                lines.append("")
                mapping.append(0)
            page_lines = page.split("\n")
            lines.extend(page_lines)
            mapping.extend([page_number] * len(page_lines))
        text = "\n".join(lines)
        page_by_line = mapping
        page_count = len(pages)
        if source_id is None:
            source_id = "pdf:sha256:" + "1" * 64
    else:
        if text is None:
            text = "这是一个固定的知识点解释。"
        page_by_line = []
        page_count = 0
        if source_id is None:
            source_id = "explanation:test-basic"
    snapshot = {
        "schema_version": 1,
        "kind": kind,
        "source_id": source_id,
        "title": title,
        "language": language,
        "age_min_months": 23,
        "age_max_months": 36,
        "rights_confirmed": True,
        "rights_note": "测试用自编资料",
        "original_file_name": "fixture.pdf" if kind == "pdf" else None,
        "source_hash": "sha256:" + "a" * 64 if kind == "pdf" else None,
        "page_count": page_count,
        "page_by_line": page_by_line,
        "text": text,
        "text_hash": sha256_text(text),
    }
    if collection_ids is not None:
        snapshot["collection_ids"] = collection_ids
    if concept_ids is not None:
        snapshot["concept_ids"] = concept_ids
    return snapshot


def make_snapshot(**kwargs: Any):
    return validate_snapshot(make_snapshot_dict(**kwargs))


class FakeEmbedder:
    def __init__(self, info: EmbeddingInfo | None = None) -> None:
        self.info = info or EmbeddingInfo(
            model_id="fake-embedder",
            revision="fixture-rev1",
            dimension=8,
            normalized=True,
            device="cpu",
        )
        self.calls = 0

    def encode(self, texts):
        self.calls += 1
        rows = []
        for text in texts:
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            values = [((digest[index] / 255.0) * 2.0) - 1.0 for index in range(self.info.dimension)]
            norm = math.sqrt(sum(value * value for value in values))
            rows.append([value / norm for value in values])
        return rows
