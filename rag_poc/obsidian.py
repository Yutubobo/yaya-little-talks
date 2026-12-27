"""Obsidian Vault adapter for incremental, local-only knowledge indexing.

Only Markdown files in explicitly whitelisted directories are read.  Notes are
included only when frontmatter marks them approved and gives a source license.
Frontmatter is stripped from the indexed body; the local manifest keeps tags
and wiki-link targets for status and later graph work.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Sequence

import yaml

from .chunking import ChunkingConfig
from .snapshot import (
    MAX_AGE_MONTHS,
    SUPPORTED_LANGUAGES,
    SourceSnapshot,
    sha256_text,
)
from .store import (
    StoreError,
    build_index,
    ensure_database_initialized,
    load_active_snapshots,
    open_database,
)

DEFAULT_EXCLUDES = (".obsidian", ".git", "99-Archive")
MAX_NOTE_BYTES = 1_000_000
MAX_VAULT_FILES = 5000
_COLLECTION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_NOTE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
_LINK = re.compile(r"!?\[\[([^\]\n]+)\]\]")
_H1 = re.compile(r"^#\s+(.+)$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


class ObsidianError(ValueError):
    """Vault configuration or sync state is invalid."""


class NoteSkipped(Exception):
    """A note is intentionally not indexed, with a short machine-readable code."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class ObsidianConfig:
    vault_path: Path
    include_dirs: tuple[str, ...]
    exclude_dirs: tuple[str, ...]
    vault_id: str


@dataclass(frozen=True)
class ParsedObsidianNote:
    relative_path: str
    file_hash: str
    mtime_ns: int
    size: int
    tags: tuple[str, ...]
    links: tuple[str, ...]
    snapshot: SourceSnapshot


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _normalize_relative_dir(value: str, *, allow_dot: bool) -> str:
    if not isinstance(value, str):
        raise ObsidianError("目录配置必须是字符串。")
    text = value.strip().replace("\\", "/").strip("/")
    if not text:
        if allow_dot:
            return "."
        raise ObsidianError("排除目录不能为空。")
    parsed = PurePosixPath(text)
    if parsed.is_absolute() or any(part in ("..", "") for part in parsed.parts):
        raise ObsidianError("目录必须位于 Vault 内的相对路径，不能包含 ..。")
    if not allow_dot and text == ".":
        raise ObsidianError("不能用 . 排除整个 Vault。")
    return parsed.as_posix()


def build_obsidian_config(
    vault_path: str | Path,
    include_dirs: Sequence[str],
    exclude_dirs: Sequence[str] | None = None,
) -> ObsidianConfig:
    root = Path(vault_path).expanduser().resolve()
    if not root.is_dir():
        raise ObsidianError("Vault 目录不存在。")
    includes = tuple(dict.fromkeys(
        _normalize_relative_dir(item, allow_dot=True) for item in include_dirs
    ))
    if not includes:
        raise ObsidianError("至少需要一个白名单目录（--include-dir）。")
    excludes = tuple(dict.fromkeys([
        _normalize_relative_dir(item, allow_dot=False)
        for item in (*DEFAULT_EXCLUDES, *(exclude_dirs or ()))
    ]))
    path_key = str(root).replace("\\", "/").casefold().encode("utf-8")
    vault_id = "vault-" + hashlib.sha256(path_key).hexdigest()[:12]
    return ObsidianConfig(root, includes, excludes, vault_id)


def _is_excluded(relative_path: str, excludes: tuple[str, ...]) -> bool:
    for excluded in excludes:
        if relative_path == excluded or relative_path.startswith(excluded.rstrip("/") + "/"):
            return True
    return False


