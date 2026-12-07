#!/usr/bin/env python3
"""Exact answer-bearing chunk retrieval evaluation for the OpenStax benchmark.

Example (models must be cached locally; no database/API is used):
  HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 python benchmark/textbook_exact_v1/run_exact_retrieval.py \
    --model intfloat/e5-small-v2 --name e5-small-v2

E5 uses the required query:/passage: prefixes. Other models are unprefixed unless
--query-prefix/--passage-prefix are supplied. Every retrieval rank is over exact
chunk IDs; page proximity never receives credit.
"""
from __future__ import annotations
import argparse, hashlib, json, os, platform, statistics, sys, time, re
from collections import defaultdict
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent
CORPUS = HERE / "corpus_chunks.jsonl"
CASES = HERE / "cases.jsonl"


def norm(text: str) -> str:
    return re.sub(r'\s+', ' ', text).strip()

def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def pct(values: list[float], p: float) -> float | None:
    return float(np.percentile(values, p)) if values else None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="SentenceTransformers model ID or local directory")
    ap.add_argument("--name", default=None, help="Short result name")
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--batch-size", type=int, default=32)
    ap.add_argument("--query-prefix", default=None)
    ap.add_argument("--passage-prefix", default=None)
    ap.add_argument("--out-dir", type=Path, default=HERE / "results")
    ap.add_argument("--abstention-threshold", type=float, default=None,
                    help="Optional cosine threshold for descriptive unanswerable counts; not calibrated by default")
    args = ap.parse_args()
    if args.batch_size < 1:
        ap.error("--batch-size must be positive")

    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    from sentence_transformers import SentenceTransformer

    corpus = [json.loads(line) for line in CORPUS.read_text(encoding="utf-8").splitlines() if line.strip()]
    cases = [json.loads(line) for line in CASES.read_text(encoding="utf-8").splitlines() if line.strip()]
    if len({r["id"] for r in corpus}) != len(corpus):
        raise ValueError("Corpus chunk IDs are not unique")
    ids = [r["id"] for r in corpus]
    id_to_row = {cid: i for i, cid in enumerate(ids)}
    for case in cases:
        if case["answerable"] and not case["gold_chunk_ids"]:
            raise ValueError(f"Answerable case without a gold ID: {case['id']}")
        if not case["answerable"] and case["gold_chunk_ids"]:
            raise ValueError(f"Unanswerable case has gold IDs: {case['id']}")
        missing = set(case["gold_chunk_ids"]) - set(id_to_row)
        if missing:
            raise ValueError(f"Unknown gold IDs in {case['id']}: {sorted(missing)}")
        if case["answerable"] and case.get("gold_evidence_quote"):
            if not any(norm(case["gold_evidence_quote"]) in norm(corpus[id_to_row[g]]["text"]) for g in case["gold_chunk_ids"]):
                raise ValueError(f"Evidence quote is absent from all gold chunks: {case['id']}")

    model = SentenceTransformer(args.model, device=args.device, local_files_only=True)
    model_name = args.name or args.model.rstrip("/").split("/")[-1]
    default_query_prefix = "query: " if "e5" in args.model.lower() and args.query_prefix is None else (args.query_prefix or "")
    default_passage_prefix = "passage: " if "e5" in args.model.lower() and args.passage_prefix is None else (args.passage_prefix or "")
    passages = [default_passage_prefix + row["text"] for row in corpus]
    queries = [default_query_prefix + c["query"] for c in cases]

    t0 = time.perf_counter()
    pvec = model.encode(passages, batch_size=args.batch_size, convert_to_numpy=True,
                        normalize_embeddings=True, show_progress_bar=True)
    passage_seconds = time.perf_counter() - t0
    t0 = time.perf_counter()
    qvec = model.encode(queries, batch_size=args.batch_size, convert_to_numpy=True,
                        normalize_embeddings=True, show_progress_bar=True)
    query_total_seconds = time.perf_counter() - t0
    similarities = np.asarray(qvec, dtype=np.float32) @ np.asarray(pvec, dtype=np.float32).T

    answerable = [c for c in cases if c["answerable"]]
    unanswerable = [c for c in cases if not c["answerable"]]
    rankings = []
    per_ch = defaultdict(list)
    per_cat = defaultdict(list)
    reciprocal_ranks = []
    recalls = {k: [] for k in (1, 5, 10)}
    query_latencies = []
    for i, c in enumerate(cases):
        row_scores = similarities[i]
        order = np.argsort(-row_scores, kind="stable")
        ranked = [(ids[j], float(row_scores[j])) for j in order[:10]]
        gold = set(c["gold_chunk_ids"])
        first_rank = next((rank for rank, j in enumerate(order, start=1) if ids[j] in gold), None) if c["answerable"] else None
        entry = {
            "case_id": c["id"], "answerable": c["answerable"], "query": c["query"],
            "gold_chunk_ids": sorted(gold), "top10": ranked,
            "first_gold_rank": first_rank,
        }
        rankings.append(entry)
        if c["answerable"]:
            query_latencies.append(float("nan"))
            reciprocal_ranks.append(1.0 / first_rank if first_rank and first_rank <= 10 else 0.0)
            for k in recalls:
                top = {ids[j] for j in order[:k]}
                recalls[k].append(len(top & gold) / len(gold))
            per_ch[str(c["chapter"])].append(entry)
            per_cat[c["category"]].append(entry)

    def hit_rate(entries, k):
        if not entries: return None
        return sum(any(cid in {x[0] for x in e["top10"][:k]} for cid in e["gold_chunk_ids"]) for e in entries) / len(entries)

    neg_scores = [float(similarities[i].max()) for i, c in enumerate(cases) if not c["answerable"]]
    neg_top = [rankings[i]["top10"][0] for i, c in enumerate(cases) if not c["answerable"]]
    result = {
        "benchmark": "OpenStax University Physics Volume 1 exact-chunk retrieval v1",
        "model_name": model_name, "model": args.model, "device": args.device,
        "pooling": "SentenceTransformers model default", "similarity": "cosine (L2-normalized dot product)",
        "query_prefix": default_query_prefix, "passage_prefix": default_passage_prefix,
        "max_sequence_length": getattr(model, "max_seq_length", None), "batch_size": args.batch_size,
        "corpus_chunk_count": len(corpus), "case_count": len(cases),
        "answerable_case_count": len(answerable), "unanswerable_case_count": len(unanswerable),
        "metrics_answerable_only": {
            "exact_chunk_hit_at_1": hit_rate([r for r in rankings if r["answerable"]],1),
            "exact_chunk_hit_at_5": hit_rate([r for r in rankings if r["answerable"]],5),
            "exact_chunk_hit_at_10": hit_rate([r for r in rankings if r["answerable"]],10),
            "mrr_at_10": float(statistics.mean(reciprocal_ranks)) if reciprocal_ranks else None,
            "qrel_recall_at_1": float(statistics.mean(recalls[1])) if answerable else None,
            "qrel_recall_at_5": float(statistics.mean(recalls[5])) if answerable else None,
            "qrel_recall_at_10": float(statistics.mean(recalls[10])) if answerable else None,
            "definition": "A hit requires any exact gold chunk ID in top k; page, adjacent chunk, and same-topic matches are misses.",
        },
        "unanswerable_diagnostics": {
            "top1_cosine_mean": float(statistics.mean(neg_scores)) if neg_scores else None,
            "top1_cosine_median": float(statistics.median(neg_scores)) if neg_scores else None,
            "top1_cosine_p95": pct(neg_scores,95),
            "threshold": args.abstention_threshold,
            "top1_at_or_above_threshold": sum(s >= args.abstention_threshold for s in neg_scores) if args.abstention_threshold is not None else None,
            "note": "Similarity alone is not a calibrated abstention decision; threshold counts are descriptive only.",
        },
        "per_chapter_exact_hit_at_5": {ch: hit_rate(v,5) for ch,v in sorted(per_ch.items(),key=lambda x:int(x[0]))},
        "per_category_exact_hit_at_5": {cat: hit_rate(v,5) for cat,v in sorted(per_cat.items())},
        "timing_seconds": {
            "corpus_embedding_total": passage_seconds,
            "query_embedding_total_all_cases": query_total_seconds,
            "query_embedding_mean_per_case": query_total_seconds / max(1,len(cases)),
            "note": "These timings exclude model download, model load, application API, lexical retrieval, fusion, reranking, and generation; they are not service latency.",
        },
        "reproducibility": {
            "corpus_sha256": sha256(CORPUS), "cases_sha256": sha256(CASES),
            "python": sys.version.split()[0], "platform": platform.platform(),
            "numpy": np.__version__, "corpus_file": CORPUS.name, "cases_file": CASES.name,
        },
    }
    args.out_dir.mkdir(parents=True, exist_ok=True)
    out = args.out_dir / f"{model_name}.json"
    out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    rank_path = args.out_dir / f"{model_name}_rankings.jsonl"
    with rank_path.open("w", encoding="utf-8") as f:
        for item in rankings: f.write(json.dumps(item, ensure_ascii=False) + "\n")
    print(json.dumps(result, indent=2, ensure_ascii=False))
    print(f"Wrote {out} and {rank_path}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
