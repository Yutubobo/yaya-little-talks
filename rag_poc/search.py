"""Hybrid lexical + vector retrieval with citations and bounded degradation."""

from __future__ import annotations

import json
import math
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Protocol

import sqlite_vec

from .embed_worker import EmbeddingClientUnavailable, EmbeddingTimeout
from .snapshot import sha256_text
from .store import StoreError, open_database, query_tokens, record_retrieval_event

DEFAULT_TOP_K = 5
DEFAULT_LEXICAL_LIMIT = 20
DEFAULT_VECTOR_LIMIT = 20
DEFAULT_RRF_K = 60
DEFAULT_TOTAL_TIMEOUT_MS = 800
DEFAULT_VECTOR_TIMEOUT_MS = 300
DEFAULT_MIN_VECTOR_SIMILARITY = 0.50
DEFAULT_MIN_LEXICAL_MATCHES = 2
DEFAULT_MAX_PER_SOURCE = 2
MAX_QUERY_CHARS = 300

_EN_STOPWORDS = frozenset({
    "a", "an", "the", "is", "am", "are", "was", "were", "be", "been", "being",
    "do", "does", "did", "what", "which", "who", "whom", "whose", "when", "where",
    "why", "how", "on", "in", "at", "to", "of", "for", "from", "by", "with",
    "about", "as", "and", "or", "but", "if", "then", "than", "this", "that",
    "these", "those", "it", "its", "i", "you", "your", "we", "our", "they",
    "their", "he", "she", "his", "her", "them", "me", "my", "please", "can",
    "could", "should", "would", "will", "shall", "may", "might", "must",
    "have", "has", "had", "not", "no", "so", "too", "very", "also", "just",
    "there", "here", "during",
})
_ZH_STOPWORDS = frozenset({
    "的", "了", "是", "在", "和", "与", "及", "或", "吗", "呢", "吧", "啊",
    "就", "也", "很", "我", "你", "他", "她", "它", "们", "有", "不", "要",
    "会", "能", "把", "被", "给", "到", "上", "下", "中", "里", "个", "这",
    "那", "哪", "谁", "几", "对", "从", "向", "为", "以", "之", "其",
    "什么", "怎么", "怎样", "如何", "为什么", "哪些", "哪个", "哪里",
    "可以", "应该", "需要", "一下", "多少", "是否", "这个", "那个", "这些",
    "那些", "我们", "你们", "他们", "时候", "上的",
})


class QueryEmbedder(Protocol):
    info: Any

    def encode_query(self, text: str, timeout_ms: int) -> list[float]: ...


class QueryReranker(Protocol):
    info: Any

    def rerank(self, query: str, documents: list[str]) -> list[float]: ...