def _scan_vault(config: ObsidianConfig) -> tuple[list[tuple[Path, str]], list[dict[str, str]]]:
    files: dict[str, Path] = {}
    warnings: list[dict[str, str]] = []
    root = config.vault_path
    for include in config.include_dirs:
        base = root if include == "." else root / include
        try:
            resolved_base = base.resolve()
        except OSError:
            warnings.append({"path": include, "reason": "include_dir_unreadable"})
            continue
        if not resolved_base.is_relative_to(root) or not resolved_base.is_dir():
            warnings.append({"path": include, "reason": "include_dir_missing_or_outside"})
            continue
        for candidate in resolved_base.rglob("*"):
            if not candidate.is_file() or candidate.suffix.lower() != ".md":
                continue
            try:
                relative = candidate.relative_to(root).as_posix()
            except ValueError:
                warnings.append({"path": candidate.name, "reason": "outside_vault"})
                continue
            if any(part.startswith(".") for part in PurePosixPath(relative).parts):
                continue
            if _is_excluded(relative, config.exclude_dirs):
                continue
            try:
                resolved = candidate.resolve()
            except OSError:
                warnings.append({"path": relative, "reason": "unreadable"})
                continue
            if not resolved.is_relative_to(root):
                warnings.append({"path": relative, "reason": "symlink_outside_vault"})
                continue
            files[relative] = candidate
    ordered = sorted(files.items(), key=lambda item: item[0].casefold())
    if len(ordered) > MAX_VAULT_FILES:
        raise ObsidianError(f"Vault 命中文件数超过 {MAX_VAULT_FILES} 上限。")
    return [(path, relative) for relative, path in ordered], warnings


def _first_h1(body: str) -> str | None:
    for line in body.splitlines():
        match = _H1.match(line.strip())
        if match:
            return match.group(1).strip()
    return None


def _clean_title(value: str, fallback: str) -> str:
    title = _CONTROL.sub(" ", value).strip()
    if not title:
        title = fallback
    return title[:200] or "未命名笔记"


def _extract_links(body: str) -> tuple[str, ...]:
    links: list[str] = []
    for match in _LINK.finditer(body):
        target = match.group(1).split("|", 1)[0].split("#", 1)[0].strip()
        if target and target not in links:
            links.append(target)
        if len(links) >= 200:
            break
    return tuple(links)


def _optional_age(data: dict[str, Any], key: str) -> int | None:
    value = data.get(key)
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or not 0 <= value <= MAX_AGE_MONTHS:
        raise NoteSkipped("invalid_age")
    return value


def _frontmatter(text: str) -> tuple[dict[str, Any], str]:
    lines = text.splitlines(keepends=True)
    if not lines or lines[0].lstrip("\ufeff").strip() != "---":
        return {}, text
    for index in range(1, len(lines)):
        if lines[index].strip() in ("---", "..."):
            raw_yaml = "".join(lines[1:index])
            if len(raw_yaml.encode("utf-8")) > 64 * 1024:
                raise NoteSkipped("frontmatter_too_large")
            try:
                loaded = yaml.safe_load(raw_yaml) or {}
            except (yaml.YAMLError, RecursionError):
                raise NoteSkipped("frontmatter_invalid") from None
            if not isinstance(loaded, dict):
                raise NoteSkipped("frontmatter_not_object")
            body = "".join(lines[index + 1:]).lstrip("\n")
            return loaded, body
    raise NoteSkipped("frontmatter_unclosed")


