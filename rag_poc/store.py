"""SQLite-vec + FTS5 storage and generation builder for the RAG POC."""

from __future__ import annotations

import json
import hashlib
import re
import sqlite3
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

import sqlite_vec

from .chunking import CHUNKER_VERSION, ChunkingConfig, TextChunk, chunk_source, heading_path_json
from .embedder import EmbeddingInfo
from .snapshot import DEFAULT_COLLECTION_ID, SourceSnapshot

SCHEMA_VERSION = 4
APPLICATION_ID = 0x59415250  # "YARP"
EMBEDDING_TEXT_VERSION = "title-heading-text-v1"
_TOKEN_RE = re.compile(r"[a-z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff]+")


class StoreError(ValueError):
    """The POC database or build request is invalid."""


@dataclass(frozen=True)
class BuildResult:
    db_path: str
    generation_id: str
    status: str
    source_count: int
    chunk_count: int
    vector_count: int
    embedded_chunk_count: int
    reused_vector_count: int
    embedder_id: str
    embedder_revision: str | None
    embedding_dimension: int
    device: str
    database_bytes: int
    chunker_version: str
    chunking: dict[str, int]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def iterative_tokens(text: str) -> list[str]:
    """Return FTS5 tokens, with CJK runs expanded to unigrams + bigrams.

    SQLite's unicode61 tokenizer treats an unbroken run of Han characters as a
    single token.  Expanding both sides of the lexical path avoids that failure
    for two-character Chinese words while keeping English/number words intact.
    """

    normalized = text.casefold()
    tokens: list[str] = []
    for match in _TOKEN_RE.finditer(normalized):
        token = match.group(0)
        if any("\u3400" <= char <= "\u9fff" for char in token):
            tokens.extend(token)
            tokens.extend(token[index : index + 2] for index in range(len(token) - 1))
        else:
            tokens.append(token)
    return tokens


def lexical_text(text: str) -> str:
    return " ".join(iterative_tokens(text))


def query_tokens(text: str) -> list[str]:
    """Tokenize a query for the FTS5 index built by lexical_text().

    Indexed CJK runs contain unigrams and bigrams.  Queries use bigrams for
    multi-character runs (and a unigram only for a single-character run) so a
    long question does not become a pile of single-character OR terms.
    """

    normalized = text.casefold()
    tokens: list[str] = []
    for match in _TOKEN_RE.finditer(normalized):
        token = match.group(0)
        if any("\u3400" <= char <= "\u9fff" for char in token):
            if len(token) == 1:
                tokens.append(token)
            else:
                tokens.extend(token[index : index + 2] for index in range(len(token) - 1))
        else:
            tokens.append(token)
    return list(dict.fromkeys(tokens))


def embedding_text(title: str, heading_path: tuple[str, ...], text: str) -> str:
    context = [title, *heading_path]
    return "\n".join([*context, text])


def embedding_text_hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _connect(db_path: str | Path) -> sqlite3.Connection:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(path), timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    connection.execute("PRAGMA journal_mode = WAL")
    try:
        connection.enable_load_extension(True)
        sqlite_vec.load(connection)
        connection.enable_load_extension(False)
    except Exception:
        connection.close()
        raise
    return connection


def open_database(db_path: str | Path) -> sqlite3.Connection:
    """Open a POC database with sqlite-vec loaded and verify its schema."""

    connection = _connect(db_path)
    try:
        _validate_schema(connection)
        _migrate_schema_if_needed(connection)
        meta = _get_meta(connection)
        if meta.get("schema_version") != str(SCHEMA_VERSION):
            raise StoreError("目标数据库不是当前版本的 Yaya RAG POC 数据库。")
        return connection
    except Exception:
        connection.close()
        raise


def ensure_database_initialized(db_path: str | Path, info: EmbeddingInfo) -> None:
    """Create empty POC schema for a new database, or validate an existing one."""

    connection = _connect(db_path)
    try:
        _validate_schema(connection)
        version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        if version == 0:
            with connection:
                _initialize_schema(connection, info)
                _ensure_vector_table(connection, info.dimension)
        else:
            _migrate_schema_if_needed(connection)
            _ensure_embedding_compatible(connection, info)
    finally:
        connection.close()