@dataclass(frozen=True)
class SearchOptions:
    top_k: int = DEFAULT_TOP_K
    lexical_limit: int = DEFAULT_LEXICAL_LIMIT
    vector_limit: int = DEFAULT_VECTOR_LIMIT
    total_timeout_ms: int = DEFAULT_TOTAL_TIMEOUT_MS
    vector_timeout_ms: int = DEFAULT_VECTOR_TIMEOUT_MS
    rrf_k: int = DEFAULT_RRF_K
    min_vector_similarity: float = DEFAULT_MIN_VECTOR_SIMILARITY
    min_lexical_matches: int = DEFAULT_MIN_LEXICAL_MATCHES
    max_per_source: int = DEFAULT_MAX_PER_SOURCE
    collection_ids: tuple[str, ...] = ()
    source_ids: tuple[str, ...] = ()
    concept_ids: tuple[str, ...] = ()
    language: str | None = None
    age_months: int | None = None
    mode: Literal["hybrid", "lexical", "vector"] = "hybrid"
    rerank: bool = False
    rerank_top_n: int = 20

    def __post_init__(self) -> None:
        if self.mode not in ("hybrid", "lexical", "vector"):
            raise ValueError("mode 只能是 hybrid、lexical 或 vector。")
        for name, value, minimum, maximum in (
            ("top_k", self.top_k, 1, 20),
            ("lexical_limit", self.lexical_limit, 1, 100),
            ("vector_limit", self.vector_limit, 1, 100),
            ("total_timeout_ms", self.total_timeout_ms, 1, 60_000),
            ("vector_timeout_ms", self.vector_timeout_ms, 1, 60_000),
            ("rrf_k", self.rrf_k, 1, 1000),
            ("min_lexical_matches", self.min_lexical_matches, 1, 100),
            ("max_per_source", self.max_per_source, 1, 20),
            ("rerank_top_n", self.rerank_top_n, 1, 30),
        ):
            if not isinstance(value, int) or isinstance(value, bool) or not minimum <= value <= maximum:
                raise ValueError(f"{name} 必须在 {minimum}–{maximum} 之间。")
        if not isinstance(self.min_vector_similarity, (int, float)) or isinstance(self.min_vector_similarity, bool):
            raise ValueError("min_vector_similarity 必须是数字。")
        if not -1.0 <= float(self.min_vector_similarity) <= 1.0:
            raise ValueError("min_vector_similarity 必须在 -1–1 之间。")
        if self.language is not None and self.language not in ("zh", "en", "mixed", "unknown"):
            raise ValueError("language 只能是 zh、en、mixed、unknown 或 null。")
        if self.age_months is not None and (
            not isinstance(self.age_months, int)
            or isinstance(self.age_months, bool)
            or not 0 <= self.age_months <= 120
        ):
            raise ValueError("age_months 必须是 0–120 的整数或 null。")
        if len(self.collection_ids) > 20 or any(
            not isinstance(item, str) or not item or len(item) > 80
            for item in self.collection_ids
        ):
            raise ValueError("collection_ids 必须是最多 20 个非空字符串。")
        if len(self.concept_ids) > 20 or any(
            not isinstance(item, str)
            or not item.strip()
            or len(item) > 120
            or any(ord(char) < 32 or ord(char) == 127 for char in item)
            for item in self.concept_ids
        ):
            raise ValueError("concept_ids 必须是最多 20 个非空、无控制字符且不超过 120 字符的字符串。")
        if not isinstance(self.rerank, bool):
            raise ValueError("rerank 必须是布尔值。")

    def to_public_dict(self) -> dict[str, Any]:
        return {
            "mode": self.mode,
            "top_k": self.top_k,
            "collection_ids": list(self.collection_ids),
            "source_ids": list(self.source_ids),
            "concept_ids": list(self.concept_ids),
            "language": self.language,
            "age_months": self.age_months,
            "min_vector_similarity": self.min_vector_similarity,
            "min_lexical_matches": self.min_lexical_matches,
            "max_per_source": self.max_per_source,
            "rerank": self.rerank,
            "rerank_top_n": self.rerank_top_n,
        }


@dataclass(frozen=True)
class ActiveGeneration:
    generation_id: str
    embedder_id: str
    embedder_revision: str | None
    embedding_dimension: int
    embedding_normalized: bool

    def accepts(self, info: Any) -> bool:
        return (
            info.model_id == self.embedder_id
            and (info.revision or None) == self.embedder_revision
            and info.dimension == self.embedding_dimension
            and bool(info.normalized) == self.embedding_normalized
        )


def _elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000.0, 1)


def _active_generation(connection: sqlite3.Connection) -> ActiveGeneration:
    row = connection.execute(
        "SELECT value FROM meta WHERE key = 'active_generation_id'"
    ).fetchone()
    if row is None or not row["value"]:
        raise StoreError("POC 数据库还没有可用的索引生成。")
    generation = connection.execute(
        """
        SELECT generation_id, embedder_id, embedder_revision,
               embedding_dimension, embedding_normalized
        FROM index_generations WHERE generation_id = ?
        """,
        (row["value"],),
    ).fetchone()
    if generation is None:
        raise StoreError("活动索引生成记录缺失。")
    return ActiveGeneration(
        generation_id=str(generation["generation_id"]),
        embedder_id=str(generation["embedder_id"]),
        embedder_revision=generation["embedder_revision"],
        embedding_dimension=int(generation["embedding_dimension"]),
        embedding_normalized=bool(generation["embedding_normalized"]),
    )


def _filter_sql(options: SearchOptions, generation_id: str) -> tuple[str, list[Any]]:
    clauses = ["c.generation_id = ?"]
    parameters: list[Any] = [generation_id]
    if options.source_ids:
        placeholders = ", ".join("?" for _ in options.source_ids)
        clauses.append(f"c.source_id IN ({placeholders})")
        parameters.extend(options.source_ids)
    if options.collection_ids:
        placeholders = ", ".join("?" for _ in options.collection_ids)
        clauses.append(
            "c.source_id IN (SELECT source_id FROM source_collections "
            f"WHERE collection_id IN ({placeholders}))"
        )
        parameters.extend(options.collection_ids)
    if options.concept_ids:
        placeholders = ", ".join("?" for _ in options.concept_ids)
        clauses.append(
            "EXISTS (SELECT 1 FROM json_each(s.concept_ids) "
            f"WHERE json_each.value IN ({placeholders}))"
        )
        parameters.extend(options.concept_ids)
    if options.language is not None:
        clauses.append("s.language = ?")
        parameters.append(options.language)
    if options.age_months is not None:
        clauses.append("(s.age_min_months IS NULL OR s.age_min_months <= ?)")
        clauses.append("(s.age_max_months IS NULL OR s.age_max_months >= ?)")
        parameters.extend([options.age_months, options.age_months])
    return " AND ".join(clauses), parameters