def parse_obsidian_note(
    config: ObsidianConfig,
    path: Path,
    relative_path: str,
    raw_bytes: bytes,
) -> ParsedObsidianNote:
    if len(raw_bytes) > MAX_NOTE_BYTES:
        raise NoteSkipped("note_too_large")
    try:
        raw_text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise NoteSkipped("not_utf8") from None
    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    data, body = _frontmatter(normalized)
    if data.get("status") != "approved":
        raise NoteSkipped("not_approved")
    license_value = data.get("source_license")
    if not isinstance(license_value, str) or not license_value.strip():
        raise NoteSkipped("missing_source_license")
    if len(license_value.strip()) > 200:
        raise NoteSkipped("source_license_too_long")

    note_id = data.get("id")
    if note_id is not None and (
        not isinstance(note_id, str) or not _NOTE_ID.fullmatch(note_id.strip())
    ):
        raise NoteSkipped("invalid_id")
    stable_part = note_id.strip() if isinstance(note_id, str) else "path-" + hashlib.sha256(
        relative_path.encode("utf-8")
    ).hexdigest()[:16]
    source_id = f"obsidian:{config.vault_id}:{stable_part}"
    if len(source_id) > 160:
        raise NoteSkipped("source_id_too_long")

    file_hash = "sha256:" + hashlib.sha256(raw_bytes).hexdigest()
    title_value = data.get("title")
    if isinstance(title_value, str) and title_value.strip():
        title_raw = title_value
    else:
        title_raw = _first_h1(body) or path.stem
    title = _clean_title(title_raw, path.stem)

    language = data.get("language") if data.get("language") in SUPPORTED_LANGUAGES else "unknown"
    age_min = _optional_age(data, "age_min_months")
    age_max = _optional_age(data, "age_max_months")
    if age_min is not None and age_max is not None and age_min > age_max:
        raise NoteSkipped("invalid_age")

    raw_tags = data.get("tags", [])
    if isinstance(raw_tags, str):
        raw_tags = [raw_tags]
    if not isinstance(raw_tags, list):
        raw_tags = []
    tags: list[str] = []
    for item in raw_tags:
        if isinstance(item, str) and item.strip() and item.strip() not in tags:
            tags.append(item.strip()[:80])
        if len(tags) >= 50:
            break

    raw_collections = data.get("collection_ids", data.get("collections", []))
    if isinstance(raw_collections, str):
        raw_collections = [raw_collections]
    if not isinstance(raw_collections, list) or len(raw_collections) > 20:
        raise NoteSkipped("invalid_collections")
    collection_ids: list[str] = []
    for item in raw_collections:
        if not isinstance(item, str) or not _COLLECTION_ID.fullmatch(item):
            raise NoteSkipped("invalid_collections")
        if item not in collection_ids:
            collection_ids.append(item)

    raw_concepts = data.get("concept_ids", [])
    if isinstance(raw_concepts, str):
        raw_concepts = [raw_concepts]
    if not isinstance(raw_concepts, list) or len(raw_concepts) > 20:
        raise NoteSkipped("invalid_concepts")
    concept_ids: list[str] = []
    for item in raw_concepts:
        if not isinstance(item, str):
            raise NoteSkipped("invalid_concepts")
        item = item.strip()
        if (
            not item
            or len(item) > 120
            or any(ord(char) < 32 or ord(char) == 127 for char in item)
        ):
            raise NoteSkipped("invalid_concepts")
        if item not in concept_ids:
            concept_ids.append(item)

    if not body.strip():
        raise NoteSkipped("empty_body")
    links = _extract_links(body)
    snapshot = SourceSnapshot(
        schema_version=1,
        kind="obsidian",
        source_id=source_id,
        title=title,
        language=language,
        age_min_months=age_min,
        age_max_months=age_max,
        rights_confirmed=True,
        rights_note=f"Obsidian note; source_license={license_value.strip()}"[:500],
        original_file_name=path.name[:240],
        source_hash=file_hash,
        page_count=0,
        page_by_line=None,
        text=body,
        text_hash=sha256_text(body),
        collection_ids=tuple(collection_ids),
        concept_ids=tuple(concept_ids),
    )
    stat_result = path.stat()
    return ParsedObsidianNote(
        relative_path=relative_path,
        file_hash=file_hash,
        mtime_ns=stat_result.st_mtime_ns,
        size=len(raw_bytes),
        tags=tuple(tags),
        links=links,
        snapshot=snapshot,
    )


