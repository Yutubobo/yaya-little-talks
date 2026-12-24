from __future__ import annotations

from typing import Any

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
    return {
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


def make_snapshot(**kwargs: Any):
    return validate_snapshot(make_snapshot_dict(**kwargs))