def _search_terms(query: str) -> list[str]:
    terms = []
    for token in query_tokens(query):
        if token in _ZH_STOPWORDS:
            continue
        if token.isascii():
            if len(token) < 2 or token in _EN_STOPWORDS:
                continue
        terms.append(token)
    return list(dict.fromkeys(terms))


def _lexical_candidates(
    connection: sqlite3.Connection,
    generation_id: str,
    query: str,
    options: SearchOptions,
) -> list[dict[str, Any]]:
    tokens = _search_terms(query)
    if not tokens:
        return []
    # Tokens are generated by a restricted alphanumeric/Han regex, so quoting
    # them for FTS5 cannot introduce query syntax or a second statement.
    terms = tokens[:64]
    minimum_matches = min(options.min_lexical_matches, len(terms))
    expression = " OR ".join(f'"{term}"' for term in terms)
    where, parameters = _filter_sql(options, generation_id)
    rows = connection.execute(
        f"""
        SELECT c.id, c.lexical_text, bm25(chunks_fts) AS bm25_value
        FROM chunks_fts
        JOIN chunks c ON c.id = chunks_fts.rowid
        JOIN sources s ON s.source_id = c.source_id
        WHERE chunks_fts MATCH ? AND {where}
        ORDER BY bm25_value ASC, c.id ASC
        LIMIT ?
        """,
        [expression, *parameters, options.lexical_limit],
    ).fetchall()
    candidates: list[dict[str, Any]] = []
    for row in rows:
        indexed_tokens = set(str(row["lexical_text"]).split())
        matched = sum(1 for term in terms if term in indexed_tokens)
        if matched < minimum_matches:
            continue
        bm25_value = float(row["bm25_value"])
        if not math.isfinite(bm25_value):
            continue
        candidates.append(
            {
                "id": int(row["id"]),
                "rank": len(candidates) + 1,
                "bm25_score": -bm25_value,
                "matched_terms": matched,
            }
        )
        if len(candidates) >= options.lexical_limit:
            break
    return candidates


def _vector_candidates(
    connection: sqlite3.Connection,
    generation_id: str,
    query_vector: list[float],
    options: SearchOptions,
) -> list[dict[str, Any]]:
    where, parameters = _filter_sql(options, generation_id)
    rows = connection.execute(
        f"""
        SELECT c.id, vec_distance_cosine(v.embedding, ?) AS distance
        FROM chunks c
        JOIN chunk_vectors v ON v.rowid = c.id
        JOIN sources s ON s.source_id = c.source_id
        WHERE {where}
        ORDER BY distance ASC, c.id ASC
        LIMIT ?
        """,
        [sqlite_vec.serialize_float32([float(item) for item in query_vector]), *parameters, options.vector_limit],
    ).fetchall()
    candidates: list[dict[str, Any]] = []
    for row in rows:
        distance = float(row["distance"])
        if not math.isfinite(distance):
            continue
        similarity = 1.0 - distance
        if similarity < options.min_vector_similarity:
            continue
        candidates.append(
            {
                "id": int(row["id"]),
                "rank": len(candidates) + 1,
                "similarity": similarity,
            }
        )
        if len(candidates) >= options.vector_limit:
            break
    return candidates


