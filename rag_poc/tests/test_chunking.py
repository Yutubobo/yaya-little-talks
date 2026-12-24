from __future__ import annotations

import unittest

from rag_poc.chunking import ChunkingConfig, chunk_source
from rag_poc.tests._helpers import make_snapshot


class ChunkingTest(unittest.TestCase):
    def test_offsets_pages_and_headings_are_preserved(self) -> None:
        snapshot = make_snapshot(
            pages=[
                "# Morning Routine\n## Wake Up\n### Listen\nGood morning. Time to wake up!\nTouch your nose.",
                "## Breakfast\n### Point\nMilk is good. More milk, please.\n米饭真好吃。",
            ]
        )
        config = ChunkingConfig(max_chars=120, target_chars=90, overlap_chars=20)
        chunks = chunk_source(snapshot, config)
        self.assertGreaterEqual(len(chunks), 2)
        for chunk in chunks:
            self.assertEqual(chunk.text, snapshot.text[chunk.start : chunk.end])
            self.assertEqual(chunk.page_start, chunk.page_end)
            self.assertLessEqual(len(chunk.text), config.max_chars)
            self.assertNotIn("# Morning Routine", chunk.text)
        page_one = [chunk for chunk in chunks if chunk.page_start == 1]
        page_two = [chunk for chunk in chunks if chunk.page_start == 2]
        self.assertTrue(page_one)
        self.assertTrue(page_two)
        self.assertIn("Time to wake up!", " ".join(chunk.text for chunk in page_one))
        self.assertIn("米饭真好吃。", " ".join(chunk.text for chunk in page_two))
        self.assertEqual(
            page_one[0].heading_path,
            ("Morning Routine", "Wake Up", "Listen"),
        )
        self.assertEqual(
            page_two[0].heading_path,
            ("Morning Routine", "Breakfast", "Point"),
        )

    def test_page_boundary_is_never_crossed(self) -> None:
        page_one = "First page. " + ("alpha " * 30)
        page_two = "Second page. " + ("beta " * 30)
        snapshot = make_snapshot(pages=[page_one, page_two])
        config = ChunkingConfig(max_chars=100, target_chars=80, overlap_chars=15)
        chunks = chunk_source(snapshot, config)
        self.assertTrue(chunks)
        self.assertTrue(all(chunk.page_start in (1, 2) for chunk in chunks))
        self.assertTrue(all(chunk.page_start == chunk.page_end for chunk in chunks))
        for chunk in chunks:
            self.assertLessEqual(chunk.end - chunk.start, config.max_chars)
            self.assertEqual(chunk.text, snapshot.text[chunk.start : chunk.end])

    def test_long_unpunctuated_chinese_gets_bounded_overlap(self) -> None:
        text = "小狗喜欢在草地上奔跑和玩耍" * 30
        snapshot = make_snapshot(kind="explanation", text=text)
        config = ChunkingConfig(max_chars=100, target_chars=80, overlap_chars=20)
        chunks = chunk_source(snapshot, config)
        self.assertGreater(len(chunks), 3)
        for chunk in chunks:
            self.assertLessEqual(chunk.end - chunk.start, config.max_chars)
            self.assertEqual(chunk.text, text[chunk.start : chunk.end])
        self.assertLess(chunks[1].start, chunks[0].end)
        covered = [False] * len(text)
        for chunk in chunks:
            for index in range(chunk.start, chunk.end):
                covered[index] = True
        self.assertTrue(all(covered))

    def test_chunking_is_deterministic(self) -> None:
        snapshot = make_snapshot(
            pages=["One short sentence. Another short sentence. 中文句子。"]
        )
        config = ChunkingConfig(max_chars=60, target_chars=40, overlap_chars=10)
        first = chunk_source(snapshot, config)
        second = chunk_source(snapshot, config)
        self.assertEqual(first, second)
        self.assertEqual(len({chunk.chunk_uid for chunk in first}), len(first))

    def test_repeated_terminators_stay_with_their_sentence(self) -> None:
        snapshot = make_snapshot(kind="explanation", text='Really?! "Yes." Next sentence.')
        chunks = chunk_source(snapshot, ChunkingConfig(max_chars=200, target_chars=8, overlap_chars=0))
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].text, "Really?!")
        self.assertEqual(chunks[1].text, '"Yes." Next sentence.')

    def test_heading_only_source_has_no_chunks(self) -> None:
        snapshot = make_snapshot(pages=["# Title\n## Empty"])
        self.assertEqual(chunk_source(snapshot), [])

    def test_invalid_chunking_config(self) -> None:
        with self.assertRaises(ValueError):
            ChunkingConfig(max_chars=50, target_chars=60, overlap_chars=5)
        with self.assertRaises(ValueError):
            ChunkingConfig(max_chars=50, target_chars=40, overlap_chars=40)


if __name__ == "__main__":
    unittest.main()
