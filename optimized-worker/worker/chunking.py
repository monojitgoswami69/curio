"""E5-token chunking for extracted worker pages.

Preserves paragraph IDs, page/source offsets, and text/image chunk types.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Optional

from tokenizers import Tokenizer

from .chapters import DetectedChapter, chapter_for_page
from .pipeline import ExtractionResult

MIN_TEXT_CHUNK_CHARS = 21  # Existing rule accepts chunks longer than 20 characters.
_EXAMPLE_HEADING_RE = re.compile(r"^Example\s+\d+(?:\.\d+)*$", re.IGNORECASE)
_NUMBERED_HEADING_RE = re.compile(
    r"^(?:Chapter\s+\d+\s*\||\d+(?:\.\d+)*\s*\|)\s*\S",
    re.IGNORECASE,
)
_ATTACHABLE_HEADINGS = {
    "strategy", "solution", "significance", "learning objectives",
    "check your understanding", "summary", "key terms", "further reading",
    "review questions", "conceptual questions", "problems",
}
_EXAMPLE_END_HEADINGS = {
    "check your understanding", "summary", "key terms", "further reading",
    "review questions", "conceptual questions", "problems", "learning objectives",
}


@lru_cache(maxsize=4)
def _load_tokenizer(tokenizer_name: str) -> Tokenizer:
    """Load the same fast tokenizer used by the embedding model once per worker."""
    path = Path(tokenizer_name)
    if path.is_dir() and (path / "tokenizer.json").is_file():
        return Tokenizer.from_file(str(path / "tokenizer.json"))
    if path.is_file():
        return Tokenizer.from_file(str(path))
    return Tokenizer.from_pretrained(tokenizer_name)


@dataclass
class DocumentChunk:
    chunk_index: int
    total_chunks: int
    raw_content: str
    page_start: int
    page_end: int
    paragraph_id: Optional[str] = None
    chunk_type: str = "text"
    char_start: Optional[int] = None
    char_end: Optional[int] = None
    file_name: str = ""
    title: Optional[str] = None
    stream: str = "General"
    semester: str = "General"
    section: str = "General"
    subject: str = "General"
    module: str = "General"
    chapter_index: Optional[int] = None
    chapter_title: Optional[str] = None


def _split_paragraphs(text: str) -> list[tuple[str, int]]:
    """Split text into paragraphs, returning (text, char_start) pairs."""
    out: list[tuple[str, int]] = []
    pattern = re.compile(r"\n[ \t]*\n")
    start = 0
    for match in pattern.finditer(text):
        raw = text[start : match.start()]
        para = raw.strip()
        if para:
            out.append((para, start + len(raw) - len(raw.lstrip())))
        start = match.end()
    # Remaining
    raw = text[start:]
    para = raw.strip()
    if para:
        out.append((para, start + len(raw) - len(raw.lstrip())))
    return out


def _normalized_heading(text: str) -> str:
    return " ".join(text.strip().rstrip(":.").split()).casefold()


def _is_example_heading(text: str) -> bool:
    return bool(_EXAMPLE_HEADING_RE.match(text.strip()))


def _is_section_heading(text: str) -> bool:
    text = text.strip()
    return "\n" not in text and len(text) <= 140 and bool(_NUMBERED_HEADING_RE.match(text))


def _is_attachable_heading(text: str) -> bool:
    return _normalized_heading(text) in _ATTACHABLE_HEADINGS or _is_section_heading(text)


def _paragraph_groups(
    page_text: str, page_number: int, paragraphs: list[tuple[str, int]]
) -> list[tuple[str, int, str, bool]]:
    """Return source-contiguous ranges, merging only recognized headings/examples.

    The bool marks a targeted group eligible for sentence/line-aware splitting.
    Ordinary paragraphs continue through the original token-window path.
    Groups are page-local to preserve the existing citation/offset schema.
    """
    groups: list[tuple[str, int, str, bool]] = []
    if not paragraphs:
        return groups

    def emit(first: int, last: int, sentence_aware: bool) -> None:
        start = paragraphs[first][1]
        final_text, final_start = paragraphs[last]
        end = final_start + len(final_text)
        groups.append((page_text[start:end], start, f"{page_number}:{first + 1}", sentence_aware))

    i = 0
    while i < len(paragraphs):
        heading = paragraphs[i][0].strip()
        if _is_example_heading(heading):
            end = i
            while end + 1 < len(paragraphs):
                following = paragraphs[end + 1][0].strip()
                if (_is_example_heading(following) or _is_section_heading(following) or
                        _normalized_heading(following) in _EXAMPLE_END_HEADINGS):
                    break
                end += 1
            emit(i, end, True)
            i = end + 1
            continue

        if _is_attachable_heading(heading) and i + 1 < len(paragraphs):
            following = paragraphs[i + 1][0].strip()
            # Never absorb another heading or a new example into a label.
            if not _is_attachable_heading(following) and not _is_example_heading(following):
                emit(i, i + 1, True)
                i += 2
                continue

        emit(i, i, False)
        i += 1
    return groups


def _preferred_token_end(text: str, offsets: list[tuple[int, int]], start: int, end: int) -> int:
    """Choose the latest natural boundary near the size limit, if one exists."""
    lower = max(start + 1, end - 64)
    for token_end in range(end, lower - 1, -1):
        char_end = offsets[token_end - 1][1]
        before = text[:char_end].rstrip()
        if not before:
            continue
        next_char_start = offsets[token_end][0] if token_end < len(offsets) else len(text)
        gap = text[char_end:next_char_start]
        # A line boundary is accepted only when every character up to the next
        # token is whitespace; do not look past nearby text for a later newline.
        if "\n" in gap and gap.isspace():
            return token_end
        if before[-1] not in ".?!" or not gap.isspace():
            continue
        if before[-1] == "." and re.search(r"(?:\b(?:e\.g|i\.e|fig|eq|dr|mr|ms|no)\.|\b[A-Z])$", before, re.IGNORECASE):
            continue
        if len(before) >= 2 and before[-1] == "." and before[-2].isdigit():
            continue
        return token_end
    return end


def chunk_extracted_document(
    extraction: ExtractionResult,
    file_name: str,
    title: str = "",
    stream: str = "General",
    semester: str = "General",
    section: str = "General",
    subject: str = "General",
    module: str = "General",
    chunk_size: int = 320,
    chunk_overlap: int = 48,
    tokenizer_name: str = "intfloat/e5-small-v2",
    chapters: Optional[list[DetectedChapter]] = None,
) -> list[DocumentChunk]:
    """Chunk page-local source groups by E5 token count and retain offsets.

    Ordinary paragraphs keep their own windows. Recognized headings and worked
    examples may form a larger source-contiguous group; oversized targeted
    groups prefer nearby sentence or line boundaries. Chunks remain within
    ``chunk_size`` and overlap their next chunk by ``chunk_overlap`` tokens.
    """

    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")
    if chunk_overlap < 0 or chunk_overlap >= chunk_size:
        raise ValueError("chunk_overlap must be non-negative and smaller than chunk_size")

    raw_chunks: list[dict] = []
    tokenizer = _load_tokenizer(tokenizer_name)

    def append_text_chunks(
        text: str,
        page_number: int,
        paragraph_id: str,
        page_offset: int = 0,
        chunk_type: str = "text",
        sentence_aware: bool = False,
        chapter_index: Optional[int] = None,
        chapter_title: Optional[str] = None,
    ) -> None:
        encoding = tokenizer.encode(text, add_special_tokens=False)
        offsets = encoding.offsets
        token_start = 0
        while token_start < len(encoding.ids):
            token_end = min(token_start + chunk_size, len(encoding.ids))
            if sentence_aware and token_end < len(encoding.ids):
                token_end = _preferred_token_end(text, offsets, token_start, token_end)
            char_start = offsets[token_start][0]
            char_end = offsets[token_end - 1][1]
            chunk_text = text[char_start:char_end].strip()
            # A token substring can re-tokenize one token longer after leading
            # whitespace is trimmed. Keep the configured content-token cap
            # true for the exact text that will be embedded.
            while (
                token_end > token_start + 1
                and len(tokenizer.encode(chunk_text, add_special_tokens=False).ids) > chunk_size
            ):
                token_end -= 1
                char_end = offsets[token_end - 1][1]
                chunk_text = text[char_start:char_end].strip()
            if chunk_type == "image" or len(chunk_text) >= MIN_TEXT_CHUNK_CHARS:
                raw_chunks.append({
                    "text": chunk_text,
                    "page_start": page_number,
                    "page_end": page_number,
                    "paragraph_id": paragraph_id,
                    "chunk_type": chunk_type,
                    "char_start": page_offset + char_start,
                    "char_end": page_offset + char_end,
                    "chapter_index": chapter_index,
                    "chapter_title": chapter_title,
                })
            if token_end >= len(encoding.ids):
                break
            next_start = token_end - chunk_overlap
            # Defensive progress guard for non-default configurations.
            token_start = max(token_start + 1, next_start)

    for page in extraction.pages:
        page_source_text = page.text
        page_text = page_source_text.strip()
        leading_offset = len(page_source_text) - len(page_source_text.lstrip())
        if not page_text:
            continue
        chapter = chapter_for_page(chapters or [], page.page_number)
        chapter_index = chapter.chapter_index if chapter else None
        chapter_title = chapter.title if chapter else None

        if page.is_image:
            # OCR pages use the same token budget and overlap while retaining
            # their image type and offsets into the OCR text.
            append_text_chunks(
                page_text,
                page.page_number,
                f"{page.page_number}:img",
                page_offset=leading_offset,
                chunk_type="image",
                chapter_index=chapter_index,
                chapter_title=chapter_title,
            )
            continue

        paragraphs = _split_paragraphs(page_text)
        for group_text, group_start, paragraph_id, sentence_aware in _paragraph_groups(
            page_text, page.page_number, paragraphs
        ):
            append_text_chunks(
                group_text,
                page.page_number,
                paragraph_id,
                group_start,
                sentence_aware=sentence_aware,
                chapter_index=chapter_index,
                chapter_title=chapter_title,
            )

    # Fallback: if no chunks from page-level, chunk the full text
    if not raw_chunks and extraction.full_text.strip():
        text = extraction.full_text.strip()
        append_text_chunks(text, 1, "1:1")

    total = len(raw_chunks)
    return [
        DocumentChunk(
            chunk_index=idx,
            total_chunks=total,
            raw_content=c["text"],
            page_start=c["page_start"],
            page_end=c["page_end"],
            paragraph_id=c.get("paragraph_id"),
            chunk_type=c.get("chunk_type", "text"),
            char_start=c.get("char_start"),
            char_end=c.get("char_end"),
            file_name=file_name,
            title=title or file_name,
            stream=stream or "General",
            semester=semester or "General",
            section=section or "General",
            subject=subject or "General",
            module=module or "General",
            chapter_index=c.get("chapter_index"),
            chapter_title=c.get("chapter_title"),
        )
        for idx, c in enumerate(raw_chunks)
    ]