def _merge_rrf(
    lexical: list[dict[str, Any]],
    vector: list[dict[str, Any]],
    rrf_k: int,
) -> list[dict[str, Any]]:
    merged: dict[int, dict[str, Any]] = {}
    for item in lexical:
        entry = merged.setdefault(
            item["id"],
            {"id": item["id"], "rrf": 0.0, "lexical_rank": None, "vector_rank": None,
             "bm25_score": None, "vector_similarity": None},
        )
        entry["rrf"] += 1.0 / (rrf_k + item["rank"])
        entry["lexical_rank"] = item["rank"]
        entry["bm25_score"] = item["bm25_score"]
        entry["matched_terms"] = item["matched_terms"]
    for item in vector:
        entry = merged.setdefault(
            item["id"],
            {"id": item["id"], "rrf": 0.0, "lexical_rank": None, "vector_rank": None,
             "bm25_score": None, "vector_similarity": None},
        )
        entry["rrf"] += 1.0 / (rrf_k + item["rank"])
        entry["vector_rank"] = item["rank"]
        entry["vector_similarity"] = item["similarity"]
    return sorted(
        merged.values(),
        key=lambda entry: (
            -entry["rrf"],
            -(entry["vector_similarity"] if entry["vector_similarity"] is not None else -1.0),
            entry["lexical_rank"] if entry["lexical_rank"] is not None else 10**9,
            entry["id"],
        ),
    )


def _verify_page_mapping(
    source_kind: str,
    snapshot_text: str,
    page_by_line_raw: str | None,
    start: int,
    end: int,
    page_start: int | None,
    page_end: int | None,
) -> bool:
    if source_kind != "pdf":
        return page_start is None and page_end is None
    if page_by_line_raw is None or page_start is None or page_end is None or page_start != page_end:
        return False
    try:
        page_by_line = json.loads(page_by_line_raw)
    except (TypeError, json.JSONDecodeError):
        return False
    lines = snapshot_text.split("\n")
    if not isinstance(page_by_line, list) or len(page_by_line) != len(lines):
        return False
    cursor = 0
    for index, line in enumerate(lines):
        line_start = cursor
        line_end = cursor + len(line)
        if start < line_end and end > line_start and line.strip():
            if page_by_line[index] != page_start:
                return False
        cursor = line_end + 1
    return True


def _citation_result(
    connection: sqlite3.Connection,
    generation_id: str,
    merged: dict[str, Any],
    rank: int,
) -> dict[str, Any] | None:
    row = connection.execute(
        """
        SELECT c.id, c.chunk_uid, c.source_id, c.page_start, c.page_end,
               c.char_start, c.char_end, c.text, c.text_hash, c.heading_path,
               s.title, s.kind, s.concept_ids, r.text AS snapshot_text, r.page_by_line
        FROM chunks c
        JOIN sources s ON s.source_id = c.source_id
        JOIN source_revisions r
          ON r.source_id = c.source_id AND r.text_hash = c.source_text_hash
        WHERE c.generation_id = ? AND c.id = ?
        """,
        (generation_id, merged["id"]),
    ).fetchone()
    if row is None:
        return None
    start = int(row["char_start"])
    end = int(row["char_end"])
    snapshot_text = str(row["snapshot_text"])
    if start < 0 or end < start or end > len(snapshot_text):
        return None
    quote = snapshot_text[start:end]
    if quote != row["text"] or sha256_text(quote) != row["text_hash"]:
        return None
    if not _verify_page_mapping(
        str(row["kind"]),
        snapshot_text,
        row["page_by_line"],
        start,
        end,
        row["page_start"],
        row["page_end"],
    ):
        return None
    try:
        heading_path = json.loads(row["heading_path"])
    except (TypeError, json.JSONDecodeError):
        return None
    if not isinstance(heading_path, list) or any(not isinstance(item, str) for item in heading_path):
        return None
    try:
        raw_concept_ids = json.loads(row["concept_ids"]) if row["concept_ids"] else []
    except (TypeError, json.JSONDecodeError):
        raw_concept_ids = []
    concept_ids = [item for item in raw_concept_ids if isinstance(item, str)]
    page_start = row["page_start"]
    page_end = row["page_end"]
    if row["kind"] == "pdf" and page_start is not None and page_start == page_end:
        citation_label = f"{row['title']} · 第 {page_start} 页"
    elif row["kind"] in ("obsidian", "markdown"):
        citation_label = str(row["title"])
    else:
        citation_label = f"{row['title']} · 知识点解释"
    return {
        "rank": rank,
        "chunk_id": str(row["chunk_uid"]),
        "source_id": str(row["source_id"]),
        "source_type": str(row["kind"]),
        "title": str(row["title"]),
        "page_start": page_start,
        "page_end": page_end,
        "heading_path": heading_path,
        "concept_ids": concept_ids,
        "quote": quote,
        "quote_hash": str(row["text_hash"]),
        "citation": {
            "label": citation_label,
            "source_id": str(row["source_id"]),
            "chunk_id": str(row["chunk_uid"]),
            "page_start": page_start,
            "page_end": page_end,
            "char_start": start,
            "char_end": end,
            "verified": True,
        },
        "rrf_score": round(float(merged["rrf"]), 6),
        "rerank_score": (
            round(float(merged["rerank_score"]), 6)
            if merged.get("rerank_score") is not None
            else None
        ),
        "vector_similarity": (
            round(float(merged["vector_similarity"]), 6)
            if merged["vector_similarity"] is not None
            else None
        ),
        "bm25_score": (
            round(float(merged["bm25_score"]), 6) if merged["bm25_score"] is not None else None
        ),
        "lexical_rank": merged["lexical_rank"],
        "vector_rank": merged["vector_rank"],
    }


