#!/usr/bin/env python3
"""Encode the fixed textbook corpus and queries for the hybrid retrieval eval."""
import argparse, gzip, json, os, time
from pathlib import Path
import numpy as np

HERE = Path(__file__).resolve().parent

def read_jsonl(path):
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()]

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--name", required=True)
    p.add_argument("--batch-size", type=int, default=32)
    p.add_argument("--query-prefix", default=None)
    p.add_argument("--passage-prefix", default=None)
    args = p.parse_args()
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
    from sentence_transformers import SentenceTransformer
    corpus = read_jsonl(HERE / "corpus_chunks.jsonl")
    cases = read_jsonl(HERE / "cases.jsonl")
    model = SentenceTransformer(args.model, device="cpu", local_files_only=True)
    if "e5" in args.model.lower():
        qprefix = "query: " if args.query_prefix is None else args.query_prefix
        pprefix = "passage: " if args.passage_prefix is None else args.passage_prefix
    elif "bge" in args.model.lower():
        qprefix = "Represent this sentence for searching relevant passages: " if args.query_prefix is None else args.query_prefix
        pprefix = "" if args.passage_prefix is None else args.passage_prefix
    else:
        qprefix, pprefix = args.query_prefix or "", args.passage_prefix or ""
    t = time.perf_counter()
    pv = model.encode([pprefix + c["text"] for c in corpus], batch_size=args.batch_size,
                      convert_to_numpy=True, normalize_embeddings=True, show_progress_bar=True)
    corpus_seconds = time.perf_counter() - t
    t = time.perf_counter()
    qv = model.encode([qprefix + c["query"] for c in cases], batch_size=args.batch_size,
                      convert_to_numpy=True, normalize_embeddings=True, show_progress_bar=True)
    query_seconds = time.perf_counter() - t
    sim = np.asarray(qv, dtype=np.float32) @ np.asarray(pv, dtype=np.float32).T
    out = HERE / "results" / f"{args.name}_similarities.npz"
    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out, similarities=sim.astype(np.float32), corpus_ids=np.array([c["id"] for c in corpus]),
                         case_ids=np.array([c["id"] for c in cases]))
    payload = {"model_name": args.name, "query_prefix": qprefix, "passage_prefix": pprefix,
               "vectors": {r["id"]: pv[i].astype(float).tolist() for i, r in enumerate(corpus)},
               "queries": {r["id"]: qv[i].astype(float).tolist() for i, r in enumerate(cases)}}
    vector_out = HERE / "results" / f"{args.name}_vectors.json.gz"
    with gzip.open(vector_out, "wt", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))
    print(json.dumps({"model": args.model, "name": args.name, "query_prefix":qprefix,"passage_prefix":pprefix,"corpus_seconds": corpus_seconds,
                      "query_seconds": query_seconds, "shape": list(sim.shape), "output": str(out),
                      "vectors_output": str(vector_out)}))

if __name__ == "__main__":
    main()
