import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from worker.quiz_context import (
    deduplicate_quiz_questions,
    quiz_source_chunk_budget,
    select_quiz_context,
)


def synthetic_rows(chapters=10, chunks_per_chapter=100):
    rows = []
    for chapter in range(chapters):
        for chunk in range(chunks_per_chapter):
            rows.append({
                "id": f"doc-{chapter}-chunk-{chunk}",
                "document_id": f"doc-{chapter}",
                "chapter_id": f"chapter-{chapter}",
                "chapter_index": chapter,
                "chapter_title": f"Chapter {chapter + 1}",
                "chunk_index": chunk,
                "total_chunks": chunks_per_chapter,
                "page_start": chunk // 4 + 1,
                "page_end": chunk // 4 + 1,
                "title": f"Textbook {chapter + 1}",
                "file_name": f"book-{chapter + 1}.pdf",
                "raw_content": (
                    f"Concept {chapter}-{chunk // 8} is defined as a useful principle. "
                    "Because it causes a measurable result, this worked example explains "
                    "the mechanism and compares its effects. " + "Course explanation sentence. " * 7
                ),
                "embedding_local": "[1,0,0]" if chapter % 2 == 0 else "[0,1,0]",
            })
    return rows


class QuizContextTests(unittest.TestCase):
    def test_large_corpus_selects_at_most_500_balanced_nonoverlapping_chunks(self):
        selection = select_quiz_context(synthetic_rows())
        chunks = selection["chunks"]
        self.assertEqual(len(chunks), 500)
        self.assertEqual(len({row["id"] for row in chunks}), 500)
        self.assertEqual(len({row["chapter_id"] for row in chunks}), 10)
        self.assertGreater(max(row["chunk_index"] for row in chunks), 80)
        self.assertGreater(len(selection["context_parts"]), 1)

    def test_neighbors_stay_together_and_windows_never_cross_chapters(self):
        rows = synthetic_rows(chapters=2, chunks_per_chapter=12)
        selection = select_quiz_context(rows, max_chunks=18, part_max_chars=1_000)
        self.assertEqual(len(selection["chunks"]), 18)
        self.assertEqual(selection["window_count"], 6)
        for part in selection["context_parts"]:
            for offset in range(0, len(part["chunk_ids"]), 3):
                ids = part["chunk_ids"][offset:offset + 3]
                self.assertIn(len(ids), (2, 3))
                chapters = {next(row["chapter_id"] for row in rows if row["id"] == chunk_id) for chunk_id in ids}
                indices = [int(chunk_id.rsplit("-", 1)[1]) for chunk_id in ids]
                self.assertEqual(len(chapters), 1)
                self.assertEqual(indices, list(range(indices[0], indices[0] + len(indices))))

    def test_quiz_source_chunk_budget_scales_with_question_count(self):
        self.assertEqual([quiz_source_chunk_budget(count) for count in (3, 5, 6, 10, 11, 20)], [60, 60, 100, 100, 150, 150])

    def test_deduplicates_questions_from_one_candidate_set(self):
        questions = deduplicate_quiz_questions([
            {"question": "Why does osmosis move water across the cell membrane?"},
            {"question": "Why does osmosis move water across the cell membrane?"},
            {"question": "How does diffusion differ from osmosis?"},
        ], 3)
        self.assertEqual(len(questions), 2)


if __name__ == "__main__":
    unittest.main()
