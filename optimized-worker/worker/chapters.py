"""Deterministic chapter-outline detection for extracted study material.

PDF bookmarks are preferred when they contain explicit chapter entries. When
they do not, explicit ``Chapter N`` and ``N | TITLE`` headings are detected in
page text. This intentionally avoids trying to infer chapters from semantic
similarity or ordinary numbered sections.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class DetectedChapter:
    chapter_index: int
    title: str
    start_page: int
    end_page: int
    detection_method: str


_CHAPTER_WORD = re.compile(
    r"^\s*(?:#{1,3}\s*)?Chapter\s+([0-9]{1,3}|[IVXLCDM]+)\b\s*[:.\-–—]\s*(.*?)\s*$",
    re.IGNORECASE,
)
_BARE_CHAPTER_WORD = re.compile(r"^\s*(?:#{1,3}\s*)?Chapter\s+([0-9]{1,3}|[IVXLCDM]+)\s*$", re.IGNORECASE)
_NUMBERED_PIPE = re.compile(r"^\s*(?:#{1,3}\s*)?([0-9]{1,3})\s*\|\s*(.*?)\s*$")
_MARKDOWN_NUMBERED = re.compile(r"^\s*#{1,3}\s+([0-9]{1,3})[.)]\s+(.+?)\s*$")


def _roman_value(value: str) -> int | None:
    value = value.upper()
    values = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
    total = previous = 0
    for char in reversed(value):
        if char not in values:
            return None
        number = values[char]
        total += -number if number < previous else number
        previous = max(previous, number)
    return total or None


def _title_from_lines(lines: list[str], index: int, first: str) -> str:
    title = first.strip(" \t:.-–—|")
    # OpenStax wraps headings such as "1 | UNITS AND\\nMEASUREMENT". Join a
    # short all-caps continuation only; ordinary prose is never absorbed.
    for continuation in lines[index + 1 : index + 3]:
        candidate = continuation.strip()
        if not candidate or len(candidate) > 90 or not candidate.isupper():
            break
        if re.match(r"^(?:Figure|Chapter Outline|Introduction)\b", candidate, re.I):
            break
        title = f"{title} {candidate}".strip()
    return " ".join(title.split())[:255]


def _heading_title(lines: list[str], index: int) -> tuple[int | None, str] | None:
    line = lines[index].strip()
    match = _CHAPTER_WORD.match(line)
    if match:
        if re.search(r"(?:\.{1,2}\s*){3,}|\.{3,}", line):
            return None
        number = int(match.group(1)) if match.group(1).isdigit() else _roman_value(match.group(1))
        title = match.group(2).strip()
        if not title and index + 1 < len(lines):
            return number, _title_from_lines(lines, index + 1, lines[index + 1].strip())
        return number, _title_from_lines(lines, index, title)
    match = _NUMBERED_PIPE.match(line)
    if match:
        if re.search(r"(?:\.{1,2}\s*){3,}|\.{3,}", line):
            return None
        if not match.group(2).strip() or match.group(2).upper() != match.group(2):
            return None
        return int(match.group(1)), _title_from_lines(lines, index, match.group(2))
    match = _MARKDOWN_NUMBERED.match(line)
    if match:
        return int(match.group(1)), _title_from_lines(lines, index, match.group(2))
    return None


def _bare_chapter_title(lines: list[str], index: int) -> tuple[int | None, str] | None:
    """Read chapter openers where the number and title occupy separate lines.

    Some textbook PDFs put only ``Chapter 1`` on the first line, then wrap the
    title over one or two lines. Require a single such marker on the page and a
    title-like continuation so contents and answer-key pages are ignored.
    """
    match = _BARE_CHAPTER_WORD.match(lines[index].strip())
    if not match:
        return None
    prior_context = " ".join(lines[max(0, index - 6) : index]).casefold()
    if any(marker in prior_context for marker in ("answer key", "table of contents", "contents", "solutions")):
        return None
    bare_markers = [line for line in lines if _BARE_CHAPTER_WORD.match(line.strip())]
    if len(bare_markers) != 1:
        return None

    title_parts: list[str] = []
    stop_words = (
        "answer key", "chapter outline", "contents", "table of contents",
        "figure ", "introduction", "learning objectives", "summary",
        "review questions", "problems", "exercises", "preface", "checkpoint",
    )
    for candidate in lines[index + 1 : index + 4]:
        candidate = candidate.strip()
        if not candidate:
            continue
        lowered = candidate.casefold()
        if any(lowered.startswith(word) for word in stop_words):
            break
        if re.search(r"(?:\.{1,2}\s*){3,}|\.{3,}", candidate):
            break
        if re.fullmatch(r"\d+", candidate) or len(candidate) > 100:
            break
        # Chapter titles can wrap, but prose and numbered learning outcomes
        # should not be folded into the title.
        if re.match(r"^\d+(?:\.\d+)+\b", candidate) or (len(candidate) > 70 and re.search(r"[.!?]", candidate)):
            break
        title_parts.append(candidate)
        if len(title_parts) == 2:
            break
    title = " ".join(" ".join(title_parts).split())
    if not title or normalize_title(title) in {"answer key", "contents", "table of contents"}:
        return None
    raw_number = match.group(1)
    number = int(raw_number) if raw_number.isdigit() else _roman_value(raw_number)
    return number, title[:255]


def normalize_title(value: str) -> str:
    return " ".join(value.casefold().split()).strip(" .:-–—")


def _outline_entries(outline: Iterable[dict]) -> list[tuple[int, int, str]]:
    found: list[tuple[int, int, str]] = []
    for entry in outline:
        try:
            page = int(entry.get("page") or 0)
            level = int(entry.get("level") or 1)
            title = str(entry.get("title") or "")
        except (TypeError, ValueError):
            continue
        if page < 1:
            continue
        parsed = _heading_title([title], 0)
        if parsed:
            _, clean_title = parsed
            if clean_title:
                found.append((page, level, clean_title))
    # A document outline can include the same chapter at multiple nested
    # levels; keep the shallowest entry for each page.
    by_page: dict[int, tuple[int, int, str]] = {}
    for item in found:
        if item[0] not in by_page or item[1] < by_page[item[0]][1]:
            by_page[item[0]] = item
    return sorted((page, level, title) for page, level, title in by_page.values())


def detect_chapters(
    pages: Iterable[object],
    outline: Iterable[dict] | None = None,
    page_count: int | None = None,
) -> list[DetectedChapter]:
    """Return chapter page ranges; no result means no confident outline found."""
    page_items = list(pages)
    last_page = page_count or max((int(getattr(p, "page_number", 0) or 0) for p in page_items), default=0)
    candidates: list[tuple[int, str, str]] = []

    outline_items = _outline_entries(outline or [])
    # Level-one explicitly numbered chapter bookmarks are the most reliable
    # source. If outline depth is flattened, accept explicit Chapter entries.
    for page, level, title in outline_items:
        if level == 1 or len(outline_items) == 1:
            candidates.append((page, title, "pdf_outline"))

    text_candidates: list[tuple[int, str, str]] = []
    for page in page_items:
        page_number = int(getattr(page, "page_number", 0) or 0)
        if page_number < 1:
            continue
        lines = str(getattr(page, "text", "") or "").splitlines()
        page_matches = []
        for index in range(min(3, len(lines))):
            parsed = _heading_title(lines, index)
            if parsed is None:
                parsed = _bare_chapter_title(lines, index)
            if parsed is not None:
                page_matches.append(parsed)
        # A page with multiple chapter markers is usually a table of
        # contents, while a real chapter opening has one marker.
        if len(page_matches) == 1 and page_matches[0][1]:
            text_candidates.append((page_number, page_matches[0][1], "text_heading"))

    # Trust a complete bookmark outline. If it contains fewer than two chapter
    # records, merge its anchor with opening-page headings so a partial outline
    # does not silently hide the rest of the book.
    candidates.extend(text_candidates if len(candidates) < 2 else [])

    # One chapter boundary per page. Keep the first explicit marker on a page
    # and discard duplicate bookmarks/text extraction artifacts.
    by_page: dict[int, tuple[int, str, str]] = {}
    for item in sorted(candidates, key=lambda candidate: candidate[0]):
        by_page.setdefault(item[0], item)
    starts = sorted(by_page.values(), key=lambda item: item[0])
    if not starts or last_page < starts[0][0]:
        return []

    chapters: list[DetectedChapter] = []
    for index, (start, title, method) in enumerate(starts, start=1):
        end = starts[index][0] - 1 if index < len(starts) else last_page
        if end < start:
            continue
        chapters.append(DetectedChapter(index, title, start, end, method))
    return chapters


def chapter_for_page(chapters: Iterable[DetectedChapter], page_number: int) -> DetectedChapter | None:
    for chapter in chapters:
        if chapter.start_page <= page_number <= chapter.end_page:
            return chapter
    return None