def _upsert_vault_error(db_path: str | Path, config: ObsidianConfig, error: str, now: str) -> None:
    try:
        connection = open_database(db_path)
        try:
            with connection:
                connection.execute(
                    """
                    INSERT INTO obsidian_vaults(
                        vault_id, vault_path, include_dirs, exclude_dirs,
                        created_at, updated_at, last_status, last_error
                    ) VALUES (?, ?, ?, ?, ?, ?, 'error', ?)
                    ON CONFLICT(vault_id) DO UPDATE SET
                        vault_path=excluded.vault_path, include_dirs=excluded.include_dirs,
                        exclude_dirs=excluded.exclude_dirs, updated_at=excluded.updated_at,
                        last_status='error', last_error=excluded.last_error
                    """,
                    (
                        config.vault_id,
                        str(config.vault_path),
                        json.dumps(list(config.include_dirs), ensure_ascii=False),
                        json.dumps(list(config.exclude_dirs), ensure_ascii=False),
                        now,
                        now,
                        error[:500],
                    ),
                )
        finally:
            connection.close()
    except Exception:
        pass


def sync_obsidian(
    db_path: str | Path,
    config: ObsidianConfig,
    embedder: Any,
    chunking: ChunkingConfig | None = None,
) -> dict[str, Any]:
    """Incrementally sync one Vault into the active knowledge generation."""

    started_at = _utc_now()
    ensure_database_initialized(db_path, embedder.info)
    connection = open_database(db_path)
    try:
        previous_notes = {
            str(row["relative_path"]): dict(row)
            for row in connection.execute(
                "SELECT * FROM obsidian_notes WHERE vault_id = ?", (config.vault_id,)
            ).fetchall()
        }
        active_snapshots = load_active_snapshots(connection)
    finally:
        connection.close()

    try:
        paths, warnings = _scan_vault(config)
        parsed_notes: list[ParsedObsidianNote] = []
        skipped: list[dict[str, str]] = []
        seen_source_ids: dict[str, str] = {}
        for path, relative_path in paths:
            try:
                raw_bytes = path.read_bytes()
                if len(raw_bytes) > MAX_NOTE_BYTES:
                    raise NoteSkipped("note_too_large")
                parsed = parse_obsidian_note(config, path, relative_path, raw_bytes)
            except NoteSkipped as error:
                skipped.append({"path": relative_path, "reason": error.code})
                continue
            except OSError:
                skipped.append({"path": relative_path, "reason": "unreadable"})
                continue
            if parsed.snapshot.source_id in seen_source_ids:
                raise ObsidianError(
                    f"Vault 中出现重复 note id：{relative_path} 与 {seen_source_ids[parsed.snapshot.source_id]}"
                )
            seen_source_ids[parsed.snapshot.source_id] = relative_path
            parsed_notes.append(parsed)

        old_source_ids = {str(row["source_id"]) for row in previous_notes.values()}
        prefix = f"obsidian:{config.vault_id}:"
        remaining = [
            snapshot for snapshot in active_snapshots
            if snapshot.source_id not in old_source_ids and not snapshot.source_id.startswith(prefix)
        ]
        final_snapshots = remaining + [note.snapshot for note in parsed_notes]
        current_paths = {note.relative_path for note in parsed_notes}
        added = sorted(current_paths - set(previous_notes))
        removed = sorted(set(previous_notes) - current_paths)
        updated = sorted(
            note.relative_path
            for note in parsed_notes
            if note.relative_path in previous_notes
            and (
                previous_notes[note.relative_path]["file_hash"] != note.file_hash
                or previous_notes[note.relative_path]["source_id"] != note.snapshot.source_id
            )
        )
        unchanged = len(parsed_notes) - len(added) - len(updated)

        build_result = build_index(
            db_path,
            final_snapshots,
            embedder,
            chunking,
            allow_empty=True,
        )
        completed_at = _utc_now()
        connection = open_database(db_path)
        try:
            with connection:
                connection.execute(
                    """
                    INSERT INTO obsidian_vaults(
                        vault_id, vault_path, include_dirs, exclude_dirs,
                        created_at, updated_at, last_sync_at, last_status, last_error
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', NULL)
                    ON CONFLICT(vault_id) DO UPDATE SET
                        vault_path=excluded.vault_path, include_dirs=excluded.include_dirs,
                        exclude_dirs=excluded.exclude_dirs, updated_at=excluded.updated_at,
                        last_sync_at=excluded.last_sync_at, last_status='ready', last_error=NULL
                    """,
                    (
                        config.vault_id,
                        str(config.vault_path),
                        json.dumps(list(config.include_dirs), ensure_ascii=False),
                        json.dumps(list(config.exclude_dirs), ensure_ascii=False),
                        started_at,
                        completed_at,
                        completed_at,
                    ),
                )
                connection.execute(
                    "DELETE FROM obsidian_notes WHERE vault_id = ?", (config.vault_id,)
                )
                for note in parsed_notes:
                    connection.execute(
                        """
                        INSERT INTO obsidian_notes(
                            vault_id, relative_path, source_id, file_hash, text_hash,
                            mtime_ns, size, title, tags_json, links_json, status, indexed_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
                        """,
                        (
                            config.vault_id,
                            note.relative_path,
                            note.snapshot.source_id,
                            note.file_hash,
                            note.snapshot.text_hash,
                            note.mtime_ns,
                            note.size,
                            note.snapshot.title,
                            json.dumps(list(note.tags), ensure_ascii=False),
                            json.dumps(list(note.links), ensure_ascii=False),
                            completed_at,
                        ),
                    )
        finally:
            connection.close()
        return {
            "vault_id": config.vault_id,
            "vault_path": str(config.vault_path),
            "active_notes": len(parsed_notes),
            "added": len(added),
            "updated": len(updated),
            "unchanged": unchanged,
            "removed": len(removed),
            "added_notes": added,
            "updated_notes": updated,
            "removed_notes": removed,
            "skipped_notes": skipped,
            "scan_warnings": warnings,
            "generation_id": build_result.generation_id,
            "chunk_count": build_result.chunk_count,
            "embedded_chunk_count": build_result.embedded_chunk_count,
            "reused_vector_count": build_result.reused_vector_count,
            "embedder_id": build_result.embedder_id,
            "embedder_revision": build_result.embedder_revision,
        }
    except Exception as error:
        _upsert_vault_error(db_path, config, f"{type(error).__name__}: {error}", started_at)
        raise


