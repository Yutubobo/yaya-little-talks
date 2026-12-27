from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from rag_poc.obsidian import (
    ObsidianError,
    build_obsidian_config,
    obsidian_status,
    sync_obsidian,
)
from rag_poc.search import SearchOptions, search_index
from rag_poc.store import open_database
from rag_poc.tests._helpers import FakeEmbedder


def write_note(path: Path, *, note_id: str, title: str, body: str, extra: str = "", status: str = "approved", license_value: str | None = "parent_confirmed") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    lines = [
        "---",
        f"id: {note_id}",
        f"title: {title}",
        f"status: {status}",
        "language: en",
        "age_min_months: 23",
        "age_max_months: 48",
        "tags: [vocabulary, food]",
        "collection_ids: [fruit]",
    ]
    if license_value is not None:
        lines.append(f"source_license: {license_value}")
    if extra:
        lines.append(extra)
    lines.extend(["---", body, ""])
    path.write_text("\n".join(lines), encoding="utf-8")


class ObsidianSyncTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.vault = self.root / "Yaya-Knowledge"
        self.vault.mkdir()
        self.db_path = self.root / "obsidian.sqlite3"
        self.embedder = FakeEmbedder()
        write_note(
            self.vault / "01-Curriculum" / "apple.md",
            note_id="concept-apple",
            title="Apple",
            body="# Apple\n\nAn apple is a fruit. It can be red or green. [[Food Words|food]] and [[Colors#Red]].",
            extra="type: concept\nsource_id: curriculum-english-v1\nconcept_ids: [vocabulary.fruit.apple]",
        )
        write_note(
            self.vault / "01-Curriculum" / "banana.md",
            note_id="concept-banana",
            title="Banana",
            body="A banana is yellow. It grows on a plant.",
        )
        write_note(
            self.vault / "02-Concepts" / "nested" / "dog.md",
            note_id="concept-dog",
            title="Dog",
            body="A dog is a common pet. Dogs like to walk with their families.",
        )
        write_note(
            self.vault / "01-Curriculum" / "draft.md",
            note_id="concept-draft",
            title="Draft",
            body="This draft must not be indexed.",
            status="draft",
        )
        write_note(
            self.vault / "01-Curriculum" / "no-license.md",
            note_id="concept-no-license",
            title="No License",
            body="This note has no license.",
            license_value=None,
        )
        write_note(
            self.vault / ".obsidian" / "secret.md",
            note_id="concept-hidden",
            title="Hidden",
            body="Hidden app file must not be indexed.",
        )
        write_note(
            self.vault / "99-Archive" / "old.md",
            note_id="concept-old",
            title="Old",
            body="Archived content must not be indexed.",
        )
        write_note(
            self.vault / "00-Inbox" / "inbox.md",
            note_id="concept-inbox",
            title="Inbox",
            body="Inbox is outside the whitelist.",
        )
        self.config = build_obsidian_config(self.vault, ["01-Curriculum", "02-Concepts"])

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_initial_sync_only_indexes_whitelisted_approved_notes(self) -> None:
        result = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(result["active_notes"], 3)
        self.assertEqual(result["added"], 3)
        self.assertEqual(result["updated"], 0)
        self.assertEqual(result["embedded_chunk_count"], result["chunk_count"])
        self.assertEqual(result["reused_vector_count"], 0)
        self.assertEqual(self.embedder.calls, 1)
        skipped = {item["path"]: item["reason"] for item in result["skipped_notes"]}
        self.assertEqual(skipped["01-Curriculum/draft.md"], "not_approved")
        self.assertEqual(skipped["01-Curriculum/no-license.md"], "missing_source_license")
        self.assertNotIn("concept-hidden", json.dumps(result))
        connection = open_database(self.db_path)
        try:
            kinds = [row[0] for row in connection.execute("SELECT DISTINCT kind FROM sources").fetchall()]
            self.assertEqual(kinds, ["obsidian"])
            paths = [row["relative_path"] for row in connection.execute("SELECT relative_path FROM obsidian_notes ORDER BY relative_path")]
            self.assertEqual(paths, [
                "01-Curriculum/apple.md",
                "01-Curriculum/banana.md",
                "02-Concepts/nested/dog.md",
            ])
            apple = connection.execute(
                "SELECT * FROM obsidian_notes WHERE relative_path = '01-Curriculum/apple.md'"
            ).fetchone()
            self.assertEqual(json.loads(apple["tags_json"]), ["vocabulary", "food"])
            self.assertEqual(json.loads(apple["links_json"]), ["Food Words", "Colors"])
            self.assertEqual(result["generation_id"], connection.execute("SELECT value FROM meta WHERE key='active_generation_id'").fetchone()[0])
        finally:
            connection.close()
        search = search_index(
            self.db_path,
            "apple",
            options=SearchOptions(mode="lexical", collection_ids=("fruit",)),
        )
        self.assertEqual(search["status"], "ok")
        self.assertEqual(search["results"][0]["title"], "Apple")
        self.assertEqual(search["results"][0]["source_type"], "obsidian")
        self.assertNotIn("source_license", search["results"][0]["quote"])
        self.assertEqual(search["results"][0]["concept_ids"], ["vocabulary.fruit.apple"])
        filtered = search_index(
            self.db_path,
            "apple",
            options=SearchOptions(mode="lexical", concept_ids=("vocabulary.fruit.apple",)),
        )
        self.assertEqual(filtered["status"], "ok")
        self.assertEqual(filtered["results"][0]["title"], "Apple")
        missed = search_index(
            self.db_path,
            "apple",
            options=SearchOptions(mode="lexical", concept_ids=("vocabulary.fruit.banana",)),
        )
        self.assertEqual(missed["status"], "no_evidence")
        self.assertEqual(missed["results"], [])
        status = obsidian_status(self.db_path, vault_path=self.vault, include_absolute_path=False)
        self.assertEqual(status["vaults"][0]["last_status"], "ready")
        self.assertEqual(status["vaults"][0]["note_count"], 3)
        self.assertNotIn("vault_path", status["vaults"][0])

    def test_repeat_sync_reuses_vectors_and_changed_or_deleted_note_is_isolated(self) -> None:
        first = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(self.embedder.calls, 1)
        second = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(second["added"], 0)
        self.assertEqual(second["updated"], 0)
        self.assertEqual(second["removed"], 0)
        self.assertEqual(second["unchanged"], 3)
        self.assertEqual(second["embedded_chunk_count"], 0)
        self.assertEqual(second["reused_vector_count"], second["chunk_count"])
        self.assertEqual(self.embedder.calls, 1)
        self.assertNotEqual(first["generation_id"], second["generation_id"])

        write_note(
            self.vault / "01-Curriculum" / "banana.md",
            note_id="concept-banana",
            title="Banana",
            body="Kiwi is green inside and grows on a vine.",
        )
        third = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(third["updated_notes"], ["01-Curriculum/banana.md"])
        self.assertEqual(third["added"], 0)
        self.assertEqual(third["removed"], 0)
        self.assertEqual(third["unchanged"], 2)
        self.assertGreater(third["embedded_chunk_count"], 0)
        self.assertGreater(third["reused_vector_count"], 0)
        self.assertEqual(self.embedder.calls, 2)
        self.assertEqual(search_index(self.db_path, "kiwi", options=SearchOptions(mode="lexical"))["status"], "ok")
        self.assertEqual(search_index(self.db_path, "grows on a plant", options=SearchOptions(mode="lexical"))["status"], "no_evidence")

        (self.vault / "01-Curriculum" / "banana.md").unlink()
        fourth = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(fourth["removed_notes"], ["01-Curriculum/banana.md"])
        self.assertEqual(fourth["active_notes"], 2)
        self.assertEqual(search_index(self.db_path, "kiwi", options=SearchOptions(mode="lexical"))["status"], "no_evidence")

        for relative in ("01-Curriculum/apple.md", "02-Concepts/nested/dog.md"):
            (self.vault / relative).unlink()
        fifth = sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(fifth["active_notes"], 0)
        self.assertEqual(fifth["chunk_count"], 0)
        self.assertEqual(search_index(self.db_path, "apple", options=SearchOptions(mode="lexical"))["status"], "no_evidence")

    def test_duplicate_note_id_fails_and_keeps_previous_generation(self) -> None:
        first = sync_obsidian(self.db_path, self.config, self.embedder)
        write_note(
            self.vault / "02-Concepts" / "duplicate-apple.md",
            note_id="concept-apple",
            title="Duplicate",
            body="A duplicate id must be rejected.",
        )
        with self.assertRaisesRegex(ObsidianError, "重复"):
            sync_obsidian(self.db_path, self.config, self.embedder)
        self.assertEqual(search_index(self.db_path, "apple", options=SearchOptions(mode="lexical"))["status"], "ok")
        status = obsidian_status(self.db_path, vault_path=self.vault)
        self.assertEqual(status["vaults"][0]["last_status"], "error")
        self.assertEqual(status["vaults"][0]["note_count"], 3)
        self.assertIsNotNone(status["vaults"][0]["last_sync_at"])

    def test_config_rejects_traversal_and_empty_whitelist(self) -> None:
        with self.assertRaises(ObsidianError):
            build_obsidian_config(self.vault, [])
        with self.assertRaises(ObsidianError):
            build_obsidian_config(self.vault, ["../outside"])
        with self.assertRaises(ObsidianError):
            build_obsidian_config(self.vault, ["01-Curriculum"], ["."])


if __name__ == "__main__":
    unittest.main()
