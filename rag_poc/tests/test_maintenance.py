from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from rag_poc.chunking import ChunkingConfig
from rag_poc.maintenance import cleanup_old_generations, delete_source, wipe_poc_data
from rag_poc.search import SearchOptions, search_index
from rag_poc.store import StoreError, build_index, open_database
from rag_poc.tests._helpers import FakeEmbedder, make_snapshot, make_snapshot_dict


class MaintenanceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db_path = self.root / "maintenance.sqlite3"
        self.config = ChunkingConfig(max_chars=160, target_chars=120, overlap_chars=20)
        self.pdf = make_snapshot(
            pages=["# 小狗\n小狗喜欢在草地上奔跑。", "## 吃什么\n小狗吃骨头。"],
            source_id="pdf:sha256:" + "3" * 64,
            title="小狗资料",
        )
        self.explanation = make_snapshot(
            kind="explanation",
            source_id="explanation:dog-basic",
            title="小狗知识点",
            text="知识点：小狗是一种常见的宠物。宠物需要干净的水。",
        )
        self.embedder = FakeEmbedder()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_delete_source_removes_every_copy_and_rebuilds_fts(self) -> None:
        first = build_index(
            self.db_path, [self.pdf, self.explanation], self.embedder, self.config
        )
        changed = make_snapshot(
            kind="explanation",
            source_id=self.explanation.source_id,
            title="小狗知识点（修订）",
            text="修订后的知识点不再谈宠物。",
        )
        second = build_index(self.db_path, [self.pdf, changed], self.embedder, self.config)
        self.assertNotEqual(first.generation_id, second.generation_id)
        result = delete_source(self.db_path, self.explanation.source_id)
        self.assertGreater(result["deleted_chunks"], 0)
        self.assertGreaterEqual(result["deleted_revisions"], 1)
        self.assertIsNone(result["snapshot_file_removed"])

        connection = open_database(self.db_path)
        try:
            self.assertEqual(
                connection.execute(
                    "SELECT count(*) FROM sources WHERE source_id = ?", (self.explanation.source_id,)
                ).fetchone()[0],
                0,
            )
            self.assertEqual(
                connection.execute(
                    "SELECT count(*) FROM source_revisions WHERE source_id = ?",
                    (self.explanation.source_id,),
                ).fetchone()[0],
                0,
            )
            self.assertEqual(
                connection.execute(
                    "SELECT count(*) FROM chunks WHERE source_id = ?",
                    (self.explanation.source_id,),
                ).fetchone()[0],
                0,
            )
            self.assertEqual(
                connection.execute(
                    "SELECT count(*) FROM chunks_fts WHERE chunks_fts MATCH '宠物'"
                ).fetchone()[0],
                0,
            )
            remaining = int(
                connection.execute(
                    "SELECT count(*) FROM chunks WHERE generation_id = ?", (second.generation_id,)
                ).fetchone()[0]
            )
            self.assertEqual(result["remaining_active_chunks"], remaining)
            total_remaining_chunks = int(
                connection.execute("SELECT count(*) FROM chunks").fetchone()[0]
            )
            self.assertGreater(total_remaining_chunks, remaining)
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunk_vectors").fetchone()[0],
                total_remaining_chunks,
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunks_fts").fetchone()[0],
                total_remaining_chunks,
            )
            active_counts = connection.execute(
                "SELECT source_count, chunk_count FROM index_generations WHERE generation_id = ?",
                (second.generation_id,),
            ).fetchone()
            self.assertEqual(tuple(active_counts), (1, remaining))
        finally:
            connection.close()

        after_delete = search_index(
            self.db_path,
            "骨头",
            options=SearchOptions(mode="lexical"),
        )
        self.assertEqual(after_delete["status"], "ok")
        self.assertTrue(all(hit["source_id"] == self.pdf.source_id for hit in after_delete["results"]))
        removed = search_index(
            self.db_path,
            "宠物",
            options=SearchOptions(mode="lexical"),
        )
        self.assertEqual(removed["status"], "no_evidence")

    def test_delete_source_can_remove_a_matching_snapshot_file_only(self) -> None:
        build_index(self.db_path, [self.explanation], self.embedder, self.config)
        snapshot_path = self.root / "dog-basic.json"
        snapshot_path.write_text(
            json.dumps(make_snapshot_dict(
                kind="explanation",
                source_id=self.explanation.source_id,
                title=self.explanation.title,
                text=self.explanation.text,
            ), ensure_ascii=False),
            encoding="utf-8",
        )
        wrong_path = self.root / "wrong.json"
        wrong_path.write_text(
            json.dumps(make_snapshot_dict(kind="explanation", source_id="explanation:wrong"), ensure_ascii=False),
            encoding="utf-8",
        )
        with self.assertRaisesRegex(StoreError, "不一致"):
            delete_source(self.db_path, self.explanation.source_id, snapshot_file=wrong_path)
        self.assertTrue(wrong_path.exists())
        self.assertIsNotNone(
            search_index(self.db_path, "宠物", options=SearchOptions(mode="lexical"))["results"]
        )

        result = delete_source(self.db_path, self.explanation.source_id, snapshot_file=snapshot_path)
        self.assertTrue(result["snapshot_file_removed"])
        self.assertFalse(snapshot_path.exists())
        self.assertTrue(wrong_path.exists())

    def test_cleanup_removes_superseded_generation_and_orphan_revisions(self) -> None:
        first = build_index(
            self.db_path, [self.pdf, self.explanation], self.embedder, self.config
        )
        changed = make_snapshot(
            kind="explanation",
            source_id=self.explanation.source_id,
            title="小狗知识点（新）",
            text="新版知识点只谈喝水。",
        )
        second = build_index(self.db_path, [self.pdf, changed], self.embedder, self.config)
        result = cleanup_old_generations(self.db_path)
        self.assertEqual(result["removed_generations"], 1)
        self.assertGreater(result["deleted_chunks"], 0)
        self.assertEqual(result["remaining_active_chunks"], second.chunk_count)
        self.assertGreaterEqual(result["deleted_orphan_revisions"], 1)

        connection = open_database(self.db_path)
        try:
            generations = connection.execute(
                "SELECT generation_id FROM index_generations"
            ).fetchall()
            self.assertEqual([row["generation_id"] for row in generations], [second.generation_id])
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunks WHERE generation_id = ?", (first.generation_id,)).fetchone()[0],
                0,
            )
            active_chunks = connection.execute(
                "SELECT count(*) FROM chunks WHERE generation_id = ?", (second.generation_id,)
            ).fetchone()[0]
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunk_vectors").fetchone()[0],
                active_chunks,
            )
            self.assertEqual(
                connection.execute("SELECT count(*) FROM chunks_fts").fetchone()[0],
                active_chunks,
            )
        finally:
            connection.close()

        old = search_index(self.db_path, "宠物", options=SearchOptions(mode="lexical"))
        self.assertEqual(old["status"], "no_evidence")
        new = search_index(self.db_path, "喝水", options=SearchOptions(mode="lexical"))
        self.assertEqual(new["status"], "ok")

    def test_wipe_removes_database_and_only_recognized_snapshot_json(self) -> None:
        build_index(self.db_path, [self.pdf, self.explanation], self.embedder, self.config)
        snapshots = self.root / "snapshots"
        snapshots.mkdir()
        valid = snapshots / "valid.json"
        valid.write_text(
            json.dumps(make_snapshot_dict(
                kind="explanation",
                source_id=self.explanation.source_id,
                title=self.explanation.title,
                text=self.explanation.text,
            ), ensure_ascii=False),
            encoding="utf-8",
        )
        other_json = snapshots / "other.json"
        other_json.write_text('{"not":"a snapshot"}', encoding="utf-8")
        note = snapshots / "note.txt"
        note.write_text("keep", encoding="utf-8")

        result = wipe_poc_data(self.db_path, snapshots_dir=snapshots)
        self.assertFalse(self.db_path.exists())
        self.assertFalse(Path(str(self.db_path) + "-wal").exists())
        self.assertFalse(Path(str(self.db_path) + "-shm").exists())
        self.assertFalse(valid.exists())
        self.assertTrue(other_json.exists())
        self.assertTrue(note.exists())
        self.assertEqual(result["removed_snapshot_count"], 1)
        self.assertFalse(result["snapshots_dir_removed"])

    def test_wipe_refuses_to_unlink_a_non_poc_database(self) -> None:
        not_a_database = self.root / "important.sqlite3"
        not_a_database.write_text("this is not a database", encoding="utf-8")
        with self.assertRaises((StoreError, sqlite3.DatabaseError)):
            wipe_poc_data(not_a_database)
        self.assertTrue(not_a_database.exists())


if __name__ == "__main__":
    unittest.main()