def obsidian_status(
    db_path: str | Path,
    *,
    vault_path: str | Path | None = None,
    include_absolute_path: bool = True,
) -> dict[str, Any]:
    connection = open_database(db_path)
    try:
        if vault_path is not None:
            root = Path(vault_path).expanduser().resolve()
            key = str(root).replace("\\", "/").casefold().encode("utf-8")
            vault_id = "vault-" + hashlib.sha256(key).hexdigest()[:12]
            rows = connection.execute(
                "SELECT * FROM obsidian_vaults WHERE vault_id = ?", (vault_id,)
            ).fetchall()
        else:
            rows = connection.execute(
                "SELECT * FROM obsidian_vaults ORDER BY vault_id"
            ).fetchall()
        vaults = []
        for row in rows:
            note_counts = connection.execute(
                "SELECT status, COUNT(*) AS count FROM obsidian_notes WHERE vault_id = ? GROUP BY status",
                (row["vault_id"],),
            ).fetchall()
            status_counts = {str(item["status"]): int(item["count"]) for item in note_counts}
            vault = {
                "vault_id": row["vault_id"],
                "include_dirs": json.loads(row["include_dirs"]),
                "exclude_dirs": json.loads(row["exclude_dirs"]),
                "last_sync_at": row["last_sync_at"],
                "last_status": row["last_status"],
                "last_error": row["last_error"],
                "note_count": sum(status_counts.values()),
                "note_status_counts": status_counts,
            }
            if include_absolute_path:
                vault["vault_path"] = row["vault_path"]
            vaults.append(vault)
        return {"vaults": vaults}
    finally:
        connection.close()
