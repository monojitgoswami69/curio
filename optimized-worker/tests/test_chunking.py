from __future__ import annotations

import re
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from worker import chunking
from worker.chapters import detect_chapters
from worker.pipeline import ExtractedPage, ExtractionResult


class WhitespaceTokenizer:
    """Offline deterministic tokenizer fixture with source-compatible offsets."""

    def encode(self, text: str, add_special_tokens: bool = False):
        matches = list(re.finditer(r"\S+", text))
        return SimpleNamespace(
            ids=list(range(len(matches))),
            offsets=[match.span() for match in matches],
        )


class BoundaryRetokenizingTokenizer(WhitespaceTokenizer):
    def encode(self, text: str, add_special_tokens: bool = False):
        encoding = super().encode(text, add_special_tokens=add_special_tokens)
        if text == "alphaword bravoword charlieword deltaword":
            encoding.ids.append(999)  # Simulate a trimmed substring gaining a boundary token.
        return encoding


def extraction(text: str, *, is_image: bool = False, page: int = 1) -> ExtractionResult:
    return ExtractionResult(
        full_text=text,
        pages=[ExtractedPage(page_number=page, text=text, is_image=is_image)],
    )


class ChunkingTests(unittest.TestCase):
    def run_chunker(self, text: str, *, chunk_size: int = 320, overlap: int = 48,
                    is_image: bool = False, page: int = 1):
        with patch.object(chunking, "_load_tokenizer", return_value=WhitespaceTokenizer()):
            return chunking.chunk_extracted_document(
                extraction(text, is_image=is_image, page=page),
                file_name="offline.txt",
                chunk_size=chunk_size,
                chunk_overlap=overlap,
                tokenizer_name="offline-fixture",
            )

    def run_pages(self, pages, *, chunk_size: int = 320, overlap: int = 48):
        value = ExtractionResult(full_text="\n\n".join(p.text for p in pages), pages=pages)
        with patch.object(chunking, "_load_tokenizer", return_value=WhitespaceTokenizer()):
            return chunking.chunk_extracted_document(
                value,
                file_name="offline.txt",
                chunk_size=chunk_size,
                chunk_overlap=overlap,
                tokenizer_name="offline-fixture",
            )

    def test_ordinary_paragraphs_keep_their_existing_boundaries(self):
        page_text = "First ordinary paragraph with enough characters.\n\nSecond ordinary paragraph also has enough characters."
        chunks = self.run_chunker(page_text)
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].raw_content, "First ordinary paragraph with enough characters.")
        self.assertEqual(chunks[1].raw_content, "Second ordinary paragraph also has enough characters.")
        self.assertEqual([c.paragraph_id for c in chunks], ["1:1", "1:2"])

    def test_ordinary_default_window_remains_320_tokens_with_48_overlap(self):
        page_text = " ".join(f"token{i}" for i in range(340))
        chunks = self.run_chunker(page_text)
        self.assertEqual(len(chunks), 2)
        first_words = chunks[0].raw_content.split()
        second_words = chunks[1].raw_content.split()
        self.assertEqual(len(first_words), 320)
        self.assertEqual(len(second_words), 68)
        self.assertEqual(first_words[-48:], second_words[:48])

    def test_heading_grouping_does_not_cross_page_boundary(self):
        pages = [
            ExtractedPage(page_number=1, text="1.2 | A Long Section Title"),
            ExtractedPage(page_number=2, text="The following body paragraph is on another page."),
        ]
        chunks = self.run_pages(pages)
        self.assertEqual([c.page_start for c in chunks], [1, 2])
        self.assertEqual(chunks[0].raw_content, "1.2 | A Long Section Title")

    def test_chunks_keep_detected_chapter_assignment(self):
        pages = [
            ExtractedPage(page_number=1, text="1 | FIRST CHAPTER\nA body paragraph with enough text for indexing."),
            ExtractedPage(page_number=2, text="More body text remains in the first chapter."),
            ExtractedPage(page_number=3, text="2 | SECOND CHAPTER\nA body paragraph in the next chapter."),
        ]
        value = ExtractionResult(full_text="\n".join(page.text for page in pages), pages=pages)
        chapters = detect_chapters(pages, page_count=3)
        with patch.object(chunking, "_load_tokenizer", return_value=WhitespaceTokenizer()):
            chunks = chunking.chunk_extracted_document(
                value, file_name="book.pdf", tokenizer_name="offline-fixture", chapters=chapters
            )
        self.assertEqual([chunk.chapter_index for chunk in chunks], [1, 1, 2])
        self.assertEqual([chunk.chapter_title for chunk in chunks], ["FIRST CHAPTER", "FIRST CHAPTER", "SECOND CHAPTER"])

    def test_example_heading_setup_strategy_and_solution_stay_together_when_fit(self):
        page_text = (
            "Example 1.1\n\nFind the final speed from the stated initial conditions.\n\n"
            "Strategy\n\nUse the constant-acceleration equation.\n\n"
            "Solution\n\nThe final speed is 12 meters per second."
        )
        chunks = self.run_chunker(page_text)
        self.assertEqual(len(chunks), 1)
        self.assertIn("Example 1.1", chunks[0].raw_content)
        self.assertIn("Strategy", chunks[0].raw_content)
        self.assertIn("Solution", chunks[0].raw_content)
        self.assertEqual(page_text[chunks[0].char_start:chunks[0].char_end].strip(), chunks[0].raw_content)

    def test_reliable_numbered_section_heading_attaches_to_following_body(self):
        page_text = "16.3 | Wave Speed on a Stretched String\n\nThe string carries a transverse wave at a speed determined by tension and linear density."
        chunks = self.run_chunker(page_text)
        self.assertEqual(len(chunks), 1)
        self.assertIn("16.3 | Wave Speed on a Stretched String", chunks[0].raw_content)
        self.assertIn("The string carries a transverse wave", chunks[0].raw_content)
        self.assertEqual(page_text[chunks[0].char_start:chunks[0].char_end].strip(), chunks[0].raw_content)

    def test_oversized_example_prefers_sentence_boundaries_and_progresses(self):
        sentences = " ".join(f"Sentence {i} has several words." for i in range(48))
        page_text = f"Example 2.1\n\n{sentences}"
        chunks = self.run_chunker(page_text, chunk_size=20, overlap=4)
        self.assertGreater(len(chunks), 2)
        self.assertTrue(all(len(WhitespaceTokenizer().encode(c.raw_content).ids) <= 20 for c in chunks))
        self.assertTrue(all(c.chunk_index == i for i, c in enumerate(chunks)))
        self.assertTrue(all(c.char_start is not None and c.char_end is not None for c in chunks))
        self.assertTrue(all(page_text[c.char_start:c.char_end].strip() == c.raw_content for c in chunks))
        self.assertTrue(all(c.raw_content.rstrip().endswith(".") for c in chunks[:-1]))
        self.assertTrue(all(a.char_start < b.char_start for a, b in zip(chunks, chunks[1:])))

    def test_only_reliable_standalone_example_heading_is_grouped(self):
        page_text = "Example 3.2 notes are mentioned here.\n\nA normal paragraph with enough text to retain."
        chunks = self.run_chunker(page_text)
        self.assertEqual(len(chunks), 2)
        self.assertEqual(chunks[0].paragraph_id, "1:1")
        self.assertEqual(chunks[1].paragraph_id, "1:2")
        self.assertTrue(all(c.chunk_type == "text" for c in chunks))

    def test_unattached_short_heading_keeps_existing_minimum_text_rule(self):
        chunks = self.run_chunker("Example 4.1")
        self.assertEqual(chunks, [])

    def test_targeted_boundary_can_choose_wrapped_line_end(self):
        text = "one two three four five six\nseven eight nine ten eleven twelve"
        offsets = WhitespaceTokenizer().encode(text).offsets
        end = chunking._preferred_token_end(text, offsets, 0, 10)
        self.assertEqual(end, 6)

    def test_stored_chunk_is_retokenized_to_configured_cap(self):
        page_text = "alphaword bravoword charlieword deltaword echoword foxtrotword"
        with patch.object(chunking, "_load_tokenizer", return_value=BoundaryRetokenizingTokenizer()):
            chunks = chunking.chunk_extracted_document(
                extraction(page_text),
                file_name="offline.txt",
                chunk_size=4,
                chunk_overlap=0,
                tokenizer_name="offline-fixture",
            )
        tokenizer = BoundaryRetokenizingTokenizer()
        self.assertTrue(all(len(tokenizer.encode(c.raw_content).ids) <= 4 for c in chunks))

    def test_ocr_pages_are_chunked_under_budget_and_keep_image_metadata(self):
        page_text = " \n" + " ".join(f"ocrword{i}" for i in range(31)) + "\n "
        chunks = self.run_chunker(page_text, chunk_size=8, overlap=2, is_image=True, page=7)
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(c.chunk_type == "image" for c in chunks))
        self.assertTrue(all(c.page_start == c.page_end == 7 for c in chunks))
        self.assertTrue(all(len(WhitespaceTokenizer().encode(c.raw_content).ids) <= 8 for c in chunks))
        self.assertTrue(all(c.char_start is not None and c.char_end is not None for c in chunks))
        self.assertTrue(all(page_text[c.char_start:c.char_end].strip() == c.raw_content for c in chunks))

    def test_invalid_window_configuration_fails_fast(self):
        with self.assertRaises(ValueError):
            self.run_chunker("text with enough characters to process", chunk_size=8, overlap=8)
        with self.assertRaises(ValueError):
            self.run_chunker("text with enough characters to process", chunk_size=0, overlap=0)


if __name__ == "__main__":
    unittest.main()
