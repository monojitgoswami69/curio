"""Evaluate chapter detection and optional selected-chapter retrieval scope.

Run from the repository root:
  python3 benchmark/textbook_exact_v1/chapter_structure/benchmark.py

Uses the existing OpenStax corpus and stored E5-small-v2 similarity matrix; it
does not download the source book or re-embed the 2,470 chunks.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "optimized-worker"))

from worker.chapters import chapter_for_page, detect_chapters  # noqa: E402
from worker.pipeline import ExtractedPage  # noqa: E402


BENCH = ROOT / "benchmark/textbook_exact_v1"
RESULTS = BENCH / "results"
OUT = BENCH / "chapter_structure"


def _jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def _rate(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 6) if values else None


def _retrieval_metrics(rows: list[dict], score_matrix: np.ndarray, case_ids: list[str], corpus_ids: np.ndarray,
                       predicted_chapter: list[int | None], scoped: bool) -> dict:
    case_row = {case_id: i for i, case_id in enumerate(case_ids)}
    corpus_row = {int(chunk_id): i for i, chunk_id in enumerate(corpus_ids)}
    answerable = [row for row in rows if row.get("answerable") and row.get("gold_chunk_ids")]
    metrics: dict[str, float | int | None] = {"cases": len(answerable), "chapter_scoped_cases": 0}
    for k in (1, 5, 10, 15):
        hits: list[float] = []
        recall: list[float] = []
        reciprocal: list[float] = []
        for case in answerable:
            row_index = case_row[case["id"]]
            allowed = np.arange(len(corpus_ids))
            chapter = case.get("chapter")
            if scoped and chapter is not None:
                allowed = np.flatnonzero(np.asarray(predicted_chapter) == int(chapter))
                metrics["chapter_scoped_cases"] += int(k == 1)
            ranking = allowed[np.argsort(-score_matrix[row_index, allowed], kind="stable")]
            gold = {int(value) for value in case["gold_chunk_ids"]}
            ranked_gold = [rank for rank, index in enumerate(ranking, 1) if int(corpus_ids[index]) in gold]
            found = set(int(corpus_ids[index]) for index in ranking[:k]) & gold
            hits.append(float(bool(found)))
            recall.append(len(found) / len(gold))
            reciprocal.append(1.0 / ranked_gold[0] if ranked_gold and ranked_gold[0] <= k else 0.0)
        metrics[f"exact_hit@{k}"] = _rate(hits)
        metrics[f"gold_recall@{k}"] = _rate(recall)
        metrics[f"mrr@{k}"] = _rate(reciprocal)
    return metrics


def main() -> None:
    corpus = _jsonl(BENCH / "corpus_chunks.jsonl")
    cases = _jsonl(BENCH / "cases.jsonl")
    artifact = np.load(RESULTS / "e5-small-v2_similarities.npz")
    similarities = artifact["similarities"]
    corpus_ids = artifact["corpus_ids"]
    case_ids = artifact["case_ids"].tolist()

    # Reconstruct one page sample from its first stored chunk. The detector gets
    # only text and page numbers; the gold chapter labels stay out of detection.
    pages_by_number: dict[int, str] = {}
    for chunk in corpus:
        pages_by_number.setdefault(int(chunk["page"]), str(chunk["text"]))
    pages = [ExtractedPage(page_number=number, text=text) for number, text in sorted(pages_by_number.items())]
    chapters = detect_chapters(pages, page_count=max(pages_by_number))

    predicted: list[int | None] = []
    assignment_correct: list[float] = []
    for chunk in corpus:
        chapter = chapter_for_page(chapters, int(chunk["page"]))
        predicted_index = chapter.chapter_index if chapter else None
        predicted.append(predicted_index)
        label = chunk.get("chapter")
        gold_index = int(label) if str(label).isdigit() else None
        # Front matter is intentionally left unassigned.
        assignment_correct.append(float(predicted_index == gold_index))

    gold_starts: dict[int, int] = {}
    for chunk in corpus:
        label = chunk.get("chapter")
        if str(label).isdigit():
            chapter = int(label)
            gold_starts[chapter] = min(gold_starts.get(chapter, int(chunk["page"])), int(chunk["page"]))
    predicted_starts = [chapter.start_page for chapter in chapters]
    exact_start_matches = sum(gold_starts.get(chapter.chapter_index) == chapter.start_page for chapter in chapters)

    result = {
        "book": "OpenStax University Physics Volume 1",
        "corpus_chunks": len(corpus),
        "benchmark_cases": len(cases),
        "answerable_cases": sum(bool(case.get("answerable")) for case in cases),
        "chapter_detection": {
            "detected_chapters": len(chapters),
            "gold_chapters": len(gold_starts),
            "exact_start_page_matches": exact_start_matches,
            "boundary_precision": round(exact_start_matches / len(chapters), 6) if chapters else 0,
            "boundary_recall": round(exact_start_matches / len(gold_starts), 6) if gold_starts else 0,
            "chunk_assignment_accuracy_including_frontmatter": _rate(assignment_correct),
            "gold_start_pages": {str(key): value for key, value in sorted(gold_starts.items())},
            "predicted_chapters": [
                {"chapter_index": c.chapter_index, "title": c.title, "start_page": c.start_page,
                 "end_page": c.end_page, "detection_method": c.detection_method}
                for c in chapters
            ],
        },
        "retrieval": {
            "baseline_unscoped": _retrieval_metrics(cases, similarities, case_ids, corpus_ids, predicted, False),
            "selected_chapter_scoped": _retrieval_metrics(cases, similarities, case_ids, corpus_ids, predicted, True),
            "scope_note": "The case chapter field represents a learner explicitly selecting that chapter; no query-topic classifier is evaluated.",
        },
        "limitations": [
            "The original PDF was not available in the workspace; this reuses the persisted 2,470-chunk corpus derived from that same book.",
            "The stored E5 similarity matrix is reused, so this isolates candidate-scope effects and does not measure ingestion time or OCR/bookmark extraction latency.",
            "Exact retrieval uses the benchmark's existing exact gold chunk IDs; chapter filtering is evaluated only for cases with a labeled chapter.",
        ],
    }
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "results.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps({
        "chapter_detection": result["chapter_detection"],
        "retrieval": result["retrieval"],
    }, indent=2))


if __name__ == "__main__":
    main()
