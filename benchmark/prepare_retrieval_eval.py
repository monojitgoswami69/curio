#!/usr/bin/env python3
"""Build a privacy-conscious manifest for the preliminary retrieval qrels.

Run from the repository root with the existing optimized-worker virtualenv:
  optimized-worker/.venv/bin/python benchmark/prepare_retrieval_eval.py

Only source-file/checksum and chunk metadata are written. Extracted passage text
is never copied to the generated artifact. No database or external API is used.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
DATASET = ROOT / "benchmark" / "datasets" / "retrieval_eval.json"
OUTPUT = ROOT / "benchmark" / "results" / "retrieval_corpus_manifest.json"

# The worker settings require DATABASE_URL even for local PDF processing. Use a
# deliberately invalid sentinel; this script never imports or calls worker.db.
os.environ["DATABASE_URL"] = "postgresql://benchmark.invalid/never_used"
os.environ["CHUNK_SIZE"] = "320"
os.environ["CHUNK_OVERLAP"] = "48"
os.environ["CHUNK_OVERLAP"] = "100"
os.environ["TESSERACT_LANGS"] = "eng"
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
sys.path.insert(0, str(ROOT / "optimized-worker"))


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


async def main() -> dict[str, Any]:
    from worker.pipeline import extract_document
    from worker.chunking import chunk_extracted_document
    from worker.config import get_settings

    dataset = json.loads(DATASET.read_text(encoding="utf-8"))
    settings = get_settings()
    source_names = sorted({
        item["document"]
        for query in dataset["queries"]
        for item in query["relevant_passages"]
    })
    source_entries: list[dict[str, Any]] = []
    chunk_counts: dict[str, int] = {}
    for name in source_names:
        path = ROOT / "test-material" / name
        source_bytes = path.read_bytes()
        extracted = await extract_document(name, source_bytes, "application/pdf")
        chunks = chunk_extracted_document(
            extraction=extracted,
            file_name=name,
            title=name,
            stream="benchmark",
            semester="1",
            section="A",
            subject="operating-systems",
            module="benchmark-fixture",
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
        )
        chunk_counts[name] = len(chunks)
        source_entries.append({
            "file": f"test-material/{name}",
            "file_size_bytes": len(source_bytes),
            "file_sha256": sha256(source_bytes),
            "page_count": len(extracted.pages),
            "extracted_character_count": len(extracted.full_text),
            "chunk_count": len(chunks),
            "chunks": [
                {
                    "id": f"{name}#{chunk.chunk_index}",
                    "chunk_index": chunk.chunk_index,
                    "page_start": chunk.page_start,
                    "page_end": chunk.page_end,
                    "character_count": len(chunk.raw_content),
                    "content_sha256": sha256(chunk.raw_content.encode("utf-8")),
                }
                for chunk in chunks
            ],
        })

    for query in dataset["queries"]:
        for passage in query["relevant_passages"]:
            count = chunk_counts.get(passage["document"])
            if count is None or not 0 <= int(passage["chunk_index"]) < count:
                raise ValueError(
                    f"Invalid qrel passage for query {query['id']}: "
                    f"{passage['document']}#{passage['chunk_index']} (chunk count={count})"
                )

    result = {
        "dataset_name": dataset["dataset_name"],
        "source_revision": "see environment.json git_commit",
        "chunking": {
            "implementation": "optimized-worker/worker/chunking.py",
            "chunk_size_tokens": settings.chunk_size,
            "overlap_tokens": settings.chunk_overlap,
            "tokenizer": settings.chunk_tokenizer,
            "chunk_id_format": "<filename>#<zero-based chunk_index>",
            "text_storage": "not included; source PDFs are re-extracted at runtime",
        },
        "query_count": len(dataset["queries"]),
        "qrel_count": sum(len(q["relevant_passages"]) for q in dataset["queries"]),
        "annotation_status": dataset["annotation_status"],
        "sources": source_entries,
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return result


if __name__ == "__main__":
    print(json.dumps(asyncio.run(main()), indent=2, ensure_ascii=False))