def _rerank_candidates(
    connection: sqlite3.Connection,
    generation_id: str,
    query: str,
    merged: list[dict[str, Any]],
    options: SearchOptions,
    reranker: QueryReranker,
) -> list[dict[str, Any]]:
    pool = merged[: options.rerank_top_n]
    if not pool:
        return merged
    placeholders = ", ".join("?" for _ in pool)
    rows = connection.execute(
        f"""
        SELECT c.id, c.text, s.title
        FROM chunks c JOIN sources s ON s.source_id = c.source_id
        WHERE c.generation_id = ? AND c.id IN ({placeholders})
        """,
        [generation_id, *[item["id"] for item in pool]],
    ).fetchall()
    by_id = {int(row["id"]): row for row in rows}
    documents: list[str] = []
    for item in pool:
        row = by_id.get(item["id"])
        if row is None:
            raise ValueError("reranker 候选缺少正文。")
        documents.append(f"{row['title']}\n{row['text']}")
    scores = reranker.rerank(query, documents)
    if len(scores) != len(pool) or any(not math.isfinite(score) for score in scores):
        raise ValueError("reranker 返回了无效分数。")
    reranked = [
        {**item, "rerank_score": float(scores[index])}
        for index, item in enumerate(pool)
    ]
    reranked.sort(key=lambda item: (-item["rerank_score"], -item["rrf"], item["id"]))
    return reranked + merged[len(pool):]


