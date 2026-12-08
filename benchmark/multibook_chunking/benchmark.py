"""Run Curio's real PDF extraction and chunking pipeline on public textbooks.

The source PDFs are intentionally kept outside the repository. Pass their
directory with --source-dir; the JSON output contains only aggregate metrics,
source metadata, and file hashes (no textbook passages).
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import math
import re
import statistics
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "optimized-worker"))

from worker.chapters import detect_chapters  # noqa: E402
from worker.chunking import _load_tokenizer, chunk_extracted_document  # noqa: E402
from worker.config import get_settings  # noqa: E402
from worker.pipeline import extract_pdf  # noqa: E402


BOOKS = [
    {
        "id": "calculus-volume-1",
        "filename": "calculus-volume-1.pdf",
        "title": "Calculus Volume 1",
        "subject": "mathematics",
        "source": "https://assets.openstax.org/oscms-prodcms/media/documents/CalculusVolume1-OP.pdf",
        "book_page": "https://openstax.org/details/books/calculus-volume-1",
    },
    {
        "id": "chemistry-2e",
        "filename": "chemistry-2e.pdf",
        "title": "Chemistry 2e",
        "subject": "chemistry",
        "source": "https://assets.openstax.org/oscms-prodcms/media/documents/Chemistry2e-OP.pdf",
        "book_page": "https://openstax.org/details/books/chemistry-2e",
    },
    {
        "id": "biology-2e",
        "filename": "biology-2e.pdf",
        "title": "Biology 2e",
        "subject": "biology",
        "source": "https://d3bxy9euw4e147.cloudfront.net/oscms-prodcms/media/documents/Biology2e-OP_aHSFm3Y.pdf",
        "book_page": "https://openstax.org/details/books/biology-2e",
    },
]

CHAPTER_TITLE = re.compile(r"^\s*Chapter\s+(\d{1,3})\s*[.:|–—-]\s*(.+?)\s*$", re.I)
SECTION_TITLE = re.compile(r"^\s*(\d{1,2}\.\d{1,2})\s*[.:|]?\s*(.+?)\s*\*?\s*$")
SECTION_PREFIX = re.compile(r"^\s*\d{1,2}\.\d{1,2}\s*[.:|]?\s*")
SUBSECTION_PREFIX = re.compile(r"^\s*\d+(?:\.\d+){2,}\s+")


def normalize(value: str) -> str:
    value = unicodedata.normalize("NFKD", value).casefold()
    return "".join(char for char in value if char.isalnum())


def reference_entries(outline: list[dict[str, Any]]) -> tuple[list[dict], list[dict]]:
    chapters: list[dict] = []
    sections: list[dict] = []
    for entry in outline:
        try:
            level = int(entry.get("level") or 1)
            page = int(entry.get("page") or 0)
        except (TypeError, ValueError):
            continue
        title = str(entry.get("title") or "").replace("\xa0", " ").strip()
        if page < 1:
            continue
        chapter_match = CHAPTER_TITLE.match(title)
        if level == 1 and chapter_match:
            chapters.append({
                "number": int(chapter_match.group(1)),
                "title": chapter_match.group(2).strip(),
                "page": page,
            })
            continue
        section_match = SECTION_TITLE.match(title)
        if level >= 2 and section_match:
            sections.append({
                "number": section_match.group(1),
                "title": section_match.group(2).strip().rstrip("*"),
                "page": page,
            })
    chapters.sort(key=lambda item: item["page"])
    sections.sort(key=lambda item: (item["page"], item["number"]))
    return chapters, sections


def boundary_metrics(reference: list[dict], predicted: list[Any]) -> dict:
    expected = {item["page"]: normalize(item["title"]) for item in reference}
    actual = {item.start_page: normalize(item.title) for item in predicted}
    exact_pages = sorted(set(expected) & set(actual))
    exact_title_pages = [page for page in exact_pages if expected[page] == actual[page]]
    precision = len(exact_pages) / len(actual) if actual else 0.0
    recall = len(exact_pages) / len(expected) if expected else 0.0
    return {
        "reference_boundaries": len(expected),
        "predicted_boundaries": len(actual),
        "exact_page_matches": len(exact_pages),
        "exact_title_matches": len(exact_title_pages),
        "boundary_precision": round(precision, 6),
        "boundary_recall": round(recall, 6),
        "missing_pages": sorted(set(expected) - set(actual)),
        "extra_pages": sorted(set(actual) - set(expected)),
        "title_mismatch_pages": sorted(page for page in exact_pages if page not in exact_title_pages),
    }


def expected_chapter_for_page(page_number: int, reference: list[dict]) -> int | None:
    expected = None
    for chapter_index, item in enumerate(reference, start=1):
        if page_number < item["page"]:
            break
        expected = chapter_index
    return expected


def _section_body_sample(lines: list[str], heading_index: int) -> str | None:
    skipped = ("learning objectives", "chapter outline", "by the end of", "introduction")
    for line in lines[heading_index + 1 : heading_index + 25]:
        line = line.strip()
        if not line or line in {"•", "▪", "◦"}:
            continue
        if line.casefold().startswith(skipped) or SUBSECTION_PREFIX.match(line):
            continue
        if line.startswith(("•", "▪", "◦", "– ", "- ")):
            continue
        if len(line) >= 65:
            return normalize(line)[:48]
    return None


def section_chunk_metrics(sections: list[dict], pages: list, chunks: list) -> dict:
    by_page: dict[int, list] = {}
    for chunk in chunks:
        by_page.setdefault(chunk.page_start, []).append(chunk)
    located = 0
    retained = 0
    co_chunked = 0
    body_available = 0
    body_split_samples: list[dict] = []
    body_missing_samples: list[dict] = []
    missed: list[dict] = []
    for section in sections:
        page_number = section["page"]
        if page_number < 1 or page_number > len(pages):
            missed.append({"number": section["number"], "page": page_number, "reason": "page_out_of_range"})
            continue
        lines = (pages[page_number - 1].text or "").splitlines()
        expected_title = normalize(SECTION_PREFIX.sub("", section["title"]).rstrip("*"))
        normalized_page_parts: list[str] = []
        line_for_character: list[int] = []
        for line_index, line in enumerate(lines):
            normalized_line = normalize(line)
            normalized_page_parts.append(normalized_line)
            line_for_character.extend([line_index] * len(normalized_line))
        normalized_page = "".join(normalized_page_parts)
        # Running headers often repeat the section title before the actual
        # heading lower on the same page. Use the last occurrence and map it
        # back to its source line, including headings wrapped across lines.
        occurrences: list[int] = []
        search_from = 0
        while expected_title and (position := normalized_page.find(expected_title, search_from)) >= 0:
            occurrences.append(position)
            search_from = position + 1
        heading_index = line_for_character[occurrences[-1]] if occurrences else None
        if heading_index is None:
            missed.append({"number": section["number"], "page": page_number, "reason": "heading_not_in_extracted_page_text"})
            continue
        located += 1
        page_chunks = by_page.get(page_number, [])
        heading_chunk = next(
            (chunk for chunk in reversed(page_chunks) if expected_title in normalize(chunk.raw_content)),
            None,
        )
        if heading_chunk is None:
            missed.append({"number": section["number"], "page": page_number, "reason": "heading_not_retained_in_any_chunk"})
            continue
        retained += 1
        body_sample = _section_body_sample(lines, heading_index)
        if body_sample:
            body_available += 1
            body_chunks = [chunk for chunk in page_chunks if body_sample in normalize(chunk.raw_content)]
            if heading_chunk in body_chunks:
                co_chunked += 1
            elif body_chunks:
                body_chunk = body_chunks[0]
                same_group = heading_chunk.paragraph_id == body_chunk.paragraph_id
                overlap_chars = max(
                    0,
                    min(heading_chunk.char_end or 0, body_chunk.char_end or 0)
                    - max(heading_chunk.char_start or 0, body_chunk.char_start or 0),
                ) if same_group else 0
                body_split_samples.append({
                    "number": section["number"],
                    "page": page_number,
                    "heading_chunk_index": heading_chunk.chunk_index,
                    "body_chunk_index": body_chunk.chunk_index,
                    "same_chunking_group": same_group,
                    "source_character_overlap": overlap_chars,
                })
            else:
                body_missing_samples.append({"number": section["number"], "page": page_number})
    return {
        "outline_sections": len(sections),
        "heading_found_in_extracted_page": located,
        "heading_retained_in_chunk": retained,
        "heading_body_sample_available": body_available,
        "heading_and_body_same_chunk": co_chunked,
        "heading_retention_rate": round(retained / len(sections), 6) if sections else None,
        "heading_body_co_chunk_rate": round(co_chunked / body_available, 6) if body_available else None,
        "heading_body_separated_across_chunks": len(body_split_samples),
        "body_sample_not_found_in_chunks": len(body_missing_samples),
        "separated_samples": body_split_samples[:50],
        "body_missing_samples": body_missing_samples[:50],
        "missed_samples": missed[:30],
    }


def longest_token_overlap(left: list[int], right: list[int], limit: int = 64) -> int:
    maximum = min(len(left), len(right), limit)
    for size in range(maximum, 0, -1):
        if left[-size:] == right[:size]:
            return size
    return 0


async def benchmark_book(book: dict, pdf_path: Path, chunk_size: int, overlap: int) -> dict:
    data = pdf_path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    extraction_started = time.perf_counter()
    extraction = await extract_pdf(data)
    extraction_wall_s = time.perf_counter() - extraction_started
    del data

    chapters_ref, sections_ref = reference_entries(extraction.outline)
    page_count = len(extraction.pages)
    production_chapters = detect_chapters(extraction.pages, extraction.outline, page_count)
    text_only_chapters = detect_chapters(extraction.pages, [], page_count)

    settings = get_settings()
    chunk_started = time.perf_counter()
    chunks = chunk_extracted_document(
        extraction,
        file_name=book["filename"],
        title=book["title"],
        chunk_size=chunk_size,
        chunk_overlap=overlap,
        tokenizer_name=settings.chunk_tokenizer,
        chapters=production_chapters,
    )
    chunk_wall_s = time.perf_counter() - chunk_started
    tokenizer = _load_tokenizer(settings.chunk_tokenizer)

    token_counts: list[int] = []
    groups: dict[tuple[int, str], list[int]] = {}
    overlap_counts: list[int] = []
    for chunk in chunks:
        ids = tokenizer.encode(chunk.raw_content, add_special_tokens=False).ids
        token_counts.append(len(ids))
        key = (chunk.page_start, chunk.paragraph_id or "")
        if key in groups:
            overlap_counts.append(longest_token_overlap(groups[key], ids))
        groups[key] = ids

    sorted_counts = sorted(token_counts)
    p95 = sorted_counts[min(len(sorted_counts) - 1, math.ceil(len(sorted_counts) * 0.95) - 1)] if sorted_counts else 0
    expected_assignments = [expected_chapter_for_page(chunk.page_start, chapters_ref) for chunk in chunks]
    assigned_correctly = sum(chunk.chapter_index == expected for chunk, expected in zip(chunks, expected_assignments))
    assignment_rate = assigned_correctly / len(chunks) if chunks else 0.0
    chapter_pages = [item["page"] for item in chapters_ref]
    cross_boundary_chunks = sum(
        any(chunk.page_start < boundary <= chunk.page_end for boundary in chapter_pages)
        for chunk in chunks
    )

    return {
        **book,
        "file": {
            "bytes": pdf_path.stat().st_size,
            "sha256": digest,
        },
        "extraction": {
            "pages": page_count,
            "pdf_outline_entries": len(extraction.outline),
            "ocr_pages_attempted": extraction.timings.get("ocr_pages", 0),
            "wall_seconds": round(extraction_wall_s, 3),
            "stage_timings": extraction.timings,
            "text_characters": len(extraction.full_text),
        },
        "chapter_detection": {
            "reference_source": "PDF top-level chapter bookmarks; chapter text uses stored extracted page text",
            "production_outline_plus_fallback": boundary_metrics(chapters_ref, production_chapters),
            "text_only_fallback": boundary_metrics(chapters_ref, text_only_chapters),
            "chunk_chapter_assignment_accuracy": round(assignment_rate, 6),
            "chunks_crossing_chapter_page_boundary": cross_boundary_chunks,
        },
        "chunking": {
            "configured_token_limit": chunk_size,
            "configured_overlap": overlap,
            "chunks": len(chunks),
            "tokens": {
                "mean": round(statistics.mean(token_counts), 2) if token_counts else 0,
                "median": statistics.median(token_counts) if token_counts else 0,
                "p95": p95,
                "max": max(token_counts, default=0),
                "min": min(token_counts, default=0),
                "over_limit": sum(count > chunk_size for count in token_counts),
                "under_64": sum(count < 64 for count in token_counts),
            },
            "same_group_overlap_tokens": {
                "pairs": len(overlap_counts),
                "mean": round(statistics.mean(overlap_counts), 2) if overlap_counts else None,
                "median": statistics.median(overlap_counts) if overlap_counts else None,
                "at_configured_overlap": sum(value == overlap for value in overlap_counts),
            },
            "section_boundary_behavior": section_chunk_metrics(sections_ref, extraction.pages, chunks),
            "wall_seconds": round(chunk_wall_s, 3),
        },
        "reference": {
            "chapters": chapters_ref,
            "sections": len(sections_ref),
            "chapter_start_pages": [item["page"] for item in chapters_ref],
        },
    }


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-dir", type=Path, default=Path("/private/tmp/curio-multibook-pdfs"))
    parser.add_argument("--output", type=Path, default=ROOT / "benchmark/multibook_chunking/results.json")
    parser.add_argument("--chunk-size", type=int, default=320)
    parser.add_argument("--overlap", type=int, default=48)
    args = parser.parse_args()

    results = []
    for book in BOOKS:
        pdf_path = args.source_dir / book["filename"]
        if not pdf_path.is_file():
            raise FileNotFoundError(f"Missing {pdf_path}; download the linked public PDF first.")
        print(f"Processing {book['title']} ({pdf_path.stat().st_size:,} bytes)...", flush=True)
        result = await benchmark_book(book, pdf_path, args.chunk_size, args.overlap)
        results.append(result)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps({"benchmark": "multi_book_chunking", "results": results}, indent=2) + "\n")
        chapter = result["chapter_detection"]
        chunk = result["chunking"]
        section = chunk["section_boundary_behavior"]
        print(json.dumps({
            "book": book["title"],
            "pages": result["extraction"]["pages"],
            "chunks": chunk["chunks"],
            "production_chapter_pages": chapter["production_outline_plus_fallback"]["exact_page_matches"],
            "reference_chapters": chapter["production_outline_plus_fallback"]["reference_boundaries"],
            "text_only_chapter_recall": chapter["text_only_fallback"]["boundary_recall"],
            "chunk_token_max": chunk["tokens"]["max"],
            "over_limit": chunk["tokens"]["over_limit"],
            "section_headings_retained": f"{section['heading_retained_in_chunk']}/{section['outline_sections']}",
            "heading_body_same_chunk": f"{section['heading_and_body_same_chunk']}/{section['heading_body_sample_available']}",
        }, indent=2), flush=True)

    args.output.write_text(json.dumps({"benchmark": "multi_book_chunking", "results": results}, indent=2) + "\n")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    asyncio.run(main())