def _base_schema(connection: sqlite3.Connection) -> None:
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS sources (
            source_id TEXT PRIMARY KEY,
            kind TEXT NOT NULL CHECK (kind IN ('pdf', 'explanation', 'markdown', 'obsidian')),
            title TEXT NOT NULL,
            language TEXT NOT NULL,
            age_min_months INTEGER,
            age_max_months INTEGER,
            rights_confirmed INTEGER NOT NULL CHECK (rights_confirmed = 1),
            rights_note TEXT,
            original_file_name TEXT,
            source_hash TEXT,
            text_hash TEXT NOT NULL,
            char_count INTEGER NOT NULL,
            page_count INTEGER NOT NULL,
            concept_ids TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS source_revisions (
            source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE,
            text_hash TEXT NOT NULL,
            text TEXT NOT NULL,
            page_by_line TEXT,
            created_at TEXT NOT NULL,
            PRIMARY KEY (source_id, text_hash)
        );
        CREATE TABLE IF NOT EXISTS collections (
            collection_id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS source_collections (
            source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE,
            collection_id TEXT NOT NULL REFERENCES collections(collection_id) ON DELETE RESTRICT,
            PRIMARY KEY (source_id, collection_id)
        );
        CREATE INDEX IF NOT EXISTS idx_source_collections_collection
            ON source_collections (collection_id, source_id);
        CREATE TABLE IF NOT EXISTS retrieval_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            generation_id TEXT NOT NULL,
            mode TEXT NOT NULL,
            status TEXT NOT NULL,
            degraded INTEGER NOT NULL,
            latency_ms REAL,
            result_count INTEGER NOT NULL,
            degradation_codes TEXT NOT NULL,
            rerank_used INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS obsidian_vaults (
            vault_id TEXT PRIMARY KEY,
            vault_path TEXT NOT NULL,
            include_dirs TEXT NOT NULL,
            exclude_dirs TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_sync_at TEXT,
            last_status TEXT NOT NULL,
            last_error TEXT
        );
        CREATE TABLE IF NOT EXISTS obsidian_notes (
            vault_id TEXT NOT NULL REFERENCES obsidian_vaults(vault_id) ON DELETE CASCADE,
            relative_path TEXT NOT NULL,
            source_id TEXT NOT NULL,
            file_hash TEXT NOT NULL,
            text_hash TEXT NOT NULL,
            mtime_ns INTEGER,
            size INTEGER,
            title TEXT NOT NULL,
            tags_json TEXT NOT NULL,
            links_json TEXT NOT NULL,
            status TEXT NOT NULL,
            indexed_at TEXT NOT NULL,
            PRIMARY KEY (vault_id, relative_path)
        );
        CREATE TABLE IF NOT EXISTS index_generations (
            generation_id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('active', 'superseded')),
            chunker_version TEXT NOT NULL,
            chunker_config TEXT NOT NULL,
            embedding_text_version TEXT NOT NULL,
            embedder_id TEXT NOT NULL,
            embedder_revision TEXT,
            embedding_dimension INTEGER NOT NULL,
            embedding_device TEXT NOT NULL,
            embedding_normalized INTEGER NOT NULL,
            source_count INTEGER NOT NULL,
            chunk_count INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chunk_uid TEXT NOT NULL,
            generation_id TEXT NOT NULL REFERENCES index_generations(generation_id) ON DELETE CASCADE,
            source_id TEXT NOT NULL,
            source_text_hash TEXT NOT NULL,
            ordinal INTEGER NOT NULL,
            page_start INTEGER,
            page_end INTEGER,
            char_start INTEGER NOT NULL,
            char_end INTEGER NOT NULL,
            text TEXT NOT NULL,
            text_hash TEXT NOT NULL,
            heading_path TEXT NOT NULL,
            lexical_text TEXT NOT NULL,
            UNIQUE (generation_id, chunk_uid),
            UNIQUE (generation_id, source_id, ordinal)
        );
        CREATE INDEX IF NOT EXISTS idx_chunks_generation_source
            ON chunks (generation_id, source_id);
        CREATE INDEX IF NOT EXISTS idx_chunks_source
            ON chunks (source_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
            lexical_text,
            content='chunks',
            content_rowid='id',
            tokenize='unicode61 remove_diacritics 2'
        );
        """
    )


def _get_meta(connection: sqlite3.Connection) -> dict[str, str]:
    try:
        rows = connection.execute("SELECT key, value FROM meta").fetchall()
    except sqlite3.OperationalError:
        return {}
    return {str(row["key"]): str(row["value"]) for row in rows}


def _validate_schema(connection: sqlite3.Connection) -> None:
    version = int(connection.execute("PRAGMA user_version").fetchone()[0])
    application_id = int(connection.execute("PRAGMA application_id").fetchone()[0])
    if version == 0 and application_id == 0:
        return
    if version < 1 or version > SCHEMA_VERSION or application_id != APPLICATION_ID:
        raise StoreError("目标数据库不是当前版本的 Yaya RAG POC 数据库，拒绝写入。")
    meta = _get_meta(connection)
    if meta.get("schema_version") != str(version):
        raise StoreError("POC 数据库 schema 元数据缺失或版本不一致。")


def _ensure_default_collection(connection: sqlite3.Connection) -> None:
    connection.execute(
        "INSERT OR IGNORE INTO collections(collection_id, title, created_at) VALUES (?, ?, ?)",
        (DEFAULT_COLLECTION_ID, "默认资料集", _now()),
    )


def _migrate_schema_if_needed(connection: sqlite3.Connection) -> None:
    version = int(connection.execute("PRAGMA user_version").fetchone()[0])
    if version == 0 or version == SCHEMA_VERSION:
        return
    if version not in (1, 2, 3):
        raise StoreError("不支持的 POC 数据库 schema 版本。")
    _base_schema(connection)
    if version == 1:
        with connection:
            _ensure_default_collection(connection)
            connection.execute(
                "INSERT OR IGNORE INTO source_collections(source_id, collection_id) "
                "SELECT source_id, ? FROM sources",
                (DEFAULT_COLLECTION_ID,),
            )
            connection.execute("UPDATE meta SET value = '2' WHERE key = 'schema_version'")
            connection.execute("PRAGMA user_version = 2")
        version = 2
    if version == 2:
        # SQLite cannot alter the sources.kind CHECK constraint in place.
        # Rebuild only this small metadata table with foreign keys disabled;
        # child tables keep their FK definitions pointing at "sources".
        connection.execute("PRAGMA foreign_keys = OFF")
        try:
            with connection:
                connection.execute(
                    """
                    CREATE TABLE sources_v3 (
                        source_id TEXT PRIMARY KEY,
                        kind TEXT NOT NULL CHECK (kind IN ('pdf', 'explanation', 'markdown', 'obsidian')),
                        title TEXT NOT NULL,
                        language TEXT NOT NULL,
                        age_min_months INTEGER,
                        age_max_months INTEGER,
                        rights_confirmed INTEGER NOT NULL CHECK (rights_confirmed = 1),
                        rights_note TEXT,
                        original_file_name TEXT,
                        source_hash TEXT,
                        text_hash TEXT NOT NULL,
                        char_count INTEGER NOT NULL,
                        page_count INTEGER NOT NULL,
                        created_at TEXT NOT NULL
                    )
                    """
                )
                connection.execute(
                    """
                    INSERT INTO sources_v3(
                        source_id, kind, title, language, age_min_months, age_max_months,
                        rights_confirmed, rights_note, original_file_name, source_hash,
                        text_hash, char_count, page_count, created_at
                    )
                    SELECT source_id, kind, title, language, age_min_months, age_max_months,
                           rights_confirmed, rights_note, original_file_name, source_hash,
                           text_hash, char_count, page_count, created_at
                    FROM sources
                    """
                )
                connection.execute("DROP TABLE sources")
                connection.execute("ALTER TABLE sources_v3 RENAME TO sources")
                connection.execute("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
                connection.execute("PRAGMA user_version = 3")
        finally:
            connection.execute("PRAGMA foreign_keys = ON")
        version = 3
    if version == 3:
        columns = {row[1] for row in connection.execute("PRAGMA table_info(sources)").fetchall()}
        with connection:
            if "concept_ids" not in columns:
                connection.execute("ALTER TABLE sources ADD COLUMN concept_ids TEXT NOT NULL DEFAULT '[]'")
            connection.execute("UPDATE meta SET value = '4' WHERE key = 'schema_version'")
            connection.execute("PRAGMA user_version = 4")


def _initialize_schema(connection: sqlite3.Connection, info: EmbeddingInfo) -> None:
    _base_schema(connection)
    connection.execute("PRAGMA application_id = %d" % APPLICATION_ID)
    connection.execute("PRAGMA user_version = %d" % SCHEMA_VERSION)
    _ensure_default_collection(connection)
    initial = {
        "schema_version": str(SCHEMA_VERSION),
        "embedding_model": info.model_id,
        "embedding_revision": info.revision or "",
        "embedding_dimension": str(info.dimension),
        "embedding_normalized": "1" if info.normalized else "0",
    }
    for key, value in initial.items():
        connection.execute("INSERT OR IGNORE INTO meta(key, value) VALUES (?, ?)", (key, value))


def _ensure_embedding_compatible(connection: sqlite3.Connection, info: EmbeddingInfo) -> None:
    version = int(connection.execute("PRAGMA user_version").fetchone()[0])
    if version == 0:
        return
    _validate_schema(connection)
    meta = _get_meta(connection)
    expected = {
        "embedding_model": info.model_id,
        "embedding_revision": info.revision or "",
        "embedding_dimension": str(info.dimension),
        "embedding_normalized": "1" if info.normalized else "0",
    }
    for key, value in expected.items():
        existing = meta.get(key, "")
        if existing != value:
            raise StoreError(
                "该 POC 数据库已绑定另一套 embedding 配置；换 embedding 请新建数据库，"
                "不要混用向量。"
            )


def _ensure_vector_table(connection: sqlite3.Connection, dimension: int) -> None:
    row = connection.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'chunk_vectors'"
    ).fetchone()
    if row is not None:
        return
    if not isinstance(dimension, int) or not 1 <= dimension <= 8192:
        raise StoreError("embedding 维度超出 POC 支持范围。")
    connection.execute(
        f"CREATE VIRTUAL TABLE chunk_vectors USING vec0("
        f"embedding float[{dimension}] distance_metric=cosine)"
    )


def _snapshot_rows(snapshot: SourceSnapshot) -> tuple[Any, ...]:
    return (
        snapshot.source_id,
        snapshot.kind,
        snapshot.title,
        snapshot.language,
        snapshot.age_min_months,
        snapshot.age_max_months,
        1,
        snapshot.rights_note,
        snapshot.original_file_name,
        snapshot.source_hash,
        snapshot.text_hash,
        snapshot.char_count,
        snapshot.page_count,
        json.dumps(list(snapshot.concept_ids), ensure_ascii=False, separators=(",", ":")),
        _now(),
    )


def _prepare_source(
    connection: sqlite3.Connection,
    snapshot: SourceSnapshot,
) -> None:
    connection.execute(
        """
        INSERT INTO sources(
            source_id, kind, title, language, age_min_months, age_max_months,
            rights_confirmed, rights_note, original_file_name, source_hash,
            text_hash, char_count, page_count, concept_ids, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(source_id) DO UPDATE SET
            kind=excluded.kind, title=excluded.title, language=excluded.language,
            age_min_months=excluded.age_min_months, age_max_months=excluded.age_max_months,
            rights_confirmed=excluded.rights_confirmed, rights_note=excluded.rights_note,
            original_file_name=excluded.original_file_name, source_hash=excluded.source_hash,
            text_hash=excluded.text_hash, char_count=excluded.char_count,
            page_count=excluded.page_count, concept_ids=excluded.concept_ids,
            created_at=excluded.created_at
        """,
        _snapshot_rows(snapshot),
    )
    existing = connection.execute(
        "SELECT text FROM source_revisions WHERE source_id = ? AND text_hash = ?",
        (snapshot.source_id, snapshot.text_hash),
    ).fetchone()
    if existing is not None:
        if existing["text"] != snapshot.text:
            raise StoreError("同一 source_id/text_hash 对应了不同正文，拒绝覆盖。")
    else:
        connection.execute(
            "INSERT INTO source_revisions(source_id, text_hash, text, page_by_line, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            (
                snapshot.source_id,
                snapshot.text_hash,
                snapshot.text,
                json.dumps(snapshot.page_by_line) if snapshot.page_by_line is not None else None,
                _now(),
            ),
        )
    connection.execute(
        "DELETE FROM source_collections WHERE source_id = ?", (snapshot.source_id,)
    )
    collection_ids = list(dict.fromkeys([DEFAULT_COLLECTION_ID, *snapshot.collection_ids]))
    for collection_id in collection_ids:
        connection.execute(
            "INSERT OR IGNORE INTO collections(collection_id, title, created_at) VALUES (?, ?, ?)",
            (collection_id, collection_id, _now()),
        )
        connection.execute(
            "INSERT OR IGNORE INTO source_collections(source_id, collection_id) VALUES (?, ?)",
            (snapshot.source_id, collection_id),
        )


def record_retrieval_event(
    connection: sqlite3.Connection,
    *,
    generation_id: str,
    mode: str,
    status: str,
    degraded: bool,
    latency_ms: float | None,
    result_count: int,
    degradation_codes: Sequence[str],
    rerank_used: bool = False,
) -> None:
    """Persist only non-sensitive retrieval metadata; never the query or quotes."""

    connection.execute(
        """
        INSERT INTO retrieval_events(
            created_at, generation_id, mode, status, degraded, latency_ms,
            result_count, degradation_codes, rerank_used
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            _now(),
            generation_id,
            mode,
            status,
            1 if degraded else 0,
            latency_ms,
            result_count,
            json.dumps(list(degradation_codes), ensure_ascii=False, separators=(",", ":")),
            1 if rerank_used else 0,
        ),
    )


def _load_embedding_cache(connection: sqlite3.Connection, dimension: int) -> dict[str, bytes]:
    active_id = _get_meta(connection).get("active_generation_id")
    if not active_id:
        return {}
    rows = connection.execute(
        """
        SELECT c.text, c.heading_path, s.title, v.embedding
        FROM chunks c
        JOIN sources s ON s.source_id = c.source_id
        JOIN chunk_vectors v ON v.rowid = c.id
        WHERE c.generation_id = ?
        """,
        (active_id,),
    ).fetchall()
    cache: dict[str, bytes] = {}
    for row in rows:
        try:
            heading_path = tuple(json.loads(row["heading_path"]))
        except (TypeError, json.JSONDecodeError):
            continue
        text = embedding_text(str(row["title"]), heading_path, str(row["text"]))
        blob = bytes(row["embedding"]) if row["embedding"] is not None else b""
        if len(blob) == dimension * 4:
            cache[embedding_text_hash(text)] = blob
    return cache


def load_active_snapshots(connection: sqlite3.Connection) -> list[SourceSnapshot]:
    """Reconstruct snapshots for the active generation (used by incremental adapters)."""

    active_id = _get_meta(connection).get("active_generation_id")
    if not active_id:
        return []
    rows = connection.execute(
        """
        SELECT DISTINCT s.source_id, s.kind, s.title, s.language,
               s.age_min_months, s.age_max_months, s.rights_note,
               s.original_file_name, s.source_hash, s.page_count, s.text_hash,
               s.concept_ids, r.text, r.page_by_line
        FROM sources s
        JOIN chunks c ON c.source_id = s.source_id
        JOIN source_revisions r
          ON r.source_id = c.source_id AND r.text_hash = c.source_text_hash
        WHERE c.generation_id = ?
        ORDER BY s.source_id
        """,
        (active_id,),
    ).fetchall()
    snapshots: list[SourceSnapshot] = []
    for row in rows:
        raw_pages = json.loads(row["page_by_line"]) if row["page_by_line"] else None
        collection_rows = connection.execute(
            "SELECT collection_id FROM source_collections WHERE source_id = ? ORDER BY collection_id",
            (row["source_id"],),
        ).fetchall()
        collections = tuple(
            str(collection["collection_id"])
            for collection in collection_rows
            if str(collection["collection_id"]) != DEFAULT_COLLECTION_ID
        )
        try:
            raw_concepts = json.loads(row["concept_ids"]) if row["concept_ids"] else []
        except (TypeError, json.JSONDecodeError):
            raw_concepts = []
        concept_ids = tuple(str(item) for item in raw_concepts if isinstance(item, str))
        snapshots.append(
            SourceSnapshot(
                schema_version=1,
                kind=str(row["kind"]),
                source_id=str(row["source_id"]),
                title=str(row["title"]),
                language=str(row["language"]),
                age_min_months=row["age_min_months"],
                age_max_months=row["age_max_months"],
                rights_confirmed=True,
                rights_note=row["rights_note"],
                original_file_name=row["original_file_name"],
                source_hash=row["source_hash"],
                page_count=int(row["page_count"]),
                page_by_line=tuple(raw_pages) if raw_pages is not None else None,
                text=str(row["text"]),
                text_hash=str(row["text_hash"]),
                collection_ids=collections,
                concept_ids=concept_ids,
            )
        )
    return snapshots


def build_index(
    db_path: str | Path,
    snapshots: Sequence[SourceSnapshot],
    embedder: Any,
    chunking: ChunkingConfig | None = None,
    *,
    allow_empty: bool = False,
) -> BuildResult:
    """Build one complete generation and atomically make it active.

    The input snapshots are the complete corpus for the new generation.  Old
    generations remain for explicit cleanup/rollback but are never active.
    """

    config = chunking or ChunkingConfig()
    if not snapshots and not allow_empty:
        raise StoreError("至少需要一个已确认使用权的来源快照。")
    source_ids = [snapshot.source_id for snapshot in snapshots]
    if len(set(source_ids)) != len(source_ids):
        raise StoreError("同一次构建中存在重复的 source_id。")
    info: EmbeddingInfo = embedder.info
    if not info.normalized:
        raise StoreError("POC 只接受已归一化的 embedding。")

    prepared: list[tuple[SourceSnapshot, list[TextChunk]]] = []
    embedding_texts: list[str] = []
    for snapshot in snapshots:
        chunks = chunk_source(snapshot, config)
        if not chunks:
            raise StoreError(f"来源 {snapshot.source_id} 没有可索引的正文（可能只有标题或空行）。")
        prepared.append((snapshot, chunks))
        embedding_texts.extend(
            embedding_text(snapshot.title, chunk.heading_path, chunk.text) for chunk in chunks
        )
    chunk_count = len(embedding_texts)

    path = Path(db_path)
    connection = _connect(path)
    try:
        _validate_schema(connection)
        _migrate_schema_if_needed(connection)
        _ensure_embedding_compatible(connection, info)
        vector_count = chunk_count
        vector_keys = [embedding_text_hash(text) for text in embedding_texts]
        cache = _load_embedding_cache(connection, info.dimension)
        vector_blobs: list[bytes | None] = [cache.get(key) for key in vector_keys]
        missing = [index for index, blob in enumerate(vector_blobs) if blob is None]
        if missing:
            missing_vectors = embedder.encode([embedding_texts[index] for index in missing])
            try:
                missing_count = len(missing_vectors)
            except TypeError as error:
                raise StoreError("embedding 返回值不支持 len()。") from error
            if missing_count != len(missing):
                raise StoreError("embedding 数量与 chunk 数量不一致。")
            for offset, index in enumerate(missing):
                vector = missing_vectors[offset]
                if len(vector) != info.dimension:
                    raise StoreError("embedding 维度与模型声明不一致。")
                vector_blobs[index] = sqlite_vec.serialize_float32(
                    [float(item) for item in vector]
                )
        embedded_chunk_count = len(missing)
        reused_vector_count = chunk_count - embedded_chunk_count

        generation_id = "gen-" + uuid.uuid4().hex[:16]
        created_at = _now()
        with connection:
            _initialize_schema(connection, info)
            _ensure_embedding_compatible(connection, info)
            _ensure_vector_table(connection, info.dimension)
            old = _get_meta(connection).get("active_generation_id")
            connection.execute(
                """
                INSERT INTO index_generations(
                    generation_id, created_at, status, chunker_version, chunker_config,
                    embedding_text_version, embedder_id, embedder_revision,
                    embedding_dimension, embedding_device, embedding_normalized,
                    source_count, chunk_count
                ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (
                    generation_id,
                    created_at,
                    CHUNKER_VERSION,
                    json.dumps(config.as_dict(), ensure_ascii=False, separators=(",", ":")),
                    EMBEDDING_TEXT_VERSION,
                    info.model_id,
                    info.revision,
                    info.dimension,
                    info.device,
                    len(prepared),
                    chunk_count,
                ),
            )
            vector_cursor = 0
            for snapshot, chunks in prepared:
                _prepare_source(connection, snapshot)
                for chunk in chunks:
                    index_text = "\n".join(
                        [snapshot.title, *chunk.heading_path, chunk.text]
                    )
                    lexical = lexical_text(index_text)
                    cursor = connection.execute(
                        """
                        INSERT INTO chunks(
                            chunk_uid, generation_id, source_id, source_text_hash,
                            ordinal, page_start, page_end, char_start, char_end,
                            text, text_hash, heading_path, lexical_text
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            chunk.chunk_uid,
                            generation_id,
                            snapshot.source_id,
                            snapshot.text_hash,
                            chunk.ordinal,
                            chunk.page_start,
                            chunk.page_end,
                            chunk.start,
                            chunk.end,
                            chunk.text,
                            chunk.text_hash,
                            heading_path_json(chunk.heading_path),
                            lexical,
                        ),
                    )
                    chunk_row_id = int(cursor.lastrowid)
                    connection.execute(
                        "INSERT INTO chunks_fts(rowid, lexical_text) VALUES (?, ?)",
                        (chunk_row_id, lexical),
                    )
                    connection.execute(
                        "INSERT INTO chunk_vectors(rowid, embedding) VALUES (?, ?)",
                        (chunk_row_id, vector_blobs[vector_cursor]),
                    )
                    vector_cursor += 1
            if old and old != generation_id:
                connection.execute(
                    "UPDATE index_generations SET status = 'superseded' WHERE generation_id = ?",
                    (old,),
                )
            connection.execute(
                "INSERT INTO meta(key, value) VALUES ('active_generation_id', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (generation_id,),
            )
        database_bytes = path.stat().st_size if path.exists() else 0
        return BuildResult(
            db_path=str(path.resolve()),
            generation_id=generation_id,
            status="active",
            source_count=len(prepared),
            chunk_count=chunk_count,
            vector_count=vector_count,
            embedded_chunk_count=embedded_chunk_count,
            reused_vector_count=reused_vector_count,
            embedder_id=info.model_id,
            embedder_revision=info.revision,
            embedding_dimension=info.dimension,
            device=info.device,
            database_bytes=database_bytes,
            chunker_version=CHUNKER_VERSION,
            chunking=config.as_dict(),
        )
    finally:
        connection.close()


def describe_database(db_path: str | Path) -> dict[str, Any]:
    path = Path(db_path)
    if not path.exists():
        raise StoreError(f"POC 数据库不存在：{path}")
    connection = _connect(path)
    try:
        _validate_schema(connection)
        meta = _get_meta(connection)
        if meta.get("schema_version") != str(SCHEMA_VERSION):
            raise StoreError("目标数据库不是当前版本的 Yaya RAG POC 数据库。")
        active_id = meta.get("active_generation_id")
        if not active_id:
            raise StoreError("POC 数据库还没有可用的索引生成。")
        generation = connection.execute(
            "SELECT * FROM index_generations WHERE generation_id = ?", (active_id,)
        ).fetchone()
        if generation is None:
            raise StoreError("活动索引生成记录缺失。")
        sources = connection.execute(
            """
            SELECT s.source_id, s.kind, s.title, s.language, s.age_min_months,
                   s.age_max_months, s.text_hash, s.char_count, s.page_count,
                   COUNT(c.id) AS chunk_count
            FROM sources s
            JOIN chunks c ON c.source_id = s.source_id AND c.generation_id = ?
            GROUP BY s.source_id
            ORDER BY s.source_id
            """,
            (active_id,),
        ).fetchall()
        total_chunks = int(
            connection.execute(
                "SELECT COUNT(*) FROM chunks WHERE generation_id = ?", (active_id,)
            ).fetchone()[0]
        )
        vector_rows = int(connection.execute("SELECT COUNT(*) FROM chunk_vectors").fetchone()[0])
        total_generations = int(
            connection.execute("SELECT COUNT(*) FROM index_generations").fetchone()[0]
        )
        retrieval_events = int(
            connection.execute("SELECT COUNT(*) FROM retrieval_events").fetchone()[0]
        )
        return {
            "db_path": str(path.resolve()),
            "database_bytes": path.stat().st_size,
            "active_generation": {
                "generation_id": generation["generation_id"],
                "created_at": generation["created_at"],
                "status": generation["status"],
                "chunker_version": generation["chunker_version"],
                "chunker_config": json.loads(generation["chunker_config"]),
                "embedding_text_version": generation["embedding_text_version"],
                "embedder_id": generation["embedder_id"],
                "embedder_revision": generation["embedder_revision"],
                "embedding_dimension": generation["embedding_dimension"],
                "device": generation["embedding_device"],
                "source_count": generation["source_count"],
                "chunk_count": generation["chunk_count"],
            },
            "sources": [dict(row) for row in sources],
            "active_chunk_count": total_chunks,
            "vector_rows_all_generations": vector_rows,
            "generation_count": total_generations,
            "retrieval_events_count": retrieval_events,
        }
    finally:
        connection.close()
