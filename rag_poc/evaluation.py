"""Frozen retrieval evaluation harness for the independent RAG POC.

It evaluates retrieval and citation grounding only.  There is no generated
answer, so answer correctness or child-safety quality is deliberately out of
scope.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .search import (
    DEFAULT_MAX_PER_SOURCE,
    DEFAULT_MIN_LEXICAL_MATCHES,
    DEFAULT_MIN_VECTOR_SIMILARITY,
    DEFAULT_TOTAL_TIMEOUT_MS,
    DEFAULT_VECTOR_TIMEOUT_MS,
    SearchOptions,
    search_index,
)
from .snapshot import sha256_text
from .store import open_database

EVAL_SCHEMA_VERSION = 1
EVAL_TYPES = ("direct", "paraphrase", "cross_lingual", "multi_chunk", "unanswerable")
SPLITS = ("dev", "test")
SEARCH_MODES = ("lexical", "vector", "hybrid")
RERANK_MODE = "hybrid_rerank"
SEMANTIC_TYPES = ("paraphrase", "cross_lingual")

THRESHOLDS = {
    "recall_at_5_min": 0.80,
    "ndcg_at_5_min": 0.65,
    "semantic_extra_hits_min": 2,
    "no_answer_false_positive_rate_max": 0.10,
    "citation_valid_rate_min": 1.0,
    "p95_ms_max": 300.0,
    "hard_budget_ms": 800.0,
    "hard_budget_tolerance_ms": 25.0,
}


class EvaluationError(ValueError):
    """The evaluation file or database cannot be evaluated as requested."""


@dataclass(frozen=True)
class EvaluationQuery:
    query_id: str
    split: str
    query_type: str
    query: str
    relevant: tuple[dict[str, Any], ...]


def _require_str(value: Any, name: str, *, max_length: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise EvaluationError(f"{name} 必须是非空且不超过 {max_length} 字符的字符串。")
    return value.strip()


def parse_evaluation(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict) or raw.get("schema_version") != EVAL_SCHEMA_VERSION:
        raise EvaluationError("评测文件 schema_version 不受支持。")
    name = _require_str(raw.get("name"), "name", max_length=120)
    raw_queries = raw.get("queries")
    if not isinstance(raw_queries, list) or not raw_queries:
        raise EvaluationError("评测文件必须包含 queries。")
    queries: list[EvaluationQuery] = []
    seen_ids: set[str] = set()
    for index, item in enumerate(raw_queries, start=1):
        if not isinstance(item, dict):
            raise EvaluationError(f"第 {index} 条 query 必须是对象。")
        query_id = _require_str(item.get("id"), f"queries[{index}].id", max_length=80)
        if query_id in seen_ids:
            raise EvaluationError(f"查询 id 重复：{query_id}")
        seen_ids.add(query_id)
        split = item.get("split")
        if split not in SPLITS:
            raise EvaluationError(f"{query_id}: split 只能是 dev 或 test。")
        query_type = item.get("type")
        if query_type not in EVAL_TYPES:
            raise EvaluationError(f"{query_id}: type 不在允许列表内。")
        query = _require_str(item.get("query"), f"{query_id}.query", max_length=300)
        raw_relevant = item.get("relevant")
        if not isinstance(raw_relevant, list):
            raise EvaluationError(f"{query_id}: relevant 必须是列表。")
        relevant: list[dict[str, Any]] = []
        for label_index, label in enumerate(raw_relevant, start=1):
            if not isinstance(label, dict):
                raise EvaluationError(f"{query_id}: relevant[{label_index}] 必须是对象。")
            source_id = _require_str(label.get("source_id"), f"{query_id}.relevant[{label_index}].source_id", max_length=170)
            quote = _require_str(label.get("quote"), f"{query_id}.relevant[{label_index}].quote", max_length=500)
            page = label.get("page")
            if page is not None and (
                not isinstance(page, int) or isinstance(page, bool) or page < 1
            ):
                raise EvaluationError(f"{query_id}: relevant[{label_index}].page 必须是正整数或 null。")
            relevant.append({"source_id": source_id, "quote": quote, "page": page})
        if query_type == "unanswerable" and relevant:
            raise EvaluationError(f"{query_id}: 无答案题不能带 relevant 标注。")
        if query_type != "unanswerable" and not relevant:
            raise EvaluationError(f"{query_id}: 有答案题至少需要一个 relevant 标注。")
        queries.append(
            EvaluationQuery(
                query_id=query_id,
                split=split,
                query_type=query_type,
                query=query,
                relevant=tuple(relevant),
            )
        )
    if not any(q.split == "test" for q in queries):
        raise EvaluationError("评测文件没有 test 集，无法按冻结门禁验收。")
    return {"name": name, "queries": queries, "description": raw.get("description", "")}


def load_evaluation_file(path: str | Path) -> tuple[dict[str, Any], str]:
    file_path = Path(path)
    try:
        raw_bytes = file_path.read_bytes()
        raw = json.loads(raw_bytes.decode("utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise EvaluationError(f"无法读取评测 JSON：{file_path}") from error
    return parse_evaluation(raw), "sha256:" + hashlib.sha256(raw_bytes).hexdigest()


def _chunk_gold_map(connection: Any, generation_id: str, queries: list[EvaluationQuery]) -> dict[str, set[str]]:
    source_rows = connection.execute(
        """
        SELECT DISTINCT s.source_id, s.kind
        FROM chunks c JOIN sources s ON s.source_id = c.source_id
        WHERE c.generation_id = ?
        """,
        (generation_id,),
    ).fetchall()
    active_source_kinds = {str(row["source_id"]): str(row["kind"]) for row in source_rows}
    chunk_rows = connection.execute(
        """
        SELECT chunk_uid, source_id, page_start, page_end, text
        FROM chunks WHERE generation_id = ?
        """,
        (generation_id,),
    ).fetchall()
    gold: dict[str, set[str]] = {}
    for query in queries:
        relevant_ids: set[str] = set()
        for label_index, label in enumerate(query.relevant, start=1):
            source_id = label["source_id"]
            if source_id not in active_source_kinds:
                raise EvaluationError(
                    f"{query.query_id}: 标注来源不在活动索引中：{source_id}"
                )
            kind = active_source_kinds[source_id]
            if kind == "pdf" and label["page"] is None:
                raise EvaluationError(f"{query.query_id}: PDF 标注必须填写 page。")
            if kind != "pdf" and label["page"] is not None:
                raise EvaluationError(f"{query.query_id}: 非 PDF 标注不能填写 page。")
            matches = [
                str(row["chunk_uid"])
                for row in chunk_rows
                if str(row["source_id"]) == source_id
                and label["quote"] in str(row["text"])
                and (
                    label["page"] is None
                    or row["page_start"] is None
                    or row["page_start"] <= label["page"] <= row["page_end"]
                )
            ]
            if not matches:
                raise EvaluationError(
                    f"{query.query_id}: relevant[{label_index}] 的 quote 不在活动索引的该来源/页中。"
                )
            relevant_ids.update(matches)
        gold[query.query_id] = relevant_ids
    return gold


def _verify_result_citation(
    connection: Any,
    generation_id: str,
    result: dict[str, Any],
) -> bool:
    citation = result.get("citation")
    if not isinstance(citation, dict) or citation.get("verified") is not True:
        return False
    row = connection.execute(
        """
        SELECT c.source_id, c.page_start, c.page_end, c.char_start, c.char_end,
               c.text, c.text_hash, r.text AS snapshot_text
        FROM chunks c
        JOIN source_revisions r
          ON r.source_id = c.source_id AND r.text_hash = c.source_text_hash
        WHERE c.generation_id = ? AND c.chunk_uid = ?
        """,
        (generation_id, result.get("chunk_id")),
    ).fetchone()
    if row is None:
        return False
    start = int(row["char_start"])
    end = int(row["char_end"])
    snapshot_text = str(row["snapshot_text"])
    if start < 0 or end > len(snapshot_text) or end < start:
        return False
    quote = snapshot_text[start:end]
    return bool(
        quote == row["text"] == result.get("quote")
        and row["text_hash"] == result.get("quote_hash") == sha256_text(quote)
        and result.get("source_id") == row["source_id"] == citation.get("source_id")
        and result.get("chunk_id") == citation.get("chunk_id")
        and result.get("page_start") == row["page_start"] == citation.get("page_start")
        and result.get("page_end") == row["page_end"] == citation.get("page_end")
        and citation.get("char_start") == start
        and citation.get("char_end") == end
    )


def _percentile(values: list[float], fraction: float) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    index = max(0, math.ceil(fraction * len(ordered)) - 1)
    return round(ordered[index], 1)


def _mean(values: list[float]) -> float:
    return sum(values) / len(values) if values else 0.0


def _summarize(records: list[dict[str, Any]]) -> dict[str, Any]:
    answerable = [record for record in records if record["type"] != "unanswerable"]
    unanswerable = [record for record in records if record["type"] == "unanswerable"]
    latencies = [float(record["total_ms"]) for record in records if record["total_ms"] is not None]
    returned_count = sum(int(record["returned_count"]) for record in records)
    invalid_citations = sum(int(record["invalid_citations"]) for record in records)
    status_counts: dict[str, int] = {}
    for record in records:
        status = str(record["status"])
        status_counts[status] = status_counts.get(status, 0) + 1
    return {
        "queries": len(records),
        "answerable": len(answerable),
        "unanswerable": len(unanswerable),
        "recall_at_5": round(_mean([record["evidence_recall"] for record in answerable]), 6),
        "hit_at_5": round(_mean([1.0 if record["hit_at_5"] else 0.0 for record in answerable]), 6),
        "ndcg_at_5": round(_mean([record["ndcg_at_5"] for record in answerable]), 6),
        "mrr_at_5": round(_mean([record["mrr_at_5"] for record in answerable]), 6),
        "no_answer_false_positive_rate": round(
            len([record for record in unanswerable if record["false_positive"]]) / len(unanswerable)
            if unanswerable else 0.0,
            6,
        ),
        "citation_valid_rate": round(
            1.0 - invalid_citations / returned_count if returned_count else 1.0,
            6,
        ),
        "returned_results": returned_count,
        "invalid_citations": invalid_citations,
        "degraded_queries": len([record for record in records if record["degraded"]]),
        "status_counts": status_counts,
        "p50_ms": _percentile(latencies, 0.50),
        "p95_ms": _percentile(latencies, 0.95),
        "max_ms": round(max(latencies), 1) if latencies else None,
    }


def _mode_options(
    mode: str,
    *,
    total_timeout_ms: int,
    vector_timeout_ms: int,
    min_vector_similarity: float,
    min_lexical_matches: int,
    max_per_source: int,
    rerank_top_n: int = 20,
) -> SearchOptions:
    return SearchOptions(
        mode="hybrid" if mode == RERANK_MODE else mode,
        top_k=5,
        total_timeout_ms=total_timeout_ms,
        vector_timeout_ms=vector_timeout_ms,
        min_vector_similarity=min_vector_similarity,
        min_lexical_matches=min_lexical_matches,
        max_per_source=max_per_source,
        rerank=mode == RERANK_MODE,
        rerank_top_n=rerank_top_n,
    )


def evaluate_index(
    db_path: str | Path,
    evaluation: dict[str, Any],
    *,
    embedder: Any = None,
    evaluation_sha256: str | None = None,
    total_timeout_ms: int = DEFAULT_TOTAL_TIMEOUT_MS,
    vector_timeout_ms: int = DEFAULT_VECTOR_TIMEOUT_MS,
    min_vector_similarity: float = DEFAULT_MIN_VECTOR_SIMILARITY,
    min_lexical_matches: int = DEFAULT_MIN_LEXICAL_MATCHES,
    max_per_source: int = DEFAULT_MAX_PER_SOURCE,
    reranker: Any = None,
    reranker_unavailable_reason: str | None = None,
    include_rerank: bool = False,
    rerank_top_n: int = 20,
) -> dict[str, Any]:
    parsed = evaluation
    if not isinstance(parsed, dict) or "queries" not in parsed or not isinstance(parsed["queries"], list):
        parsed = parse_evaluation(evaluation)
    queries: list[EvaluationQuery] = parsed["queries"]
    if not queries or any(not isinstance(query, EvaluationQuery) for query in queries):
        raise EvaluationError("评测对象没有经过 parse_evaluation 处理。")

    connection = open_database(db_path)
    try:
        active_row = connection.execute(
            "SELECT value FROM meta WHERE key = 'active_generation_id'"
        ).fetchone()
        if active_row is None or not active_row["value"]:
            raise EvaluationError("POC 数据库还没有活动索引。")
        generation_id = str(active_row["value"])
        gold = _chunk_gold_map(connection, generation_id, queries)
        modes = list(SEARCH_MODES) + ([RERANK_MODE] if include_rerank else [])
        details_by_mode: dict[str, list[dict[str, Any]]] = {mode: [] for mode in modes}
        for mode in modes:
            options = _mode_options(
                mode,
                total_timeout_ms=total_timeout_ms,
                vector_timeout_ms=vector_timeout_ms,
                min_vector_similarity=min_vector_similarity,
                min_lexical_matches=min_lexical_matches,
                max_per_source=max_per_source,
                rerank_top_n=rerank_top_n,
            )
            for query in queries:
                outcome = search_index(
                    db_path,
                    query.query,
                    options=options,
                    embedder=embedder if mode != "lexical" else None,
                    reranker=reranker if mode == RERANK_MODE else None,
                    reranker_unavailable_reason=(
                        reranker_unavailable_reason if mode == RERANK_MODE else None
                    ),
                )
                returned_ids = [str(result["chunk_id"]) for result in outcome["results"][:5]]
                relevant_ids = gold[query.query_id]
                hits = [chunk_id for chunk_id in returned_ids if chunk_id in relevant_ids]
                hit_at_5 = bool(hits)
                if query.query_type == "unanswerable":
                    evidence_recall = 0.0
                    ndcg = 0.0
                    mrr = 0.0
                    false_positive = bool(outcome["results"])
                else:
                    evidence_recall = (
                        len(set(hits)) / len(relevant_ids) if relevant_ids else 0.0
                    )
                    dcg = sum(
                        1.0 / math.log2(rank + 1)
                        for rank, chunk_id in enumerate(returned_ids, start=1)
                        if chunk_id in relevant_ids
                    )
                    ideal_count = min(len(relevant_ids), 5)
                    ideal_dcg = sum(1.0 / math.log2(rank + 1) for rank in range(1, ideal_count + 1))
                    ndcg = dcg / ideal_dcg if ideal_dcg else 0.0
                    mrr = next(
                        (
                            1.0 / rank
                            for rank, chunk_id in enumerate(returned_ids, start=1)
                            if chunk_id in relevant_ids
                        ),
                        0.0,
                    )
                    false_positive = False
                invalid_citations = sum(
                    0 if _verify_result_citation(connection, generation_id, result) else 1
                    for result in outcome["results"]
                )
                details_by_mode[mode].append(
                    {
                        "id": query.query_id,
                        "split": query.split,
                        "type": query.query_type,
                        "query": query.query,
                        "status": outcome["status"],
                        "degraded": outcome["degraded"],
                        "degradation_reasons": outcome["degradation_reasons"],
                        "total_ms": outcome["timing_ms"]["total_ms"],
                        "returned_ids": returned_ids,
                        "returned_count": len(outcome["results"]),
                        "relevant_count": len(relevant_ids),
                        "hit_at_5": hit_at_5,
                        "evidence_recall": evidence_recall,
                        "ndcg_at_5": ndcg,
                        "mrr_at_5": mrr,
                        "false_positive": false_positive,
                        "invalid_citations": invalid_citations,
                    }
                )
    finally:
        connection.close()

    metrics: dict[str, dict[str, dict[str, Any]]] = {}
    overall_metrics: dict[str, dict[str, Any]] = {}
    for mode in modes:
        overall_metrics[mode] = _summarize(details_by_mode[mode])
        metrics[mode] = {}
        for split in SPLITS:
            metrics[mode][split] = _summarize(
                [record for record in details_by_mode[mode] if record["split"] == split]
            )

    lexical_test = metrics["lexical"]["test"]
    hybrid_test = metrics["hybrid"]["test"]
    semantic_types = set(SEMANTIC_TYPES)
    semantic_hybrid_hits = len([
        record for record in details_by_mode["hybrid"]
        if record["split"] == "test" and record["type"] in semantic_types and record["hit_at_5"]
    ])
    semantic_lexical_hits = len([
        record for record in details_by_mode["lexical"]
        if record["split"] == "test" and record["type"] in semantic_types and record["hit_at_5"]
    ])
    semantic_extra_hits = semantic_hybrid_hits - semantic_lexical_hits
    hybrid_test_records = [
        record for record in details_by_mode["hybrid"] if record["split"] == "test"
    ]
    over_budget = len([
        record for record in hybrid_test_records
        if record["total_ms"] is not None
        and float(record["total_ms"]) > THRESHOLDS["hard_budget_ms"] + THRESHOLDS["hard_budget_tolerance_ms"]
    ])
    criteria = {
        "recall_at_5": hybrid_test["recall_at_5"] >= THRESHOLDS["recall_at_5_min"],
        "ndcg_at_5": hybrid_test["ndcg_at_5"] >= THRESHOLDS["ndcg_at_5_min"],
        "semantic_gain_over_bm25": (
            semantic_extra_hits >= THRESHOLDS["semantic_extra_hits_min"]
            and hybrid_test["recall_at_5"] >= lexical_test["recall_at_5"]
        ),
        "no_answer_false_positive_rate": (
            hybrid_test["no_answer_false_positive_rate"]
            <= THRESHOLDS["no_answer_false_positive_rate_max"]
        ),
        "citation_valid_rate": (
            hybrid_test["citation_valid_rate"] >= THRESHOLDS["citation_valid_rate_min"]
        ),
        "p95_ms": (
            hybrid_test["p95_ms"] is not None
            and hybrid_test["p95_ms"] <= THRESHOLDS["p95_ms_max"]
        ),
        "hard_budget": over_budget == 0,
    }
    gate = {
        "passed": all(criteria.values()),
        "criteria": criteria,
        "thresholds": THRESHOLDS,
        "semantic_hits": {
            "hybrid_test": semantic_hybrid_hits,
            "lexical_test": semantic_lexical_hits,
            "extra": semantic_extra_hits,
        },
        "hybrid_test_over_budget": over_budget,
        "note": "只评价资料检索和引用，不评价生成式回答、儿童适龄性或学习效果。",
    }
    return {
        "schema_version": 1,
        "evaluation": {
            "name": parsed["name"],
            "sha256": evaluation_sha256,
            "query_count": len(queries),
            "dev_count": len([q for q in queries if q.split == "dev"]),
            "test_count": len([q for q in queries if q.split == "test"]),
        },
        "generation_id": generation_id,
        "metrics": {mode: metrics[mode] for mode in modes},
        "overall": overall_metrics,
        "gate": gate,
        "details": details_by_mode,
    }
