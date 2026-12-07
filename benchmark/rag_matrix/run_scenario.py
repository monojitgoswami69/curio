#!/usr/bin/env python3
"""Build and evaluate one isolated E5 + Postgres/pgvector RAG configuration."""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import math
import random
import statistics
import time
from pathlib import Path
from typing import Any

import httpx
import psycopg

ROOT = Path(__file__).resolve().parents[2]
RESULT_DIR = Path(__file__).parent / "results"
VECTOR_LIMIT, KEYWORD_LIMIT, RRF_K, TOP_K = 25, 15, 60.0, 10


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    with path.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def stats(values: list[float]) -> dict[str, float | int | None]:
    if not values:
        return {"n": 0, "mean": None, "median": None, "p50": None, "p95": None, "min": None, "max": None}
    ordered = sorted(values)
    def rank(p: float) -> float:
        return ordered[max(0, math.ceil(p * len(ordered)) - 1)]
    return {"n": len(values), "mean": round(statistics.mean(values), 4),
            "median": round(statistics.median(values), 4), "p50": round(rank(.5), 4),
            "p95": round(rank(.95), 4), "min": round(min(values), 4), "max": round(max(values), 4)}


def connect(port: int, host: str = "127.0.0.1") -> psycopg.Connection:
    deadline = time.monotonic() + 90
    last_error = None
    while time.monotonic() < deadline:
        try:
            return psycopg.connect(host=host, port=port, dbname="ragbench",
                                   user="bench", password="bench-only", connect_timeout=2)
        except Exception as exc:  # service readiness retry
            last_error = exc
            time.sleep(.5)
    raise RuntimeError(f"Postgres did not become ready on port {port}: {last_error}")


def embed_batch(client: httpx.Client, base: str, texts: list[str], is_query: bool) -> tuple[list[list[float]], float, float]:
    response = client.post(f"{base}/embed/batch", json={"texts": texts, "is_query": is_query}, timeout=180)
    response.raise_for_status()
    body = response.json()
    return body["embeddings"], float(body.get("latency_ms", 0)), float(response.elapsed.total_seconds() * 1000)


def embed_query(client: httpx.Client, base: str, text: str) -> tuple[list[float], float]:
    response = client.post(f"{base}/embed", json={"text": text, "is_query": True}, timeout=60)
    response.raise_for_status()
    body = response.json()
    return body["embedding"], float(response.elapsed.total_seconds() * 1000)


