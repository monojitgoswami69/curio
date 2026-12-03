"""
Key-concept extraction — one Gemini call per ingested document produces a
glossary (term, definition, page) stored in document_concepts.

Best-effort: if GEMINI_API_KEY is missing or the call fails, ingestion
continues without concepts. The raw REST API is used (the worker deliberately
has no Google SDK dependency).
"""
from __future__ import annotations

import logging
import os
import re
from typing import Optional

import httpx

logger = logging.getLogger(__name__)

API_BASE = "https://generativelanguage.googleapis.com/v1beta/models"
TIMEOUT_S = 45.0
MAX_TEXT_CHARS = 12000
MAX_CONCEPTS = 15


def _api_key() -> Optional[str]:
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key or key.startswith("dummy") or key.startswith("your_"):
        return None
    return key


async def extract_concepts(
    full_text: str, file_name: str, model: Optional[str] = None
) -> list[dict]:
    """
    Returns [{term: str, definition: str, page: int|None}], possibly empty.
    Never raises — extraction is an enhancement, not a requirement.
    """
    key = _api_key()
    if not key:
        logger.info("GEMINI_API_KEY not set — skipping concept extraction")
        return []

    text = re.sub(r"\s+", " ", full_text or "").strip()
    if len(text) < 200:
        return []
    text = text[:MAX_TEXT_CHARS]

    model_name = model or os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite")
    prompt = f"""Extract the {MAX_CONCEPTS} most important key concepts/terms from this academic document ("{file_name}").
Return strict JSON: {{"concepts": [{{"term": "...", "definition": "...", "page": integer_or_null}}]}}
- term: the concept name as written in the document.
- definition: 1-2 sentence definition grounded in the document.
- page: the page number after the section marker where it appears, if identifiable, else null.

Document text (sections are marked "page N"):
{text}"""

    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
            resp = await client.post(
                f"{API_BASE}/{model_name}:generateContent?key={key}",
                json={
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {
                        "temperature": 0.2,
                        "maxOutputTokens": 2048,
                        "responseMimeType": "application/json",
                    },
                },
            )
        if resp.status_code != 200:
            logger.warning("Concept extraction HTTP %s: %s", resp.status_code, resp.text[:200])
            return []

        raw = resp.json()["candidates"][0]["content"]["parts"][0]["text"].strip()
        if raw.startswith("```"):
            raw = re.sub(r"^```(?:json)?\s*", "", raw).strip()
            raw = re.sub(r"```\s*$", "", raw).strip()
        data = __import__("json").loads(raw)
        items = data.get("concepts") if isinstance(data, dict) else data
        if not isinstance(items, list):
            return []

        out: list[dict] = []
        seen: set[str] = set()
        for item in items:
            term = str(item.get("term") or "").strip()
            if not term or term.lower() in seen:
                continue
            seen.add(term.lower())
            page = item.get("page")
            out.append(
                {
                    "term": term[:200],
                    "definition": str(item.get("definition") or "").strip() or None,
                    "page": int(page) if isinstance(page, (int, float)) and page > 0 else None,
                }
            )
            if len(out) >= MAX_CONCEPTS:
                break
        logger.info("Extracted %d concepts from %s", len(out), file_name)
        return out
    except Exception as e:
        logger.warning("Concept extraction failed (non-fatal): %s", e)
        return []
