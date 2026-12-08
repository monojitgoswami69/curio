import unittest

from worker.chapters import chapter_for_page, detect_chapters
from worker.pipeline import ExtractedPage


class ChapterDetectionTests(unittest.TestCase):
    def test_detects_openstax_chapter_openers_and_excludes_contents_pages(self):
        pages = [
            ExtractedPage(1, "Table of Contents\nChapter 1: First Chapter . . . . 5\nChapter 2: Second . . . 9"),
            ExtractedPage(2, "Unit 1: Mechanics\nChapter 1: First Chapter\nChapter 2: Second Chapter"),
            ExtractedPage(5, "1 | UNITS AND\nMEASUREMENT\nFigure 1.1 A physical example."),
            ExtractedPage(6, "12\nChapter 1 | Units and Measurement\nThis is page footer context."),
            ExtractedPage(9, "2 | VECTORS\nFigure 2.1 A signpost."),
        ]
        chapters = detect_chapters(pages, page_count=9)
        self.assertEqual([(c.chapter_index, c.start_page, c.end_page) for c in chapters], [(1, 5, 8), (2, 9, 9)])
        self.assertEqual(chapters[0].title, "UNITS AND MEASUREMENT")
        self.assertIsNone(chapter_for_page(chapters, 4))
        self.assertEqual(chapter_for_page(chapters, 6), chapters[0])

    def test_prefers_pdf_outline_and_uses_partial_outline_as_anchor(self):
        pages = [
            ExtractedPage(2, "Chapter 1: Intro"),
            ExtractedPage(8, "Chapter 2: Vectors"),
        ]
        complete_outline = [
            {"level": 1, "title": "Chapter 1: Introduction", "page": 2},
            {"level": 2, "title": "Chapter 1.1: Details", "page": 3},
            {"level": 1, "title": "Chapter 2: Vectors", "page": 8},
        ]
        chapters = detect_chapters(pages, complete_outline, page_count=10)
        self.assertEqual([(c.start_page, c.end_page) for c in chapters], [(2, 7), (8, 10)])
        self.assertTrue(all(c.detection_method == "pdf_outline" for c in chapters))

        partial = detect_chapters(pages, complete_outline[:1], page_count=10)
        self.assertEqual([c.start_page for c in partial], [2, 8])

    def test_ignores_ordinary_numbered_sections_and_unstructured_text(self):
        pages = [
            ExtractedPage(1, "1.1 | Position and displacement\nOrdinary section text."),
            ExtractedPage(2, "An unstructured page with facts and equations."),
        ]
        self.assertEqual(detect_chapters(pages), [])

    def test_detects_separate_wrapped_chapter_title_and_skips_answer_key(self):
        pages = [
            ExtractedPage(1, "Chapter 1\nComposition of Substances and\nSolutions\nFigure 1.1 Introductory figure."),
            ExtractedPage(2, "Chapter 2\nAnswer Key\n1293\nAnswer text."),
            ExtractedPage(3, "Chapter 1\nFirst Chapter . . . 5\nChapter 2\nSecond Chapter . . . 9"),
        ]
        chapters = detect_chapters(pages, page_count=3)
        self.assertEqual([(chapter.start_page, chapter.title) for chapter in chapters], [
            (1, "Composition of Substances and Solutions"),
        ])


if __name__ == "__main__":
    unittest.main()
