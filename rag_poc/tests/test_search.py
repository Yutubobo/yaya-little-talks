from __future__ import annotations

import sqlite3
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

from rag_poc.chunking import ChunkingConfig
from rag_poc.embed_worker import EmbeddingTimeout
from rag_poc.embedder import EmbeddingInfo
from rag_poc.search import SearchOptions, search_index
from rag_poc.store import build_index, embedding_text, open_database, query_tokens
from rag_poc.tests._helpers import FakeEmbedder, make_snapshot


class MapQueryEmbedder:
    def __init__(
        self,
        info: EmbeddingInfo,
        vectors: dict[str, list[float]] | None = None,
        *,
        default: list[float] | None = None,
        error: Exception | None = None,
    ) -> None:
        self.info = info
        self.vectors = vectors or {}
        self.default = default
        self.error = error
        self.calls: list[tuple[str, int]] = []

    def encode_query(self, text: str, timeout_ms: int) -> list[float]:
        self.calls.append((text, timeout_ms))
        if self.error is not None:
            raise self.error
        if text in self.vectors:
            return self.vectors[text]
        if self.default is not None:
            return self.default
        raise AssertionError(f"unexpected query: {text}")


class FakeReranker:
    def __init__(self, preferred: str, *, fail: bool = False) -> None:
        self.preferred = preferred
        self.fail = fail
        self.info = SimpleNamespace(model_id="fake-reranker", revision="fixture")

    def rerank(self, query: str, documents: list[str]) -> list[float]:
        if self.fail:
            raise RuntimeError("reranker down")
        return [1.0 if self.preferred in document else 0.1 for document in documents]


class SearchTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "search.sqlite3"
        self.config = ChunkingConfig(max_chars=160, target_chars=120, overlap_chars=20)
        self.pdf = make_snapshot(
            pages=[
                "# 小狗\n## 在哪里\n小狗喜欢在草地上奔跑。Where is the little dog?",
                "## 吃什么\n小狗吃骨头。A dog likes a bone.",
            ],
            source_id="pdf:sha256:" + "2" * 64,
            title="小狗资料",
            language="zh",
        )
        self.explanation = make_snapshot(
            kind="explanation",
            source_id="explanation:dog-basic",
            title="小狗知识点",
            language="zh",
            collection_ids=["dogs"],
            text="知识点：小狗是一种常见的宠物。和孩子一起观察小狗的耳朵和尾巴。",
        )
        self.embedder = FakeEmbedder()
        self.result = build_index(
            self.db_path, [self.pdf, self.explanation], self.embedder, self.config
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _target_vector(self, source_id: str, needle: str) -> tuple[str, list[float]]:
        connection = open_database(self.db_path)
        try:
            row = connection.execute(
                """
                SELECT c.chunk_uid, c.text, c.heading_path, s.title
                FROM chunks c JOIN sources s ON s.source_id = c.source_id
                WHERE c.generation_id = ? AND c.source_id = ? AND c.text LIKE ?
                ORDER BY c.ordinal LIMIT 1
                """,
                (self.result.generation_id, source_id, f"%{needle}%"),
            ).fetchone()
        finally:
            connection.close()
        self.assertIsNotNone(row)
        import json

        vector = self.embedder.encode(
            [embedding_text(row["title"], tuple(json.loads(row["heading_path"])), row["text"])]
        )[0]
        return str(row["chunk_uid"]), vector

    def test_lexical_only_returns_verified_page_citation(self) -> None:
        outcome = search_index(
            self.db_path,
            "骨头",
            options=SearchOptions(mode="lexical", top_k=3),
        )
        self.assertEqual(outcome["status"], "ok")
        self.assertFalse(outcome["degraded"])
        self.assertTrue(outcome["results"])
        connection = open_database(self.db_path)
        try:
            events = connection.execute("SELECT * FROM retrieval_events").fetchall()
            self.assertEqual(len(events), 1)
            self.assertEqual(events[0]["mode"], "lexical")
            self.assertEqual(events[0]["status"], "ok")
            self.assertEqual(events[0]["result_count"], len(outcome["results"]))
            self.assertNotIn("query", events[0].keys())
        finally:
            connection.close()
        hit = outcome["results"][0]
        self.assertEqual(hit["source_id"], self.pdf.source_id)
        self.assertEqual(hit["page_start"], 2)
        self.assertEqual(hit["page_end"], 2)
        self.assertEqual(hit["quote"], "小狗吃骨头。A dog likes a bone.")
        self.assertTrue(hit["citation"]["verified"])
        self.assertIn("第 2 页", hit["citation"]["label"])
        self.assertEqual(hit["quote"], "小狗吃骨头。A dog likes a bone.")
        self.assertIsNone(hit["vector_similarity"])

    def test_vector_only_can_find_a_cross_language_candidate(self) -> None:
        target_id, vector = self._target_vector(self.pdf.source_id, "奔跑")
        provider = MapQueryEmbedder(self.embedder.info, {"puppy location": vector})
        outcome = search_index(
            self.db_path,
            "puppy location",
            options=SearchOptions(
                mode="vector",
                top_k=1,
                min_vector_similarity=0.999,
            ),
            embedder=provider,
        )
        self.assertEqual(outcome["status"], "ok")
        self.assertEqual(outcome["results"][0]["chunk_id"], target_id)
        self.assertEqual(outcome["results"][0]["vector_rank"], 1)
        self.assertGreaterEqual(outcome["results"][0]["vector_similarity"], 0.999)
        self.assertEqual(provider.calls[0][0], "puppy location")

    def test_hybrid_rrf_contains_both_modes_without_showing_scores_as_probability(self) -> None:
        target_id, vector = self._target_vector(self.pdf.source_id, "奔跑")
        provider = MapQueryEmbedder(self.embedder.info, default=vector)
        outcome = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="hybrid", top_k=5, min_vector_similarity=0.0),
            embedder=provider,
        )
        self.assertEqual(outcome["status"], "ok")
        self.assertTrue(outcome["results"])
        by_id = {hit["chunk_id"]: hit for hit in outcome["results"]}
        self.assertIn(target_id, by_id)
        hit = by_id[target_id]
        self.assertIsNotNone(hit["lexical_rank"])
        self.assertEqual(hit["vector_rank"], 1)
        self.assertAlmostEqual(
            hit["rrf_score"],
            1.0 / (60 + hit["lexical_rank"]) + 1.0 / (60 + hit["vector_rank"]),
            places=6,
        )

    def test_hybrid_falls_back_to_lexical_when_vector_times_out(self) -> None:
        provider = MapQueryEmbedder(
            self.embedder.info,
            error=EmbeddingTimeout("simulated vector timeout"),
        )
        outcome = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="hybrid", total_timeout_ms=800, vector_timeout_ms=300),
            embedder=provider,
        )
        self.assertEqual(outcome["status"], "degraded")
        self.assertTrue(outcome["degraded"])
        self.assertIn("vector_timeout", outcome["degradation_reasons"])
        self.assertTrue(outcome["results"])
        self.assertTrue(all(hit["citation"]["verified"] for hit in outcome["results"]))

    def test_vector_only_is_unavailable_when_vector_times_out(self) -> None:
        provider = MapQueryEmbedder(
            self.embedder.info,
            error=EmbeddingTimeout("simulated vector timeout"),
        )
        outcome = search_index(
            self.db_path,
            "puppy location",
            options=SearchOptions(mode="vector"),
            embedder=provider,
        )
        self.assertEqual(outcome["status"], "unavailable")
        self.assertEqual(outcome["results"], [])
        self.assertIn("vector_timeout", outcome["degradation_reasons"])

    def test_missing_or_mismatched_embedding_degrades_only_vector_path(self) -> None:
        missing = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="hybrid"),
            embedder=None,
        )
        self.assertEqual(missing["status"], "degraded")
        self.assertIn("embedding_unavailable", missing["degradation_reasons"])
        self.assertTrue(missing["results"])

        provider = MapQueryEmbedder(
            EmbeddingInfo("other-model", "rev-x", 8, True, "cpu"),
            default=[1.0] + [0.0] * 7,
        )
        mismatched = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="hybrid"),
            embedder=provider,
        )
        self.assertEqual(mismatched["status"], "degraded")
        self.assertIn("embedding_mismatch", mismatched["degradation_reasons"])
        self.assertEqual(provider.calls, [])

    def test_filters_source_language_and_age(self) -> None:
        only_explanation = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(
                mode="lexical",
                source_ids=(self.explanation.source_id,),
            ),
        )
        self.assertEqual(only_explanation["status"], "ok")
        self.assertTrue(only_explanation["results"])
        self.assertTrue(all(hit["source_id"] == self.explanation.source_id for hit in only_explanation["results"]))
        self.assertIsNone(only_explanation["results"][0]["page_start"])

        outside_age = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", age_months=60),
        )
        self.assertEqual(outside_age["status"], "no_evidence")
        self.assertEqual(outside_age["results"], [])

        wrong_language = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", language="en"),
        )
        self.assertEqual(wrong_language["status"], "no_evidence")

    def test_collection_filter_uses_source_memberships(self) -> None:
        only_dogs = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", collection_ids=("dogs",)),
        )
        self.assertEqual(only_dogs["status"], "ok")
        self.assertTrue(only_dogs["results"])
        self.assertTrue(all(hit["source_id"] == self.explanation.source_id for hit in only_dogs["results"]))
        default_only = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", collection_ids=("default",)),
        )
        self.assertTrue(default_only["results"])
        self.assertTrue(any(hit["source_id"] == self.explanation.source_id for hit in default_only["results"]))
        self.assertTrue(any(hit["source_id"] == self.pdf.source_id for hit in default_only["results"]))
        missing = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", collection_ids=("missing",)),
        )
        self.assertEqual(missing["status"], "no_evidence")

    def test_unmatched_query_is_no_evidence(self) -> None:
        outcome = search_index(
            self.db_path,
            "火星上的天气",
            options=SearchOptions(mode="lexical"),
        )
        self.assertEqual(outcome["status"], "no_evidence")
        self.assertEqual(outcome["results"], [])

    def test_reranker_reorders_and_records_score(self) -> None:
        _, vector = self._target_vector(self.pdf.source_id, "奔跑")
        provider = MapQueryEmbedder(self.embedder.info, default=vector)
        outcome = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="hybrid", top_k=2, min_vector_similarity=0.0, rerank=True),
            embedder=provider,
            reranker=FakeReranker("骨头"),
        )
        self.assertEqual(outcome["status"], "ok")
        self.assertTrue(outcome["rerank_applied"])
        self.assertIn("骨头", outcome["results"][0]["quote"])
        self.assertIsNotNone(outcome["results"][0]["rerank_score"])
        self.assertEqual(outcome["results"][0]["rerank_score"], 1.0)
        self.assertIsNotNone(outcome["timing_ms"]["rerank_ms"])

    def test_reranker_failure_falls_back_to_rrf(self) -> None:
        outcome = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", rerank=True),
            reranker=FakeReranker("骨头", fail=True),
        )
        self.assertEqual(outcome["status"], "degraded")
        self.assertFalse(outcome["rerank_applied"])
        self.assertIn("rerank_unavailable", outcome["degradation_reasons"])
        self.assertTrue(outcome["results"])

        no_reranker = search_index(
            self.db_path,
            "小狗",
            options=SearchOptions(mode="lexical", rerank=True),
        )
        self.assertEqual(no_reranker["status"], "degraded")
        self.assertIn("rerank_unavailable", no_reranker["degradation_reasons"])

    def test_tampered_citation_is_never_returned(self) -> None:
        connection = sqlite3.connect(self.db_path)
        with connection:
            connection.execute(
                "UPDATE chunks SET text = text || 'TAMPER' WHERE generation_id = ? AND text LIKE '%骨头%'",
                (self.result.generation_id,),
            )
        connection.close()
        outcome = search_index(
            self.db_path,
            "骨头",
            options=SearchOptions(mode="lexical"),
        )
        self.assertEqual(outcome["status"], "unavailable")
        self.assertEqual(outcome["results"], [])
        self.assertGreaterEqual(outcome["dropped_unverified"], 1)
        self.assertIn("citation_verification_failed", outcome["degradation_reasons"])

    def test_superseded_generation_is_not_searchable(self) -> None:
        changed = make_snapshot(
            kind="explanation",
            source_id="explanation:dog-basic",
            title="小狗知识点（新）",
            text="这是替换后的内容，只谈小狗睡觉。",
        )
        second = build_index(
            self.db_path, [self.pdf, changed], self.embedder, self.config
        )
        old_only = search_index(
            self.db_path,
            "宠物",
            options=SearchOptions(mode="lexical"),
        )
        self.assertEqual(old_only["status"], "no_evidence")
        self.assertEqual(old_only["generation_id"], second.generation_id)

    def test_query_tokenization_uses_bigrams_for_multi_char_cjk(self) -> None:
        self.assertEqual(query_tokens("小狗呢"), ["小狗", "狗呢"])
        self.assertEqual(query_tokens("狗"), ["狗"])
        self.assertIn("where", query_tokens("Where is the dog?"))


if __name__ == "__main__":
    unittest.main()