def ensure_schema(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute("CREATE EXTENSION IF NOT EXISTS vector")
        cur.execute("""
            CREATE TABLE IF NOT EXISTS synthetic_chunks (
                id TEXT PRIMARY KEY, document_id TEXT NOT NULL, content TEXT NOT NULL,
                stream TEXT NOT NULL, semester INTEGER NOT NULL, section TEXT NOT NULL,
                subject TEXT NOT NULL, module TEXT NOT NULL, kind TEXT NOT NULL,
                embedding vector(384) NOT NULL,
                search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED
            )
        """)
        cur.execute("CREATE INDEX IF NOT EXISTS synthetic_chunks_vector_hnsw ON synthetic_chunks USING hnsw (embedding vector_cosine_ops) WITH (m=16, ef_construction=64)")
        cur.execute("CREATE INDEX IF NOT EXISTS synthetic_chunks_search_gin ON synthetic_chunks USING gin (search_vector)")
        cur.execute("CREATE INDEX IF NOT EXISTS synthetic_chunks_scope_idx ON synthetic_chunks (stream, semester, section, subject)")
    conn.commit()


def ingest(conn: psycopg.Connection, api: str, records: list[dict[str, Any]], client: httpx.Client) -> dict[str, Any]:
    total_start = time.perf_counter()
    embed_http, embed_model, insert_seconds = [], [], []
    with conn.cursor() as cur:
        cur.execute("TRUNCATE synthetic_chunks")
    conn.commit()
    batch_size = 64
    for offset in range(0, len(records), batch_size):
        batch = records[offset:offset + batch_size]
        vectors, model_ms, wall_ms = embed_batch(client, api, [r["text"] for r in batch], False)
        embed_model.append(model_ms)
        embed_http.append(wall_ms)
        start = time.perf_counter()
        rows = [(r["id"], r["document_id"], r["text"], r["stream"], r["semester"], r["section"],
                 r["subject"], r["module"], r["kind"], "[" + ",".join(f"{x:.8f}" for x in v) + "]")
                for r, v in zip(batch, vectors)]
        with conn.cursor() as cur:
            cur.executemany("""
                INSERT INTO synthetic_chunks
                (id, document_id, content, stream, semester, section, subject, module, kind, embedding)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::vector)
            """, rows)
        conn.commit()
        insert_seconds.append(time.perf_counter() - start)
        if (offset // batch_size + 1) % 25 == 0 or offset + batch_size >= len(records):
            print(f"ingest {min(offset + batch_size, len(records))}/{len(records)} chunks", flush=True)
    start = time.perf_counter()
    with conn.cursor() as cur:
        cur.execute("ANALYZE synthetic_chunks")
    conn.commit()
    analyze_s = time.perf_counter() - start
    elapsed = time.perf_counter() - total_start
    return {"records": len(records), "batch_size": batch_size,
            "embedding_model_reported_ms_sum": round(sum(embed_model), 3),
            "embedding_http_wall_ms_sum": round(sum(embed_http), 3),
            "database_insert_wall_s_sum": round(sum(insert_seconds), 4), "analyze_s": round(analyze_s, 4),
            "total_s": round(elapsed, 4), "chunks_per_s_total": round(len(records) / elapsed, 3),
            "model_encode_ms_per_batch": stats(embed_model), "http_ms_per_batch": stats(embed_http)}


def retrieve(conn: psycopg.Connection, query_vector: list[float], query_text: str,
             scope: dict[str, Any]) -> tuple[list[dict[str, Any]], float]:
    vector_text = "[" + ",".join(f"{x:.8f}" for x in query_vector) + "]"
    started = time.perf_counter()
    sql = """
        WITH vector_search AS (
            SELECT id, ROW_NUMBER() OVER (ORDER BY embedding <=> %s::vector) AS v_rank,
                   (1 - (embedding <=> %s::vector)) AS similarity
            FROM synthetic_chunks
            WHERE stream = %s AND semester = %s AND section = %s AND subject = %s
            ORDER BY embedding <=> %s::vector LIMIT 25
        ), text_search AS (
            SELECT id, ROW_NUMBER() OVER (ORDER BY ts_rank_cd(search_vector, plainto_tsquery('simple', %s)) DESC) AS t_rank,
                   ts_rank_cd(search_vector, plainto_tsquery('simple', %s)) AS text_score
            FROM synthetic_chunks
            WHERE stream = %s AND semester = %s AND section = %s AND subject = %s
              AND search_vector @@ plainto_tsquery('simple', %s)
            ORDER BY ts_rank_cd(search_vector, plainto_tsquery('simple', %s)) DESC LIMIT 15
        )
        SELECT c.id, c.content, v.v_rank, v.similarity, t.t_rank, t.text_score
        FROM synthetic_chunks c
        LEFT JOIN vector_search v ON v.id = c.id
        LEFT JOIN text_search t ON t.id = c.id
        WHERE v.id IS NOT NULL OR t.id IS NOT NULL
    """
    params = (vector_text, vector_text, scope["stream"], scope["semester"], scope["section"], scope["subject"],
              vector_text, query_text, query_text, scope["stream"], scope["semester"], scope["section"],
              scope["subject"], query_text, query_text)
    with conn.cursor() as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
    candidates = []
    for chunk_id, content, v_rank, similarity, t_rank, text_score in rows:
        rrf = (1 / (RRF_K + int(v_rank)) if v_rank is not None else 0) + (1 / (RRF_K + int(t_rank)) if t_rank is not None else 0)
        candidates.append({"id": chunk_id, "text": content, "v_rank": int(v_rank) if v_rank else None,
                           "t_rank": int(t_rank) if t_rank else None, "rrf": rrf})
    candidates.sort(key=lambda x: (-x["rrf"], x["v_rank"] or 10**6))
    return candidates, (time.perf_counter() - started) * 1000


def rank_metrics(records: list[dict[str, Any]]) -> dict[str, Any]:
    answerable = [r for r in records if r["gold_ids"]]
    grouped: dict[str, list[dict[str, Any]]] = {}
    for row in answerable:
        grouped.setdefault(row["scenario"], []).append(row)
    def score(rows: list[dict[str, Any]]) -> dict[str, Any]:
        out: dict[str, Any] = {"queries": len(rows)}
        for k in (1, 5, 10):
            out[f"hit_rate_at_{k}"] = round(sum(any(x in r["gold_ids"] for x in r["ranked_ids"][:k]) for r in rows) / len(rows), 5) if rows else None
            out[f"recall_at_{k}"] = round(statistics.mean(
                sum(x in r["gold_ids"] for x in r["ranked_ids"][:k]) / len(r["gold_ids"]) for r in rows
            ), 5) if rows else None
        out["candidate_recall_at_40"] = round(statistics.mean(
            sum(x in r["gold_ids"] for x in r["candidate_ids"][:40]) / len(r["gold_ids"]) for r in rows
        ), 5) if rows else None
        reciprocal, ndcg = [], []
        for r in rows:
            ranks = [i + 1 for i, x in enumerate(r["ranked_ids"][:10]) if x in r["gold_ids"]]
            rank = ranks[0] if ranks else None
            reciprocal.append(1 / rank if rank else 0)
            dcg = sum(1 / math.log2(position + 1) for position in ranks)
            ideal_count = min(len(r["gold_ids"]), 10)
            idcg = sum(1 / math.log2(position + 1) for position in range(1, ideal_count + 1))
            ndcg.append(dcg / idcg if idcg else 0)
        out["mrr_at_10"] = round(statistics.mean(reciprocal), 5) if reciprocal else None
        out["ndcg_at_10"] = round(statistics.mean(ndcg), 5) if ndcg else None
        return out
    return {"all_answerable": score(answerable), "by_scenario": {k: score(v) for k, v in sorted(grouped.items())}}


def stratified_questions(questions: list[dict[str, Any]], limit: int, seed: int) -> list[dict[str, Any]]:
    buckets: dict[str, list[dict[str, Any]]] = {}
    for question in questions:
        buckets.setdefault(question["scenario"], []).append(question)
    rng = random.Random(seed)
    labels = sorted(buckets)
    base, remainder = divmod(limit, len(labels))
    sampled = []
    for i, label in enumerate(labels):
        pool = list(buckets[label])
        rng.shuffle(pool)
        take = min(len(pool), base + (1 if i < remainder else 0))
        sampled.extend(pool[:take])
    rng.shuffle(sampled)
    return sampled


def evaluate(conn: psycopg.Connection, api: str, questions: list[dict[str, Any]], client: httpx.Client,
             use_reranker: bool) -> dict[str, Any]:
    rows, embed_ms, db_ms, rerank_ms, total_ms = [], [], [], [], []
    for query_index, q in enumerate(questions, start=1):
        t0 = time.perf_counter()
        vec, wall_embed = embed_query(client, api, q["query"])
        candidates, wall_db = retrieve(conn, vec, q["query"], q["scope"])
        rerank_wall, score = 0.0, None
        if use_reranker and candidates:
            start = time.perf_counter()
            res = client.post(f"{api}/rerank", json={"query": q["query"],
                            "documents": [x["text"] for x in candidates], "top_k": TOP_K}, timeout=60)
            res.raise_for_status()
            body = res.json()
            rerank_wall = (time.perf_counter() - start) * 1000
            ranked = [candidates[int(x["index"])] for x in body.get("results", [])]
            if ranked:
                score = float(body.get("results", [{}])[0].get("score"))
        else:
            ranked = candidates[:TOP_K]
        end_to_end = (time.perf_counter() - t0) * 1000
        embed_ms.append(wall_embed); db_ms.append(wall_db); rerank_ms.append(rerank_wall); total_ms.append(end_to_end)
        rows.append({"id": q["id"], "scenario": q["scenario"], "gold_ids": q["gold_ids"],
                     "candidate_ids": [x["id"] for x in candidates], "ranked_ids": [x["id"] for x in ranked],
                     "candidate_count": len(candidates), "top_score": score,
                     "embedding_http_ms": round(wall_embed, 4), "database_ms": round(wall_db, 4),
                     "reranker_http_ms": round(rerank_wall, 4), "end_to_end_ms": round(end_to_end, 4)})
        if query_index % 100 == 0 or query_index == len(questions):
            print(f"queries {query_index}/{len(questions)}", flush=True)
    # Repeat the first 100 unique questions to measure warm query-vector cache behavior.
    repeated = []
    for q in questions[:min(100, len(questions))]:
        start = time.perf_counter()
        response = client.post(f"{api}/embed", json={"text": q["query"], "is_query": True}, timeout=60)
        response.raise_for_status()
        repeated.append((time.perf_counter() - start) * 1000)
    unsupported = [r for r in rows if r["scenario"] == "unsupported"]
    top_scores = [r["top_score"] for r in unsupported if r["top_score"] is not None]
    return {"question_count": len(rows), "answerable_count": sum(bool(r["gold_ids"]) for r in rows),
            "unsupported_count": len(unsupported), "quality": rank_metrics(rows),
            "latency_ms": {"query_embedding_http": stats(embed_ms), "postgres_hybrid_search": stats(db_ms),
                           "reranker_http": stats(rerank_ms) if use_reranker else None,
                           "end_to_end_retrieval": stats(total_ms), "repeated_embedding_cache_hit": stats(repeated)},
            "unsupported_reranker_scores": stats([float(x) for x in top_scores]),
            "unsupported_above_app_threshold_minus_3": sum(x >= -3 for x in top_scores) if top_scores else None,
            "query_observations": rows}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", required=True, choices=["current_rerank", "small_rerank", "current_no_rerank", "small_no_rerank"])
    ap.add_argument("--api-url", required=True)
    ap.add_argument("--db-port", required=True, type=int)
    ap.add_argument("--db-host", default="127.0.0.1", help="Database host; set to host.docker.internal when running the harness in Docker")
    ap.add_argument("--data-dir", type=Path, default=Path(__file__).parent / "data")
    ap.add_argument("--output", type=Path)
    ap.add_argument("--query-limit", type=int, help="Deterministically sample an equal count from each scenario")
    ap.add_argument("--smoke", action="store_true", help="Use a tiny deterministic subset to validate wiring")
    args = ap.parse_args()
    chunks = read_jsonl(args.data_dir / "chunks.jsonl")
    questions = read_jsonl(args.data_dir / "queries.jsonl")
    full_question_count = len(questions)
    if args.query_limit:
        questions = stratified_questions(questions, args.query_limit, seed=20261205)
    if args.smoke:
        seed_question = next(q for q in questions if q["gold_ids"])
        smoke_scope = seed_question["scope"]
        chunks = [r for r in chunks if all(r[k] == v for k, v in smoke_scope.items())]
        questions = [q for q in questions if q["gold_ids"] and q["scope"] == smoke_scope][:12]
    use_reranker = args.scenario.endswith("rerank") and not args.scenario.endswith("no_rerank")
    client = httpx.Client()
    health = client.get(args.api_url.rstrip("/") + "/health", timeout=15).json()
    if health.get("status") != "ready":
        raise RuntimeError(f"Embedding service is not ready: {health}")
    connection = connect(args.db_port, args.db_host)
    with connection:
        ensure_schema(connection)
        ingestion = ingest(connection, args.api_url.rstrip("/"), chunks, client)
        evaluation = evaluate(connection, args.api_url.rstrip("/"), questions, client, use_reranker)
    output = args.output or RESULT_DIR / (f"smoke_{args.scenario}.json" if args.smoke else f"{args.scenario}.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    result = {"scenario": args.scenario, "timestamp_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
              "revision": None, "embedding_model": health.get("model"), "embedding_dimensions": health.get("dim"),
              "reranker_enabled": health.get("reranker_ready"), "reranker_model": health.get("reranker_model"),
              "container_service_reported_startup_s": health.get("uptime_s"),
              "benchmark_parameters": {"vector_limit": VECTOR_LIMIT, "keyword_limit": KEYWORD_LIMIT,
                                       "rrf_k": RRF_K, "top_k": TOP_K, "seed": 20261205,
                                       "database": "isolated pgvector/pg16, in-memory tmpfs, HNSW + PostgreSQL simple FTS",
                                       "service_execution": "independent native Docker container, Linux arm64, CPU-limited to 2 cores",
                                       "smoke_subset": args.smoke,
                                       "application_code_modified": False},
              "corpus": {"chunks": len(chunks), "generated_questions": full_question_count,
                         "evaluated_questions": len(questions),
                         "sha256_chunks": hashlib.sha256((args.data_dir / "chunks.jsonl").read_bytes()).hexdigest(),
                         "sha256_queries": hashlib.sha256((args.data_dir / "queries.jsonl").read_bytes()).hexdigest()},
              "ingestion": ingestion, "evaluation": evaluation}
    output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"scenario": args.scenario, "embedding_model": result["embedding_model"],
                      "reranker_enabled": result["reranker_enabled"], "chunks": len(chunks),
                      "questions": len(questions), "ingestion_s": ingestion["total_s"],
                      "quality": evaluation["quality"]["all_answerable"],
                      "latency_ms": evaluation["latency_ms"]["end_to_end_retrieval"], "output": str(output)}))
    connection.close(); client.close()


if __name__ == "__main__":
    main()
