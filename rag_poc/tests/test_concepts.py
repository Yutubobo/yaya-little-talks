from __future__ import annotations

import copy
import sqlite3
import tempfile
import unittest
from pathlib import Path

from rag_poc.chunking import ChunkingConfig
from rag_poc.search import SearchOptions, search_index
from rag_poc.service import ServiceRequestError, validate_service_search
from rag_poc.snapshot import SnapshotError, validate_snapshot
from rag_poc.store import build_index, load_active_snapshots, open_database
from rag_poc.tests._helpers import FakeEmbedder, make_snapshot, make_snapshot_dict


class ConceptSnapshotTest(unittest.TestCase):
    def test_concept_ids_are_validated_trimmed_and_deduplicated(self) -> None:
        raw = make_snapshot_dict(kind="explanation", source_id="explanation:fraction")
        raw["concept_ids"] = [" math.fraction.intro ", "math.fraction.intro", "math.fraction.compare"]
        snapshot = validate_snapshot(raw)
        self.assertEqual(snapshot.concept_ids, ("math.fraction.intro", "math.fraction.compare"))
        self.assertEqual(validate_snapshot(make_snapshot_dict()).concept_ids, ())

        for bad in ["math.fraction.intro", [""], ["   "], [1], ["x" * 121], ["bad\x00id"], list(range(21))]:
            broken = copy.deepcopy(raw)
            broken["concept_ids"] = bad
            with self.assertRaisesRegex(SnapshotError, "concept_ids"):
                validate_snapshot(broken)


class ConceptFilterTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.db_path = root / "concepts.sqlite3"
        self.config = ChunkingConfig(max_chars=200, target_chars=160, overlap_chars=20)
        self.fraction = make_snapshot(
            kind="explanation",
            source_id="explanation:fraction",
            title="分数",
            language="zh",
            concept_ids=["math.fraction.intro", "math.fraction.compare"],
            text="fraction fraction equal parts 分数就是把整体平均分成若干份。",
        )
        self.decimal = make_snapshot(
            kind="explanation",
            source_id="explanation:decimal",
            title="小数",
            language="zh",
            concept_ids=["math.decimal.intro"],
            text="decimal decimal tenths 小数用小数点表示十分之几。",
        )
        self.unmapped = make_snapshot(
            kind="explanation",
            source_id="explanation:unmapped",
            title="未标注资料",
            language="zh",
            text="fraction decimal 这是没有知识点标注的混合资料。",
        )
        self.embedder = FakeEmbedder()
        self.result = build_index(
            self.db_path, [self.fraction, self.decimal, self.unmapped], self.embedder, self.config
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_positive_negative_and_multi_concept_filters_are_explicit(self) -> None:
        positive = search_index(
            self.db_path, "fraction",
            options=SearchOptions(mode="lexical", top_k=5, concept_ids=("math.fraction.intro",)),
        )
        self.assertEqual(positive["status"], "ok")
        self.assertEqual([item["source_id"] for item in positive["results"]], ["explanation:fraction"])
        self.assertEqual(positive["results"][0]["concept_ids"], ["math.fraction.intro", "math.fraction.compare"])

        negative = search_index(
            self.db_path, "fraction",
            options=SearchOptions(mode="lexical", top_k=5, concept_ids=("math.decimal.intro",)),
        )
        self.assertEqual(negative["status"], "no_evidence")
        self.assertEqual(negative["results"], [])

        unknown = search_index(
            self.db_path, "fraction",
            options=SearchOptions(mode="lexical", top_k=5, concept_ids=("math.not.exists",)),
        )
        self.assertEqual(unknown["status"], "no_evidence")
        self.assertEqual(unknown["results"], [])

        multiple = search_index(
            self.db_path, "fraction decimal",
            options=SearchOptions(
                mode="lexical", top_k=5, min_lexical_matches=1,
                concept_ids=("math.fraction.intro", "math.decimal.intro"),
            ),
        )
        self.assertEqual(multiple["status"], "ok")
        self.assertEqual(
            {item["source_id"] for item in multiple["results"]},
            {"explanation:fraction", "explanation:decimal"},
        )
        self.assertNotIn(self.unmapped.source_id, {item["source_id"] for item in multiple["results"]})

        unfiltered = search_index(
            self.db_path, "fraction", options=SearchOptions(mode="lexical", top_k=5)
        )
        self.assertEqual(
            {item["source_id"] for item in unfiltered["results"]},
            {"explanation:fraction", "explanation:unmapped"},
        )

    def test_concept_ids_persist_and_round_trip_through_active_snapshots(self) -> None:
        connection = open_database(self.db_path)
        try:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 4)
            columns = {row[1] for row in connection.execute("PRAGMA table_info(sources)").fetchall()}
            self.assertIn("concept_ids", columns)
            loaded = {item.source_id: item for item in load_active_snapshots(connection)}
            self.assertEqual(loaded[self.fraction.source_id].concept_ids, ("math.fraction.intro", "math.fraction.compare"))
            self.assertEqual(loaded[self.decimal.source_id].concept_ids, ("math.decimal.intro",))
            self.assertEqual(loaded[self.unmapped.source_id].concept_ids, ())
        finally:
            connection.close()

    def test_options_reject_invalid_concept_filter_shapes(self) -> None:
        with self.assertRaises(ValueError):
            SearchOptions(concept_ids=("valid", "bad\x00id"))
        with self.assertRaises(ValueError):
            SearchOptions(concept_ids=tuple(f"c{index}" for index in range(21)))
        self.assertEqual(
            SearchOptions(concept_ids=("math.fraction.intro",)).to_public_dict()["concept_ids"],
            ["math.fraction.intro"],
        )

    def test_v3_database_adds_concept_ids_without_losing_sources_or_chunks(self) -> None:
        raw = sqlite3.connect(self.db_path)
        try:
            before_chunks = raw.execute("SELECT count(*) FROM chunks").fetchone()[0]
            raw.execute("ALTER TABLE sources DROP COLUMN concept_ids")
            raw.execute("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
            raw.execute("PRAGMA user_version = 3")
            raw.commit()
        finally:
            raw.close()
        connection = open_database(self.db_path)
        try:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 4)
            self.assertEqual(
                connection.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()[0],
                "4",
            )
            columns = {row[1] for row in connection.execute("PRAGMA table_info(sources)").fetchall()}
            self.assertIn("concept_ids", columns)
            self.assertEqual(connection.execute("SELECT count(*) FROM chunks").fetchone()[0], before_chunks)
            loaded = load_active_snapshots(connection)
            self.assertEqual(len(loaded), 3)
            self.assertTrue(all(item.concept_ids == () for item in loaded))
        finally:
            connection.close()


class ConceptServiceValidationTest(unittest.TestCase):
    def test_service_accepts_bounded_concept_ids_and_rejects_bad_shapes(self) -> None:
        checked = validate_service_search({"query": "fraction", "concept_ids": ["math.fraction.intro"]})
        self.assertEqual(checked["concept_ids"], ["math.fraction.intro"])
        for bad in ["math.fraction.intro", [""], ["bad\x00id"], [1], list(range(21))]:
            with self.assertRaises(ServiceRequestError):
                validate_service_search({"query": "fraction", "concept_ids": bad})


if __name__ == "__main__":
    unittest.main()
