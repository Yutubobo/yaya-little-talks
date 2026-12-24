"""Deterministic, page-preserving chunking for local RAG POC snapshots."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from typing import Iterator, Sequence

from .snapshot import SourceSnapshot

CHUNKER_VERSION = "rag-poc-chunker-v1"
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_TERMINATORS = frozenset(".!?。！？")
_CLOSERS = frozenset("”’\"'）)]】》」』")


@dataclass(frozen=True)
class ChunkingConfig:
    max_chars: int = 400
    target_chars: int = 300
    overlap_chars: int = 60

    def __post_init__(self) -> None:
        for name, value in (("max_chars", self.max_chars), ("target_chars", self.target_chars), ("overlap_chars", self.overlap_chars)):
            if not isinstance(value, int) or isinstance(value, bool):
                raise ValueError(f"{name} 必须是整数。")
        if not 1 <= self.max_chars <= 2000:
            raise ValueError("max_chars 必须在 1–2000 之间。")
        if not 1 <= self.target_chars <= self.max_chars:
            raise ValueError("target_chars 必须在 1 与 max_chars 之间。")
        if not 0 <= self.overlap_chars < self.target_chars:
            raise ValueError("overlap_chars 必须小于 target_chars 且不能为负。")

    def as_dict(self) -> dict[str, int]:
        return {
            "max_chars": self.max_chars,
            "target_chars": self.target_chars,
            "overlap_chars": self.overlap_chars,
        }


@dataclass(frozen=True)
class TextChunk:
    chunk_uid: str
    ordinal: int
    text: str
    start: int
    end: int
    page_start: int | None
    page_end: int | None
    heading_path: tuple[str, ...]
    text_hash: str


@dataclass(frozen=True)
class _Unit:
    start: int
    end: int
    page: int | None
    heading_path: tuple[str, ...]

    @property
    def section(self) -> tuple[int | None, tuple[str, ...]]:
        return (self.page, self.heading_path)

    @property
    def length(self) -> int:
        return self.end - self.start


def hash_text(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def _line_offsets(text: str) -> list[tuple[int, int, str]]:
    result: list[tuple[int, int, str]] = []
    cursor = 0
    for line in text.split("\n"):
        result.append((cursor, cursor + len(line), line))
        cursor += len(line) + 1
    return result


def _sentence_spans(document: str, start: int, end: int) -> Iterator[tuple[int, int]]:
    left = start
    while left < end and document[left].isspace():
        left += 1
    right = end
    while right > left and document[right - 1].isspace():
        right -= 1
    if left >= right:
        return

    segment_start = left
    index = left
    while index < right:
        char = document[index]
        if char not in _TERMINATORS:
            index += 1
            continue
        if (
            char == "."
            and index > segment_start
            and index + 1 < right
            and document[index - 1].isdigit()
            and document[index + 1].isdigit()
        ):
            index += 1
            continue
        boundary = index + 1
        while boundary < right and (document[boundary] in _CLOSERS or document[boundary] in _TERMINATORS):
            boundary += 1
        yield (segment_start, boundary)
        index = boundary
        while index < right and document[index].isspace():
            index += 1
        segment_start = index
    if segment_start < right:
        yield (segment_start, right)


def _iter_units(snapshot: SourceSnapshot) -> Iterator[_Unit]:
    lines = _line_offsets(snapshot.text)
    page_map = snapshot.page_by_line

    heading_stack: list[tuple[int, str]] = []
    heading_paths: list[tuple[str, ...]] = []
    heading_line_indexes: set[int] = set()
    for index, (_start, _end, line) in enumerate(lines):
        match = _HEADING.match(line)
        if match:
            level = len(match.group(1))
            title = match.group(2).strip()
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            heading_stack.append((level, title))
            heading_line_indexes.add(index)
        heading_paths.append(tuple(title for _level, title in heading_stack))

    for index, (line_start, line_end, _line) in enumerate(lines):
        if index in heading_line_indexes:
            continue
        page = None
        if page_map is not None:
            page = page_map[index]
            if page <= 0:
                continue
        for start, end in _sentence_spans(snapshot.text, line_start, line_end):
            yield _Unit(start=start, end=end, page=page, heading_path=heading_paths[index])


def _split_long_unit(document: str, unit: _Unit, config: ChunkingConfig) -> Iterator[tuple[int, int]]:
    left = unit.start
    right = unit.end
    while right - left > config.max_chars:
        cut = left + config.max_chars
        # Prefer a nearby whitespace boundary, without shrinking below 60% of
        # the limit.  Chinese text without spaces still gets a deterministic
        # hard split and a bounded overlap.
        lower_bound = left + max(1, (config.max_chars * 3) // 5)
        candidate = cut
        for position in range(cut, lower_bound, -1):
            if document[position - 1].isspace():
                candidate = position
                break
        segment_end = candidate
        while segment_end > left and document[segment_end - 1].isspace():
            segment_end -= 1
        if segment_end <= left:
            segment_end = cut
        yield (left, segment_end)
        next_left = segment_end - config.overlap_chars
        if next_left <= left:
            next_left = segment_end
        while next_left < right and document[next_left].isspace():
            next_left += 1
        left = next_left
    if left < right:
        yield (left, right)


def chunk_source(snapshot: SourceSnapshot, config: ChunkingConfig | None = None) -> list[TextChunk]:
    config = config or ChunkingConfig()
    document = snapshot.text
    units = list(_iter_units(snapshot))
    chunks: list[TextChunk] = []

    def emit(start: int, end: int, page: int | None, heading_path: tuple[str, ...]) -> None:
        trimmed_start = start
        trimmed_end = end
        while trimmed_start < trimmed_end and document[trimmed_start].isspace():
            trimmed_start += 1
        while trimmed_end > trimmed_start and document[trimmed_end - 1].isspace():
            trimmed_end -= 1
        if trimmed_start >= trimmed_end:
            return
        text = document[trimmed_start:trimmed_end]
        ordinal = len(chunks)
        digest = hashlib.sha256()
        digest.update(snapshot.source_id.encode("utf-8"))
        digest.update(b"\x00")
        digest.update(snapshot.text_hash.encode("ascii"))
        digest.update(b"\x00")
        digest.update(f"{trimmed_start}:{trimmed_end}".encode("ascii"))
        digest.update(b"\x00")
        digest.update(text.encode("utf-8"))
        chunks.append(
            TextChunk(
                chunk_uid="c_" + digest.hexdigest()[:24],
                ordinal=ordinal,
                text=text,
                start=trimmed_start,
                end=trimmed_end,
                page_start=page,
                page_end=page,
                heading_path=heading_path,
                text_hash=hash_text(text),
            )
        )

    def emit_long(unit: _Unit) -> None:
        for start, end in _split_long_unit(document, unit, config):
            trimmed_start = start
            trimmed_end = end
            while trimmed_start < trimmed_end and document[trimmed_start].isspace():
                trimmed_start += 1
            while trimmed_end > trimmed_start and document[trimmed_end - 1].isspace():
                trimmed_end -= 1
            if trimmed_start < trimmed_end:
                emit(trimmed_start, trimmed_end, unit.page, unit.heading_path)

    def pack_run(run: Sequence[_Unit]) -> None:
        index = 0
        while index < len(run):
            start = index
            end = index
            while end + 1 < len(run):
                if run[end].end - run[start].start >= config.target_chars:
                    break
                candidate = run[end + 1]
                if candidate.section != run[start].section:
                    break
                if candidate.end - run[start].start > config.max_chars:
                    break
                end += 1
            emit(run[start].start, run[end].end, run[start].page, run[start].heading_path)
            if end + 1 >= len(run) or run[end + 1].section != run[start].section:
                index = end + 1
                continue

            next_index = end + 1
            span_end = run[end].end
            overlap_start = end
            while overlap_start > start and span_end - run[overlap_start - 1].start <= config.overlap_chars:
                overlap_start -= 1
            if overlap_start == start:
                overlap_start = start + 1
            if (
                overlap_start <= end
                and run[end + 1].end - run[overlap_start].start <= config.max_chars
            ):
                next_index = overlap_start
            index = next_index

    index = 0
    while index < len(units):
        unit = units[index]
        if unit.length > config.max_chars:
            emit_long(unit)
            index += 1
            continue
        run: list[_Unit] = []
        section = unit.section
        while index < len(units) and units[index].section == section and units[index].length <= config.max_chars:
            run.append(units[index])
            index += 1
        pack_run(run)

    return chunks


def heading_path_json(path: tuple[str, ...]) -> str:
    return json.dumps(list(path), ensure_ascii=False, separators=(",", ":"))
