"""Explicit deletion, generation cleanup, and full local wipe for the RAG POC."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from .snapshot import SnapshotError, load_snapshot_file
from .store import StoreError, open_database


def _active_id(connection: sqlite3.Connection) -> str | None:
    row = connection.execute(
        "SELECT value FROM meta WHERE key = 'active_generation_id'"
    ).fetchone()
    return str(row["value"]) if row is not None and row["value"] else None


def _delete_chunk_rows(connection: sqlite3.Connection, rows: list[sqlite3.Row]) -> int:
    chunk_ids = [int(row["id"]) for row in rows]
    if not chunk_ids:
        return 0
    connection.executemany(
        "DELETE FROM chunk_vectors WHERE rowid = ?",
        [(chunk_id,) for chunk_id in chunk_ids],
    )
    connection.executemany(
        "DELETE FROM chunks WHERE id = ?",
        [(chunk_id,) for chunk_id in chunk_ids],
    )
    return len(chunk_ids)


def _rebuild_fts(connection: sqlite3.Connection) -> None:
    connection.execute("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')")


def _recount_generations(connection: sqlite3.Connection) -> int:
    active_id = _active_id(connection)
    removed_generations = 0
    rows = connection.execute(
        "SELECT generation_id FROM index_generations"
    ).fetchall()
    for row in rows:
        generation_id = str(row["generation_id"])
        counts = connection.execute(
            """
            SELECT COUNT(*) AS chunks, COUNT(DISTINCT source_id) AS sources
            FROM chunks WHERE generation_id = ?
            """,
            (generation_id,),
        ).fetchone()
        chunks = int(counts["chunks"])
        if chunks == 0 and generation_id != active_id:
            connection.execute(
                "DELETE FROM index_generations WHERE generation_id = ?",
                (generation_id,),
            )
            removed_generations += 1
        else:
            connection.execute(
                "UPDATE index_generations SET source_count = ?, chunk_count = ? "
                "WHERE generation_id = ?",
                (int(counts["sources"]), chunks, generation_id),
            )
    return removed_generations


def _checkpoint_and_vacuum(connection: sqlite3.Connection) -> tuple[bool, bool]:
    """Best-effort WAL truncation and page compaction after logical deletion."""

    checkpointed = False
    vacuumed = False
    try:
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        checkpointed = True
    except sqlite3.Error:
        pass
    try:
        connection.execute("VACUUM")
        vacuumed = True
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    except sqlite3.Error:
        vacuumed = False
    return checkpointed, vacuumed


def delete_source(
    db_path: str | Path,
    source_id: str,
    *,
    snapshot_file: str | Path | None = None,
) -> dict[str, Any]:
    """Delete one source from every generation and optionally its local snapshot."""

    connection = open_database(db_path)
    removed_snapshot_file: str | None = None
    try:
        source = connection.execute(
            "SELECT source_id, title FROM sources WHERE source_id = ?", (source_id,)
        ).fetchone()
        if source is None:
            raise StoreError(f"POC 数据库里没有来源：{source_id}")
        revision_hashes = {
            str(row["text_hash"])
            for row in connection.execute(
                "SELECT text_hash FROM source_revisions WHERE source_id = ?", (source_id,)
            ).fetchall()
        }
        snapshot_path: Path | None = None
        if snapshot_file is not None:
            snapshot_path = Path(snapshot_file).expanduser().resolve()
            try:
                parsed = load_snapshot_file(snapshot_path)
            except SnapshotError as error:
                raise StoreError(f"快照文件校验失败：{error}") from error
            if parsed.source_id != source_id or parsed.text_hash not in revision_hashes:
                raise StoreError("快照文件与待删除来源的 source_id/text_hash 不一致，拒绝删除。")

        chunk_rows = connection.execute(
            "SELECT id FROM chunks WHERE source_id = ?", (source_id,)
        ).fetchall()
        connection.execute("PRAGMA secure_delete = ON")
        with connection:
            deleted_chunks = _delete_chunk_rows(connection, chunk_rows)
            deleted_revisions = connection.execute(
                "DELETE FROM source_revisions WHERE source_id = ?", (source_id,)
            ).rowcount
            connection.execute("DELETE FROM sources WHERE source_id = ?", (source_id,))
            removed_generations = _recount_generations(connection)
            _rebuild_fts(connection)
        checkpointed, vacuumed = _checkpoint_and_vacuum(connection)
        active_id = _active_id(connection)
        remaining = int(
            connection.execute(
                "SELECT COUNT(*) FROM chunks WHERE generation_id = ?", (active_id,)
            ).fetchone()[0]
        ) if active_id else 0

        snapshot_removed = False
        snapshot_error: str | None = None
        if snapshot_path is not None:
            try:
                snapshot_path.unlink()
                snapshot_removed = True
                removed_snapshot_file = str(snapshot_path)
            except OSError as error:
                snapshot_error = f"快照文件删除失败：{error}"

        return {
            "db_path": str(Path(db_path).resolve()),
            "source_id": source_id,
            "deleted_chunks": deleted_chunks,
            "deleted_revisions": int(deleted_revisions),
            "removed_empty_generations": removed_generations,
            "active_generation_id": active_id,
            "remaining_active_chunks": remaining,
            "secure_delete": True,
            "wal_checkpointed": checkpointed,
            "vacuumed": vacuumed,
            "snapshot_file": removed_snapshot_file,
            "snapshot_file_removed": snapshot_removed if snapshot_path is not None else None,
            "snapshot_file_error": snapshot_error,
        }
    finally:
        connection.close()


def cleanup_old_generations(db_path: str | Path) -> dict[str, Any]:
    """Remove superseded generations and sources no longer referenced by active chunks."""

    connection = open_database(db_path)
    try:
        active_id = _active_id(connection)
        if active_id is None:
            raise StoreError("POC 数据库还没有可用的索引生成。")
        old_rows = connection.execute(
            "SELECT id FROM chunks WHERE generation_id != ?", (active_id,)
        ).fetchall()
        old_generation_count = int(
            connection.execute(
                "SELECT COUNT(*) FROM index_generations WHERE generation_id != ?",
                (active_id,),
            ).fetchone()[0]
        )
        connection.execute("PRAGMA secure_delete = ON")
        with connection:
            deleted_chunks = _delete_chunk_rows(connection, old_rows)
            deleted_generations = connection.execute(
                "DELETE FROM index_generations WHERE generation_id != ?", (active_id,)
            ).rowcount
            deleted_revisions = connection.execute(
                """
                DELETE FROM source_revisions
                WHERE NOT EXISTS (
                    SELECT 1 FROM chunks c
                    WHERE c.source_id = source_revisions.source_id
                      AND c.source_text_hash = source_revisions.text_hash
                )
                """
            ).rowcount
            deleted_sources = connection.execute(
                """
                DELETE FROM sources
                WHERE NOT EXISTS (
                    SELECT 1 FROM chunks c WHERE c.source_id = sources.source_id
                )
                """
            ).rowcount
            _recount_generations(connection)
            _rebuild_fts(connection)
        checkpointed, vacuumed = _checkpoint_and_vacuum(connection)
        remaining = int(
            connection.execute(
                "SELECT COUNT(*) FROM chunks WHERE generation_id = ?", (active_id,)
            ).fetchone()[0]
        )
        return {
            "db_path": str(Path(db_path).resolve()),
            "active_generation_id": active_id,
            "removed_generations": int(old_generation_count),
            "removed_generation_rows": int(deleted_generations),
            "deleted_chunks": deleted_chunks,
            "deleted_orphan_revisions": int(deleted_revisions),
            "deleted_orphan_sources": int(deleted_sources),
            "remaining_active_chunks": remaining,
            "secure_delete": True,
            "wal_checkpointed": checkpointed,
            "vacuumed": vacuumed,
        }
    finally:
        connection.close()


def wipe_poc_data(
    db_path: str | Path,
    *,
    snapshots_dir: str | Path | None = None,
) -> dict[str, Any]:
    """Remove the POC database and, when explicitly supplied, its snapshot JSONs."""

    database_path = Path(db_path).expanduser().resolve()
    directory: Path | None = None
    if snapshots_dir is not None:
        directory = Path(snapshots_dir).expanduser().resolve()
        if directory.exists() and not directory.is_dir():
            raise StoreError("snapshots_dir 不是目录。")
    if database_path.exists():
        if not database_path.is_file():
            raise StoreError("db_path 不是普通数据库文件。")
        # Refuse to unlink an arbitrary file merely because its name was passed.
        try:
            connection = open_database(database_path)
        except sqlite3.DatabaseError as error:
            raise StoreError("目标数据库不是 Yaya RAG POC 数据库，拒绝删除。") from error
        connection.close()

    removed_paths: list[str] = []
    for candidate in (
        database_path,
        Path(str(database_path) + "-wal"),
        Path(str(database_path) + "-shm"),
        Path(str(database_path) + "-journal"),
    ):
        if candidate.exists():
            candidate.unlink()
            removed_paths.append(str(candidate))

    removed_snapshot_files: list[str] = []
    skipped_snapshot_files: list[str] = []
    snapshots_removed_dir = False
    if directory is not None:
        if directory.exists():
            for candidate in sorted(directory.glob("*.json")):
                if not candidate.is_file():
                    continue
                try:
                    raw = json.loads(candidate.read_text(encoding="utf-8"))
                except (OSError, UnicodeError, json.JSONDecodeError):
                    skipped_snapshot_files.append(candidate.name)
                    continue
                if (
                    isinstance(raw, dict)
                    and raw.get("schema_version") == 1
                    and raw.get("kind") in ("pdf", "explanation")
                    and isinstance(raw.get("source_id"), str)
                    and raw.get("rights_confirmed") is True
                ):
                    try:
                        candidate.unlink()
                        removed_snapshot_files.append(str(candidate))
                    except OSError:
                        skipped_snapshot_files.append(candidate.name)
                else:
                    skipped_snapshot_files.append(candidate.name)
            try:
                if not any(directory.iterdir()):
                    directory.rmdir()
                    snapshots_removed_dir = True
            except OSError:
                snapshots_removed_dir = False

    return {
        "db_path": str(database_path),
        "removed_database_files": removed_paths,
        "removed_snapshot_files": removed_snapshot_files,
        "removed_snapshot_count": len(removed_snapshot_files),
        "skipped_snapshot_files": skipped_snapshot_files,
        "snapshots_dir_removed": snapshots_removed_dir,
    }
