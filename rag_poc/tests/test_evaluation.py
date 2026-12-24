from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from rag_poc.chunking import ChunkingConfig
from rag_poc.evaluation import (
    EvaluationError,
    evaluate_index,
    load_evaluation_file,
    parse_evaluation,
)
from rag_poc.store import build_index, embedding_text, open_database
from rag_poc.tests._helpers import FakeEmbedder, make_snapshot


class MappingQueryEmbedder:
    def __init__(self, info, mapping, default):
        self.info = info
        self.mapping = mapping
        self.default = default

    def encode_query(self, text, timeout_ms):
        return self.mapping.get(text, self.default)


class PassthroughReranker:
    info = object()

    def rerank(self, query, documents):
        return [1.0 - index * 0.01 for index, _document in enumerate(documents)]


class EvaluationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db_path = self.root / "eval.sqlite3"
        self.snapshot = make_snapshot(
            pages=[
                "# 小狗\n小狗喜欢在草地上奔跑。",
                "## 吃什么\n小狗吃骨头。",
            ],
            source_id="pdf:sha256:" + "4" * 64,
            title="小狗资料",
        )
        self.embedder = FakeEmbedder()
        self.result = build_index(
            self.db_path,
            [self.snapshot],
            self.embedder,
            ChunkingConfig(max_chars=160, target_chars=120, overlap_chars=20),
        )
        connection = open_database(self.db_path)
        try:
            rows = connection.execute(
                """
                SELECT c.text, c.heading_path, s.title
                FROM chunks c JOIN sources s ON s.source_id = c.source_id
                WHERE c.generation_id = ? ORDER BY c.ordinal
                """,
                (self.result.generation_id,),
            ).fetchall()
        finally:
            connection.close()
        vectors = [
            self.embedder.encode(
                [embedding_text(row["title"], tuple(json.loads(row["heading_path"])), row["text"])]
            )[0]
            for row in rows
        ]
        self.default_vector = [1.0] + [0.0] * (self.embedder.info.dimension - 1)
        self.provider = MappingQueryEmbedder(
            self.embedder.info,
            {
                "puppy location": vectors[0],
                "bone food": vectors[1],
            },
            self.default_vector,
        )
        self.evaluation = parse_evaluation(
            {
                "schema_version": 1,
                "name": "unit-eval",
                "queries": [
                    {
                        "id": "q1",
                        "split": "test",
                        "type": "cross_lingual",
                        "query": "puppy location",
                        "relevant": [{
                            "source_id": self.snapshot.source_id,
                            "quote": "小狗喜欢在草地上奔跑。",
                            "page": 1,
                        }],
                    },
                    {
                        "id": "q2",
                        "split": "test",
                        "type": "paraphrase",
                        "query": "bone food",
                        "relevant": [{
                            "source_id": self.snapshot.source_id,
                            "quote": "小狗吃骨头。",
                            "page": 2,
                        }],
                    },
                    {
                        "id": "q3",
                        "split": "test",
                        "type": "unanswerable",
                        "query": "what is the weather on Mars",
                        "relevant": [],
                    },
                ],
            }
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_gate_passes_when_hybrid_beats_lexical_on_semantic_queries(self) -> None:
        report = evaluate_index(
            self.db_path,
            self.evaluation,
            embedder=self.provider,
            min_vector_similarity=0.999,
        )
        hybrid = report["metrics"]["hybrid"]["test"]
        self.assertEqual(hybrid["recall_at_5"], 1.0)
        self.assertEqual(hybrid["hit_at_5"], 1.0)
        self.assertEqual(hybrid["ndcg_at_5"], 1.0)
        self.assertEqual(hybrid["no_answer_false_positive_rate"], 0.0)
        self.assertEqual(hybrid["citation_valid_rate"], 1.0)
        self.assertEqual(report["gate"]["semantic_hits"]["hybrid_test"], 2)
        self.assertEqual(report["gate"]["semantic_hits"]["lexical_test"], 0)
        self.assertTrue(report["gate"]["passed"], report["gate"])
        self.assertEqual(report["metrics"]["vector"]["test"]["citation_valid_rate"], 1.0)
        self.assertEqual(len(report["details"]["hybrid"]), 3)

    def test_lexical_only_does_not_depend_on_embedding_worker(self) -> None:
        report = evaluate_index(
            self.db_path,
            self.evaluation,
            embedder=None,
            min_vector_similarity=0.999,
        )
        self.assertEqual(report["metrics"]["hybrid"]["test"]["recall_at_5"], 0.0)
        self.assertFalse(report["gate"]["passed"])
        self.assertEqual(
            report["metrics"]["vector"]["test"]["status_counts"].get("unavailable"), 3
        )

    def test_rerank_comparison_is_included_only_when_requested(self) -> None:
        report = evaluate_index(
            self.db_path,
            self.evaluation,
            embedder=self.provider,
            min_vector_similarity=0.999,
            reranker=PassthroughReranker(),
            include_rerank=True,
        )
        self.assertIn("hybrid_rerank", report["metrics"])
        self.assertEqual(report["metrics"]["hybrid_rerank"]["test"]["recall_at_5"], 1.0)
        self.assertTrue(all(
            record["status"] in ("ok", "no_evidence") and not record["degradation_reasons"]
            for record in report["details"]["hybrid_rerank"]
        ))
        self.assertNotIn("hybrid_rerank", evaluate_index(
            self.db_path,
            self.evaluation,
            embedder=self.provider,
            min_vector_similarity=0.999,
        )["metrics"])

    def test_unknown_quote_is_rejected_before_metrics(self) -> None:
        broken = parse_evaluation(
            {
                "schema_version": 1,
                "name": "broken",
                "queries": [{
                    "id": "q1",
                    "split": "test",
                    "type": "direct",
                    "query": "骨头",
                    "relevant": [{
                        "source_id": self.snapshot.source_id,
                        "quote": "这句话不在资料里。",
                        "page": 2,
                    }],
                }],
            }
        )
        with self.assertRaisesRegex(EvaluationError, "quote"):
            evaluate_index(self.db_path, broken, embedder=self.provider)

    def test_evaluation_parser_rejects_duplicates_and_unlabelled_answers(self) -> None:
        base = {
            "schema_version": 1,
            "name": "bad",
            "queries": [{
                "id": "q1",
                "split": "test",
                "type": "direct",
                "query": "骨头",
                "relevant": [{
                    "source_id": self.snapshot.source_id,
                    "quote": "小狗吃骨头。",
                    "page": 2,
                }],
            }],
        }
        duplicate = dict(base)
        duplicate["queries"] = [base["queries"][0], base["queries"][0]]
        with self.assertRaisesRegex(EvaluationError, "重复"):
            parse_evaluation(duplicate)
        unlabelled = dict(base)
        unlabelled["queries"] = [{
            "id": "q1",
            "split": "test",
            "type": "unanswerable",
            "query": "骨头",
            "relevant": [],
        }]
        parse_evaluation(unlabelled)
        unlabelled["queries"][0]["type"] = "direct"
        with self.assertRaisesRegex(EvaluationError, "至少需要一个"):
            parse_evaluation(unlabelled)

    def test_demo_fixture_has_40_queries_and_valid_labels(self) -> None:
        root = Path(__file__).resolve().parents[1] / "fixtures" / "demo_v1"
        evaluation, digest = load_evaluation_file(root / "eval.json")
        self.assertEqual(len(evaluation["queries"]), 40)
        self.assertEqual(sum(q.split == "dev" for q in evaluation["queries"]), 20)
        self.assertEqual(sum(q.split == "test" for q in evaluation["queries"]), 20)
        self.assertEqual(sum(q.query_type == "unanswerable" for q in evaluation["queries"]), 10)
        self.assertTrue(digest.startswith("sha256:"))


if __name__ == "__main__":
    unittest.main()
