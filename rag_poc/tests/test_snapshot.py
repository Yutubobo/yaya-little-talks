from __future__ import annotations

import copy
import json
import tempfile
import unittest
from pathlib import Path

from rag_poc.snapshot import SnapshotError, load_snapshot_file, validate_snapshot
from rag_poc.tests._helpers import make_snapshot_dict


class SnapshotValidationTest(unittest.TestCase):
    def test_valid_pdf_snapshot_round_trips(self) -> None:
        raw = make_snapshot_dict(pages=["# 标题\n第一句。Second sentence.", "另一页。"])
        snapshot = validate_snapshot(raw)
        self.assertEqual(snapshot.kind, "pdf")
        self.assertEqual(snapshot.page_count, 2)
        self.assertEqual(len(snapshot.page_by_line or ()), len(snapshot.text.split("\n")))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "snapshot.json"
            path.write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            loaded = load_snapshot_file(path)
        self.assertEqual(loaded, snapshot)

    def test_requires_explicit_rights_confirmation(self) -> None:
        raw = make_snapshot_dict()
        raw["rights_confirmed"] = False
        with self.assertRaisesRegex(SnapshotError, "使用权"):
            validate_snapshot(raw)

    def test_rejects_hash_mismatch(self) -> None:
        raw = make_snapshot_dict()
        raw["text"] += "被改过"
        with self.assertRaisesRegex(SnapshotError, "text_hash"):
            validate_snapshot(raw)

    def test_rejects_bad_page_mapping(self) -> None:
        raw = make_snapshot_dict(pages=["one line"])
        raw["page_by_line"] = [1, 1]
        with self.assertRaisesRegex(SnapshotError, "行数"):
            validate_snapshot(raw)

    def test_rejects_path_in_file_name(self) -> None:
        raw = make_snapshot_dict()
        raw["original_file_name"] = "C:\\private\\book.pdf"
        with self.assertRaisesRegex(SnapshotError, "文件名"):
            validate_snapshot(raw)

    def test_rejects_kind_prefix_mismatch(self) -> None:
        raw = make_snapshot_dict()
        raw["source_id"] = "explanation:not-a-pdf"
        with self.assertRaisesRegex(SnapshotError, "前缀"):
            validate_snapshot(raw)

    def test_explanation_has_no_pages(self) -> None:
        raw = make_snapshot_dict(kind="explanation")
        snapshot = validate_snapshot(raw)
        self.assertIsNone(snapshot.page_by_line)
        self.assertEqual(snapshot.page_count, 0)
        broken = copy.deepcopy(raw)
        broken["page_count"] = 1
        with self.assertRaisesRegex(SnapshotError, "page_count"):
            validate_snapshot(broken)


if __name__ == "__main__":
    unittest.main()
