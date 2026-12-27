"""Validation for local source snapshots used by the RAG POC.

Snapshots contain plain text and minimum provenance metadata.  They are local
data, not import boundaries for untrusted internet content: PDF extraction and
its existing resource budgets happen before a snapshot is produced.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SCHEMA_VERSION = 1
MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024
MAX_TEXT_CHARS = 128_000
MAX_AGE_MONTHS = 120
SUPPORTED_KINDS = ("pdf", "explanation", "markdown", "obsidian")
SUPPORTED_LANGUAGES = ("zh", "en", "mixed", "unknown")
DEFAULT_COLLECTION_ID = "default"

_SOURCE_ID = re.compile(r"^(pdf|explanation|markdown|obsidian):[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$")
_SHA256 = re.compile(r"^sha256:[0-9a-f]{64}$")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_PATH_SEPARATOR = re.compile(r"[/\\]")
_COLLECTION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")


class SnapshotError(ValueError):
    """The source snapshot is malformed or violates the POC contract."""


def sha256_text(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


@dataclass(frozen=True)
class SourceSnapshot:
    schema_version: int
    kind: str
    source_id: str
    title: str
    language: str
    age_min_months: int | None
    age_max_months: int | None
    rights_confirmed: bool
    rights_note: str | None
    original_file_name: str | None
    source_hash: str | None
    page_count: int
    page_by_line: tuple[int, ...] | None
    text: str
    text_hash: str
    collection_ids: tuple[str, ...] = ()
    concept_ids: tuple[str, ...] = ()

    @property
    def char_count(self) -> int:
        return len(self.text)


def _optional_text(raw: dict[str, Any], name: str, *, max_length: int) -> str | None:
    value = raw.get(name)
    if value is None:
        return None
    if not isinstance(value, str):
        raise SnapshotError(f"{name} 必须是字符串或 null。")
    value = value.strip()
    if len(value) > max_length:
        raise SnapshotError(f"{name} 超过长度上限。")
    if _CONTROL.search(value):
        raise SnapshotError(f"{name} 含有不允许的控制字符。")
    return value or None


def validate_snapshot(raw: Any) -> SourceSnapshot:
    if not isinstance(raw, dict):
        raise SnapshotError("快照必须是 JSON 对象。")
    if raw.get("schema_version") != SCHEMA_VERSION:
        raise SnapshotError("快照 schema_version 不受支持。")

    kind = raw.get("kind")
    if kind not in SUPPORTED_KINDS:
        raise SnapshotError("kind 只能是 pdf、explanation、markdown 或 obsidian。")

    source_id = raw.get("source_id")
    if not isinstance(source_id, str) or not _SOURCE_ID.fullmatch(source_id):
        raise SnapshotError("source_id 格式不正确；必须带与 kind 一致的前缀。")
    if not source_id.startswith(f"{kind}:"):
        raise SnapshotError("source_id 前缀必须与 kind 一致。")

    title = raw.get("title")
    if not isinstance(title, str):
        raise SnapshotError("title 必须是字符串。")
    title = title.strip()
    if not title or len(title) > 200 or _CONTROL.search(title):
        raise SnapshotError("title 不能为空、超过 200 字符或包含控制字符。")

    language = raw.get("language", "unknown")
    if language not in SUPPORTED_LANGUAGES:
        raise SnapshotError("language 只能是 zh、en、mixed 或 unknown。")

    age_min = raw.get("age_min_months")
    age_max = raw.get("age_max_months")
    for name, value in (("age_min_months", age_min), ("age_max_months", age_max)):
        if value is not None and (not _is_int(value) or not 0 <= value <= MAX_AGE_MONTHS):
            raise SnapshotError(f"{name} 必须是 0–{MAX_AGE_MONTHS} 的整数或 null。")
    if age_min is not None and age_max is not None and age_min > age_max:
        raise SnapshotError("age_min_months 不能大于 age_max_months。")

    if raw.get("rights_confirmed") is not True:
        raise SnapshotError("必须由家长确认使用权（rights_confirmed: true）。")
    rights_note = _optional_text(raw, "rights_note", max_length=500)

    original_file_name = _optional_text(raw, "original_file_name", max_length=240)
    if original_file_name is not None and _PATH_SEPARATOR.search(original_file_name):
        raise SnapshotError("original_file_name 只能保存文件名，不能包含目录路径。")

    source_hash = raw.get("source_hash")
    if source_hash is not None and (
        not isinstance(source_hash, str)
        or not 8 <= len(source_hash) <= 160
        or _CONTROL.search(source_hash)
    ):
        raise SnapshotError("source_hash 格式不正确。")

    text = raw.get("text")
    if not isinstance(text, str) or not text.strip():
        raise SnapshotError("快照正文不能为空。")
    if len(text) > MAX_TEXT_CHARS:
        raise SnapshotError(f"快照正文超过 {MAX_TEXT_CHARS} 字符上限。")
    if "\x00" in text:
        raise SnapshotError("快照正文不能包含 NUL 字符。")

    text_hash = raw.get("text_hash")
    if not isinstance(text_hash, str) or not _SHA256.fullmatch(text_hash):
        raise SnapshotError("text_hash 必须是 sha256:<64 位小写十六进制>。")
    if text_hash != sha256_text(text):
        raise SnapshotError("text_hash 与快照正文不一致。")

    page_count = raw.get("page_count")
    if not _is_int(page_count):
        raise SnapshotError("page_count 必须是整数。")

    page_by_line: tuple[int, ...] | None = None
    if kind == "pdf":
        if not 1 <= page_count <= 80:
            raise SnapshotError("PDF 快照 page_count 必须在 1–80 之间。")
        raw_lines = raw.get("page_by_line")
        if not isinstance(raw_lines, list) or not raw_lines:
            raise SnapshotError("PDF 快照必须提供 page_by_line。")
        if any(not _is_int(page) or page < 0 or page > page_count for page in raw_lines):
            raise SnapshotError("page_by_line 含有无效页码。")
        if len(raw_lines) != len(text.split("\n")):
            raise SnapshotError("page_by_line 行数必须与 text 的行数一致。")
        if not any(page > 0 for page in raw_lines):
            raise SnapshotError("PDF 快照没有任何有文本的行。")
        page_by_line = tuple(raw_lines)
    else:
        if page_count != 0:
            raise SnapshotError("非 PDF 快照的 page_count 必须为 0。")
        raw_lines = raw.get("page_by_line")
        if raw_lines not in (None, []):
            raise SnapshotError("非 PDF 快照不能提供 page_by_line。")

    raw_collections = raw.get("collection_ids", [])
    if not isinstance(raw_collections, list) or len(raw_collections) > 20:
        raise SnapshotError("collection_ids 必须是最多 20 项的字符串列表。")
    collection_ids: list[str] = []
    for value in raw_collections:
        if not isinstance(value, str) or not _COLLECTION_ID.fullmatch(value):
            raise SnapshotError("collection_ids 含有无效标识。")
        if value not in collection_ids:
            collection_ids.append(value)

    raw_concepts = raw.get("concept_ids", [])
    if not isinstance(raw_concepts, list) or len(raw_concepts) > 20:
        raise SnapshotError("concept_ids 必须是最多 20 项的字符串列表。")
    concept_ids: list[str] = []
    for value in raw_concepts:
        if not isinstance(value, str):
            raise SnapshotError("concept_ids 含有无效标识。")
        value = value.strip()
        if not value or len(value) > 120 or _CONTROL.search(value):
            raise SnapshotError("concept_ids 含有无效标识。")
        if value not in concept_ids:
            concept_ids.append(value)

    return SourceSnapshot(
        schema_version=SCHEMA_VERSION,
        kind=kind,
        source_id=source_id,
        title=title,
        language=language,
        age_min_months=age_min,
        age_max_months=age_max,
        rights_confirmed=True,
        rights_note=rights_note,
        original_file_name=original_file_name,
        source_hash=source_hash,
        page_count=page_count,
        page_by_line=page_by_line,
        text=text,
        text_hash=text_hash,
        collection_ids=tuple(collection_ids),
        concept_ids=tuple(concept_ids),
    )


def load_snapshot_file(path: str | Path) -> SourceSnapshot:
    snapshot_path = Path(path)
    try:
        size = snapshot_path.stat().st_size
    except OSError as error:
        raise SnapshotError(f"无法读取快照文件：{snapshot_path}") from error
    if size > MAX_SNAPSHOT_BYTES:
        raise SnapshotError("快照文件超过 2MB 上限。")
    try:
        raw = json.loads(snapshot_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise SnapshotError(f"快照不是有效的 UTF-8 JSON：{snapshot_path.name}") from error
    return validate_snapshot(raw)