def search_index(
    db_path: str | Path,
    query: str,
    *,
    options: SearchOptions | None = None,
    embedder: QueryEmbedder | None = None,
    embedder_unavailable_reason: str | None = None,
    reranker: QueryReranker | None = None,
    reranker_unavailable_reason: str | None = None,
) -> dict[str, Any]:
    """Search the active generation; never generate an answer from a model."""

    options = options or SearchOptions()
    if not isinstance(query, str):
        raise ValueError("query 必须是字符串。")
    normalized = " ".join(query.split())
    if not normalized or len(normalized) > MAX_QUERY_CHARS:
        raise ValueError(f"query 不能为空且不能超过 {MAX_QUERY_CHARS} 字符。")
    if any(ord(char) < 32 or ord(char) == 127 for char in normalized):
        raise ValueError("query 含有控制字符。")
    started = time.perf_counter()
    deadline = started + options.total_timeout_ms / 1000.0
    timings: dict[str, float | None] = {
        "lexical_ms": None,
        "embedding_ms": None,
        "vector_sql_ms": None,
        "rerank_ms": None,
        "total_ms": None,
    }
    reasons: list[str] = []
    connection = open_database(db_path)
    try:
        generation = _active_generation(connection)
        lexical: list[dict[str, Any]] = []
        vector: list[dict[str, Any]] = []
        lexical_attempted = options.mode in ("hybrid", "lexical")
        vector_attempted = options.mode in ("hybrid", "vector")
        lexical_ok = not lexical_attempted
        vector_ok = not vector_attempted

        if lexical_attempted:
            lexical_started = time.perf_counter()
            try:
                lexical = _lexical_candidates(connection, generation.generation_id, normalized, options)
                lexical_ok = True
            except sqlite3.Error:
                reasons.append("lexical_unavailable")
            timings["lexical_ms"] = _elapsed_ms(lexical_started)

        provider = embedder if vector_attempted else None
        if vector_attempted:
            if embedder_unavailable_reason:
                reasons.append(embedder_unavailable_reason)
            elif provider is None:
                reasons.append("embedding_unavailable")
            elif not generation.accepts(provider.info):
                provider = None
                reasons.append("embedding_mismatch")
            remaining_ms = int((deadline - time.perf_counter()) * 1000)
            if provider is not None and remaining_ms <= 0:
                provider = None
                reasons.append("total_budget_exhausted")
            if provider is not None:
                vector_started = time.perf_counter()
                try:
                    query_vector = provider.encode_query(
                        normalized,
                        min(options.vector_timeout_ms, remaining_ms),
                    )
                    timings["embedding_ms"] = _elapsed_ms(vector_started)
                    if len(query_vector) != generation.embedding_dimension:
                        raise ValueError("query embedding 维度不匹配。")
                    sql_started = time.perf_counter()
                    vector = _vector_candidates(
                        connection, generation.generation_id, query_vector, options
                    )
                    timings["vector_sql_ms"] = _elapsed_ms(sql_started)
                    if time.perf_counter() > deadline:
                        vector = []
                        reasons.append("total_budget_exhausted")
                    else:
                        vector_ok = True
                except EmbeddingTimeout:
                    reasons.append("vector_timeout")
                    timings["embedding_ms"] = _elapsed_ms(vector_started)
                except EmbeddingClientUnavailable:
                    reasons.append("embedding_unavailable")
                    timings["embedding_ms"] = _elapsed_ms(vector_started)
                except (sqlite3.Error, ValueError, OSError):
                    reasons.append("vector_unavailable")
                    if timings["embedding_ms"] is None:
                        timings["embedding_ms"] = _elapsed_ms(vector_started)

        ok_to_answer = (lexical_attempted and lexical_ok) or (vector_attempted and vector_ok)
        merged = _merge_rrf(
            lexical if lexical_ok else [],
            vector if vector_ok else [],
            options.rrf_k,
        ) if ok_to_answer else []
        rerank_applied = False
        if options.rerank and merged:
            if reranker_unavailable_reason:
                reasons.append(reranker_unavailable_reason)
            elif reranker is None:
                reasons.append("rerank_unavailable")
            elif time.perf_counter() >= deadline:
                reasons.append("total_budget_exhausted")
            else:
                rerank_started = time.perf_counter()
                try:
                    merged = _rerank_candidates(
                        connection,
                        generation.generation_id,
                        normalized,
                        merged,
                        options,
                        reranker,
                    )
                    rerank_applied = True
                except Exception:
                    reasons.append("rerank_unavailable")
                finally:
                    timings["rerank_ms"] = _elapsed_ms(rerank_started)
                if rerank_applied and time.perf_counter() > deadline:
                    reasons.append("rerank_budget_exhausted")
        results: list[dict[str, Any]] = []
        dropped_unverified = 0
        skipped_for_source_cap = 0
        selected_per_source: dict[str, int] = {}
        for item in merged:
            if len(results) >= options.top_k:
                break
            verified = _citation_result(connection, generation.generation_id, item, len(results) + 1)
            if verified is None:
                dropped_unverified += 1
                continue
            source_id = str(verified["source_id"])
            if selected_per_source.get(source_id, 0) >= options.max_per_source:
                skipped_for_source_cap += 1
                continue
            results.append(verified)
            selected_per_source[source_id] = selected_per_source.get(source_id, 0) + 1
        if dropped_unverified:
            reasons.append("citation_verification_failed")

        if not ok_to_answer or (merged and not results and dropped_unverified):
            status = "unavailable"
            results = []
        elif not results:
            status = "no_evidence"
        else:
            status = "degraded" if reasons else "ok"
        timings["total_ms"] = _elapsed_ms(started)
        degraded_out = bool(reasons) and ok_to_answer
        try:
            with connection:
                record_retrieval_event(
                    connection,
                    generation_id=generation.generation_id,
                    mode=options.mode,
                    status=status,
                    degraded=degraded_out,
                    latency_ms=timings["total_ms"],
                    result_count=len(results),
                    degradation_codes=list(dict.fromkeys(reasons)),
                    rerank_used=rerank_applied,
                )
        except sqlite3.Error:
            pass
        return {
            "query": normalized,
            "generation_id": generation.generation_id,
            "mode": options.mode,
            "status": status,
            "degraded": degraded_out,
            "degradation_reasons": list(dict.fromkeys(reasons)),
            "options": options.to_public_dict(),
            "budget_ms": {
                "total": options.total_timeout_ms,
                "vector": options.vector_timeout_ms,
            },
            "results": results,
            "rerank_applied": rerank_applied,
            "dropped_unverified": dropped_unverified,
            "skipped_for_source_cap": skipped_for_source_cap,
            "timing_ms": timings,
        }
    finally:
        connection.close()
