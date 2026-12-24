from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import sqlite_vec

from rag_poc.chunking import ChunkingConfig
from rag_poc.embedder import EmbeddingInfo
from rag_poc.store import StoreError, build_index, describe_database, embedding_text, lexical_text, open_database
from rag_poc.tests._helpers import FakeEmbedder, make_snapshot


def _open_readonly_for_test(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(str(path))
    connection.row_factory = sqlite3.Row
    connection.enable_load_extension(True)
    sqlite_vec.load(connection)
    connection.enable_load_extension(False)
    return connection


class StoreBuildTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "stage1.sqlite3"
        self.config = ChunkingConfig(max_chars=120, target_chars=90, overlap_chars=20)
        self.pdf = make_snapshot(
            pages=[
                "# 小狗\n## 在哪里\n小狗喜欢在草地上奔跑。Where is the little dog?",
                "## 吃什么\n小狗吃骨头。A dog likes a bone.",
            ],
            source_id="pdf:sha256:" + "2" * 64,
            title="小狗资料",
        )
        self.explanation = make_snapshot(
            kind="explanation",
            source_id="explanation:dog-basic",
            title="小狗知识点",
            text="知识点：小狗是一种常见的宠物。和孩子一起观察小狗的耳朵和尾巴。",
        )

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_build_populates_chunks_fts_and_sqlite_vec(self) -> None:
        embedder = FakeEmbedder()
        result = build_index(self.db_path, [self.pdf, self.explanation], embedder, self.config)
        self.assertEqual(result.status, "active")
        self.assertEqual(result.source_count, 2)
        self.assertGreaterEqual(result.chunk_count, 3)
        self.assertEqual(result.chunk_count, result.vector_count)
        self.assertEqual(embedder.calls, 1)

        connection = _open_readonly_for_test(self.db_path)
        try:
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunks WHERE generation_id = ?", (result.generation_id,)).fetchone()[0],
                result.chunk_count,
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunk_vectors").fetchone()[0],
                result.chunk_count,
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunks_fts").fetchone()[0],
                result.chunk_count,
            )
            fts_row = connection.execute(
                "SELECT rowid FROM chunks_fts WHERE chunks_fts MATCH ? LIMIT 1", ("小狗",)
            ).fetchone()
            self.assertIsNotNone(fts_row)

            chunk = connection.execute(
                "SELECT id, source_id, heading_path, text FROM chunks WHERE source_id = ? ORDER BY ordinal LIMIT 1",
                (self.pdf.source_id,),
            ).fetchone()
            self.assertIsNotNone(chunk)
            heading = tuple(json.loads(chunk["heading_path"]))
            query_text = embedding_text(self.pdf.title, heading, chunk["text"])
            query_vector = embedder.encode([query_text])
            sqlite_vec.serialize_float32([0.0] * 8)
            row = connection.execute(
                "SELECT rowid, distance FROM chunk_vectors WHERE embedding MATCH ? AND k = 1",
                (sqlite_vec.serialize_float32(query_vector[0]),),
            ).fetchone()
            self.assertEqual(row["rowid"], chunk["id"])
            self.assertAlmostEqual(float(row["distance"]), 0.0, places=5)
        finally:
            connection.close()

    def test_new_generation_becomes_active_without_mixing_search_rows(self) -> None:
        embedder = FakeEmbedder()
        first = build_index(self.db_path, [self.pdf, self.explanation], embedder, self.config)
        changed = make_snapshot(
            kind="explanation",
            source_id="explanation:dog-basic",
            title="小狗知识点（修订）",
            text="知识点修订：小狗需要每天喝水。",
        )
        second = build_index(self.db_path, [self.pdf, changed], embedder, self.config)
        self.assertNotEqual(first.generation_id, second.generation_id)
        status = describe_database(self.db_path)
        self.assertEqual(status["active_generation"]["generation_id"], second.generation_id)
        self.assertEqual(status["generation_count"], 2)
        self.assertEqual(status["active_chunk_count"], second.chunk_count)
        self.assertEqual(status["vector_rows_all_generations"], first.chunk_count + second.chunk_count)
        self.assertEqual(sum(source["chunk_count"] for source in status["sources"]), second.chunk_count)
        self.assertTrue(all("修订" not in source["title"] or source["chunk_count"] > 0 for source in status["sources"]))

        connection = _open_readonly_for_test(self.db_path)
        try:
            statuses = dict(connection.execute("SELECT generation_id, status FROM index_generations").fetchall())
            self.assertEqual(statuses[first.generation_id], "superseded")
            self.assertEqual(statuses[second.generation_id], "active")
            self.assertEqual(
                connection.execute(
                    "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH ?", ("需要",)
                ).fetchone()[0] >= 1,
                True,
            )
        finally:
            connection.close()

    def test_embedding_configuration_cannot_change_in_same_database(self) -> None:
        build_index(self.db_path, [self.explanation], FakeEmbedder(), self.config)
        other = FakeEmbedder(
            EmbeddingInfo(
                model_id="another-embedder",
                revision="fixture-rev2",
                dimension=8,
                normalized=True,
                device="cpu",
            )
        )
        before = describe_database(self.db_path)["active_generation"]["generation_id"]
        with self.assertRaisesRegex(StoreError, "embedding"):
            build_index(self.db_path, [self.explanation], other, self.config)
        self.assertEqual(other.calls, 0)
        self.assertEqual(describe_database(self.db_path)["active_generation"]["generation_id"], before)

    def test_rejects_sources_without_indexable_text(self) -> None:
        empty = make_snapshot(pages=["# Only heading"])
        embedder = FakeEmbedder()
        with self.assertRaisesRegex(StoreError, "没有可索引"):
            build_index(self.db_path, [empty], embedder, self.config)
        self.assertEqual(embedder.calls, 0)

    def test_v1_database_migrates_to_collections_and_retrieval_events(self) -> None:
        build_index(self.db_path, [self.pdf, self.explanation], FakeEmbedder(), self.config)
        raw = sqlite3.connect(self.db_path)
        raw.executescript(
            """
            DROP TABLE source_collections;
            DROP TABLE collections;
            DROP TABLE retrieval_events;
            UPDATE meta SET value = '1' WHERE key = 'schema_version';
            PRAGMA user_version = 1;
            """
        )
        raw.close()
        connection = open_database(self.db_path)
        try:
            self.assertEqual(connection.execute("PRAGMA user_version").fetchone()[0], 3)
            self.assertEqual(
                connection.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0],
                "3",
            )
            self.assertEqual(
                connection.execute("SELECT collection_id FROM collections").fetchall()[0][0],
                "default",
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM source_collections").fetchone()[0], 2
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM retrieval_events").fetchone()[0], 0
            )
            self.assertEqual(
                connection.execute("PRAGMA foreign_key_check").fetchall(), []
            )
            connection.execute(
                "INSERT INTO sources(source_id, kind, title, language, rights_confirmed, text_hash, char_count, page_count, created_at) "
                "VALUES ('obsidian:test', 'obsidian', 't', 'zh', 1, 'h', 1, 0, '2026-01-01T00:00:00Z')"
            )
        finally:
            connection.close()

    def test_cjk_and_latin_lexical_tokens(self) -> None:
        tokens = lexical_text("小狗 likes Milk 2026.")
        self.assertIn("小狗", tokens)
        self.assertIn("小", tokens)
        self.assertIn("likes", tokens)
        self.assertIn("milk", tokens)
        self.assertIn("2026", tokens)


if __name__ == "__main__":
    unittest.main()
