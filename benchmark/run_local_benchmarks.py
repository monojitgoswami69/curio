#!/usr/bin/env python3
"""Reproducible local E5 embedding + ingestion benchmark.

Uses the existing ignored optimized-worker virtualenv and model cache, starts
only the repository's FastAPI embedding app on an ephemeral loopback port, and
never connects to PostgreSQL, object storage, or a paid API. Set
HF_HUB_OFFLINE=1 before importing model code to prevent model downloads.

Run from the repository root:
  optimized-worker/.venv/bin/python benchmark/run_local_benchmarks.py
"""
from __future__ import annotations

import asyncio
import datetime as dt
import importlib.metadata as metadata
import json
import math
import os
import platform
import socket
import statistics
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "benchmark" / "results"
RESULTS.mkdir(parents=True, exist_ok=True)

# Force local-cache-only operation. No credentials are read or printed.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["EMBEDDING_MODEL"] = "intfloat/multilingual-e5-small"
os.environ["EMBEDDING_DIM"] = "384"
os.environ["EMBEDDING_BATCH_SIZE"] = "32"
os.environ["EMBEDDING_CACHE_MAX_SIZE"] = "2000"
os.environ["RERANKER_ENABLED"] = "false"
os.environ["TESSERACT_LANGS"] = "eng"
os.environ["OCR_MIN_TEXT_CHARS"] = "20"
os.environ["OCR_MAX_PAGES"] = "50"
os.environ["CHUNK_SIZE"] = "320"
os.environ["CHUNK_OVERLAP"] = "48"
os.environ["CHUNK_OVERLAP"] = "100"
os.environ["DATABASE_URL"] = "postgresql://benchmark.invalid/never_used"

sys.path.insert(0, str(ROOT / "benchmark" / "legacy_embedding_service"))
sys.path.insert(0, str(ROOT / "optimized-worker"))


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def run_output(args: list[str]) -> str | None:
    try:
        return subprocess.run(args, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        return None


def current_rss_mb() -> float | None:
    try:
        import psutil  # type: ignore
        return psutil.Process().memory_info().rss / (1024 * 1024)
    except Exception:
        raw = run_output(["ps", "-o", "rss=", "-p", str(os.getpid())])
        try:
            return int(raw) / 1024 if raw else None
        except ValueError:
            return None


def percentiles(values: list[float]) -> dict[str, float | int | None]:
    if not values:
        return {"n": 0, "p50": None, "p95": None, "mean": None, "min": None, "max": None}
    ordered = sorted(values)
    p95_index = max(0, math.ceil(0.95 * len(ordered)) - 1)
    p50_index = max(0, math.ceil(0.50 * len(ordered)) - 1)
    return {
        "n": len(values),
        "p50": round(ordered[p50_index], 4),
        "p95": round(ordered[p95_index], 4),
        "mean": round(statistics.mean(values), 4),
        "min": round(min(values), 4),
        "max": round(max(values), 4),
    }


def http_json(url: str, payload: dict[str, Any] | None = None) -> tuple[dict[str, Any], float]:
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {} if payload is None else {"Content-Type": "application/json"}
    request = urllib.request.Request(url, data=data, headers=headers)
    start = time.perf_counter()
    with urllib.request.urlopen(request, timeout=90) as response:
        body = json.loads(response.read().decode("utf-8"))
    return body, (time.perf_counter() - start) * 1000


def environment_snapshot() -> dict[str, Any]:
    try:
        import torch
        torch_info = {
            "version": torch.__version__,
            "mps_built": bool(torch.backends.mps.is_built()),
            "mps_available": bool(torch.backends.mps.is_available()),
            "cuda_available": bool(torch.cuda.is_available()),
        }
    except Exception as exc:
        torch_info = {"error": type(exc).__name__}
    packages = {}
    for name in ["sentence-transformers", "torch", "numpy", "fastapi", "uvicorn", "PyMuPDF", "Pillow", "pytesseract", "psycopg", "httpx", "pydantic-settings", "mammoth", "python-pptx"]:
        try:
            packages[name] = metadata.version(name)
        except metadata.PackageNotFoundError:
            packages[name] = None
    node_packages: dict[str, str | None] = {}
    try:
        npm_tree = subprocess.run(
            ["npm", "ls", "--depth=0", "--json"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        dependencies = json.loads(npm_tree.stdout or "{}").get("dependencies", {})
        for name in ["next", "react", "react-dom", "typescript", "drizzle-orm", "pg", "@google/generative-ai", "@neondatabase/serverless"]:
            node_packages[name] = dependencies.get(name, {}).get("version")
    except Exception:
        node_packages = {"error": None}
    try:
        git_hash = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    except Exception:
        git_hash = None
    return {
        "timestamp_utc": utc_now(),
        "git_commit": git_hash,
        "os": platform.platform(),
        "architecture": platform.machine(),
        "processor": run_output(["sysctl", "-n", "machdep.cpu.brand_string"]) or platform.processor(),
        "physical_memory_bytes": int(run_output(["sysctl", "-n", "hw.memsize"]) or 0) or None,
        "python": sys.version,
        "node": run_output(["node", "--version"]),
        "npm": run_output(["npm", "--version"]),
        "torch_backend_capabilities": torch_info,
        "packages": packages,
        "node_packages": node_packages,
        "execution": "native Python venv; in-process Uvicorn on loopback; Docker not used",
        "network_policy": "Hugging Face offline mode forced; no external API calls",
    }


def start_service() -> tuple[Any, threading.Thread, int, float, float | None]:
    import uvicorn
    import app.main as service_main

    rss_before = current_rss_mb()
    load_start = time.perf_counter()
    config = uvicorn.Config(service_main.app, host="127.0.0.1", port=0, log_level="error", access_log=False)
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, name="benchmark-uvicorn", daemon=True)
    thread.start()
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        if server.started and server.servers:
            sockets = server.servers[0].sockets
            if sockets:
                port = int(sockets[0].getsockname()[1])
                try:
                    health, _ = http_json(f"http://127.0.0.1:{port}/health")
                    if health.get("status") == "ready":
                        startup_ms = (time.perf_counter() - load_start) * 1000
                        return server, thread, port, startup_ms, rss_before
                except Exception:
                    pass
        if not thread.is_alive():
            raise RuntimeError("Uvicorn exited before the embedding service became ready")
        time.sleep(0.1)
    server.should_exit = True
    thread.join(timeout=5)
    raise TimeoutError("Embedding service did not become ready within 180 seconds")


def benchmark_embeddings(base_url: str) -> dict[str, Any]:
    import app.model as embedding_model
    import app.config as embedding_config

    info = embedding_model.get_model_info()
    rss_after_models = current_rss_mb()
    health, _ = http_json(f"{base_url}/health")
    before_cache, _ = http_json(f"{base_url}/metrics")

    # 50 distinct query texts: model is warm, but each cache key is a miss.
    uncached_wall: list[float] = []
    uncached_model: list[float] = []
    uncached_observations: list[dict[str, Any]] = []
    for i in range(50):
        response, wall_ms = http_json(
            f"{base_url}/embed",
            {"text": f"Benchmark unique query {i:03d}: operating system services and process scheduling.", "is_query": True},
        )
        model_ms = float(response.get("latency_ms", 0.0))
        uncached_wall.append(wall_ms)
        uncached_model.append(model_ms)
        uncached_observations.append({
            "sample": i + 1,
            "cache_key": f"unique-{i + 1:03d}",
            "cached": bool(response.get("cached")),
            "service_model_latency_ms": model_ms,
            "http_wall_latency_ms": round(wall_ms, 4),
        })

    # Prime a separate key, then measure 50 cache hits. Kept separate above.
    repeated = "Benchmark cache-hit query: explain the purpose of an operating system."
    prime, _ = http_json(f"{base_url}/embed", {"text": repeated, "is_query": True})
    cached_wall: list[float] = []
    cached_observations: list[dict[str, Any]] = []
    for i in range(50):
        response, wall_ms = http_json(f"{base_url}/embed", {"text": repeated, "is_query": True})
        if not response.get("cached"):
            raise AssertionError("Expected repeated query to be served from the embedding cache")
        cached_wall.append(wall_ms)
        cached_observations.append({
            "sample": i + 1,
            "cache_key": "repeated-cache-hit",
            "cached": True,
            "service_model_latency_ms": float(response.get("latency_ms", 0.0)),
            "http_wall_latency_ms": round(wall_ms, 4),
        })

    batches: list[dict[str, Any]] = []
    for batch_size in [1, 8, 16, 32, 64, 128]:
        texts = [f"Passage batch={batch_size}, item={i}: academic retrieval benchmark." for i in range(batch_size)]
        latencies: list[float] = []
        server_latencies: list[float] = []
        observations: list[dict[str, Any]] = []
        total_items = 0
        total_seconds = 0.0
        for repetition in range(5):
            response, wall_ms = http_json(f"{base_url}/embed/batch", {"texts": texts, "is_query": False})
            if response.get("count") != batch_size:
                raise AssertionError(f"Batch response count mismatch for size {batch_size}")
            server_ms = float(response.get("latency_ms", 0.0))
            latencies.append(wall_ms)
            server_latencies.append(server_ms)
            total_items += batch_size
            total_seconds += wall_ms / 1000
            observations.append({
                "repetition": repetition + 1,
                "count": batch_size,
                "http_wall_latency_ms": round(wall_ms, 4),
                "service_model_latency_ms": server_ms,
                "throughput_texts_per_s": round(batch_size / (wall_ms / 1000), 3) if wall_ms else None,
            })
        batches.append({
            "batch_size": batch_size,
            "request_latency_ms": percentiles(latencies),
            "service_model_latency_ms": percentiles(server_latencies),
            "throughput_per_request_texts_per_s": percentiles([float(o["throughput_texts_per_s"]) for o in observations]),
            "observations": observations,
            "total_texts": total_items,
            "elapsed_s": round(total_seconds, 6),
            "aggregate_throughput_texts_per_s": round(total_items / total_seconds, 3) if total_seconds else None,
            "repetitions": len(latencies),
        })

    after_cache, _ = http_json(f"{base_url}/metrics")
    return {
        "status": "measured",
        "model": info.get("model_name"),
        "dimensions": info.get("dim"),
        "device": str(getattr(embedding_model._model, "device", "unknown")),
        "configured_batch_size": embedding_config.Settings().batch_size,
        "reranker_enabled": health.get("reranker_ready"),
        "model_load_time_s_from_service_model_info": info.get("load_time_s"),
        "service_startup_to_ready_ms": None,
        "memory_rss_before_service_start_mb": None,
        "memory_rss_after_model_load_and_startup_warmup_mb": rss_after_models,
        "memory_method": "current process RSS (psutil if installed; otherwise macOS ps output)",
        "uncached_query_model_latency_ms": percentiles(uncached_model),
        "uncached_query_wall_latency_ms": percentiles(uncached_wall),
        "uncached_query_observations": uncached_observations,
        "cached_query_wall_latency_ms": percentiles(cached_wall),
        "cached_query_observations": cached_observations,
        "approx_http_overhead_uncached_ms": percentiles([w - m for w, m in zip(uncached_wall, uncached_model)]),
        "cache_before": before_cache,
        "cache_after": after_cache,
        "cache_prime_response_cached": bool(prime.get("cached")),
        "batch_results": batches,
        "limitations": [
            "A fresh service process loaded model weights from the existing local Hugging Face cache; this is a cold process/model initialization measurement, not a cold download. Network access was disabled.",
            "Loopback HTTP wall time includes client serialization and service overhead; inferred overhead is wall latency minus service-reported encode latency.",
            "Batch throughput is measured through the local HTTP endpoint and includes JSON serialization and loopback transport.",
        ],
    }


def synthetic_scanned_pdf() -> bytes:
    import fitz
    from PIL import Image, ImageDraw, ImageFont
    import io

    image = Image.new("RGB", (1600, 2200), "white")
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.load_default(size=38)
    except TypeError:
        font = ImageFont.load_default()
    lines = [
        "SYNTHETIC OCR BENCHMARK FIXTURE",
        "",
        "Vector retrieval maps text into numerical embeddings.",
        "A lexical index searches normalized terms in course notes.",
        "The ingestion worker extracts pages, creates chunks, and indexes them.",
        "This one-page image-only PDF is generated for a controlled OCR test.",
    ]
    y = 180
    for line in lines:
        draw.text((120, y), line, fill="black", font=font)
        y += 180
    png = io.BytesIO()
    image.save(png, format="PNG")
    pdf = fitz.open()
    page = pdf.new_page(width=595, height=842)
    page.insert_image(page.rect, stream=png.getvalue())
    return pdf.tobytes()


def benchmark_ingestion(base_url: str) -> dict[str, Any]:
    import fitz
    import worker.ocr as ocr_module
    from worker.pipeline import extract_document
    from worker.chunking import chunk_extracted_document
    from worker.config import get_settings
    from worker.embeddings import embed_texts_via_service, set_service_url

    settings = get_settings()
    set_service_url(base_url)
    ocr_timings: list[float] = []
    original_ocr = ocr_module.ocr_pil_image

    def timed_ocr(image: Any) -> str:
        start = time.perf_counter()
        result = original_ocr(image)
        ocr_timings.append(time.perf_counter() - start)
        return result

    ocr_module.ocr_pil_image = timed_ocr
    candidates = [
        ROOT / "test-material" / "Chapter2_OS_Structures_Notes.pdf",
        ROOT / "test-material" / "1. OOPS.pdf",
    ]
    inputs: list[tuple[str, bytes, str, str]] = []
    for path in candidates:
        inputs.append((path.name, path.read_bytes(), "application/pdf", "existing_text_pdf"))
    inputs.append(("synthetic_scanned_fixture.pdf", synthetic_scanned_pdf(), "application/pdf", "synthetic_image_only_pdf"))

    rows: list[dict[str, Any]] = []
    for filename, buffer, mime_type, fixture_type in inputs:
        ocr_timings.clear()
        started = time.perf_counter()
        extraction = asyncio.run(extract_document(filename, buffer, mime_type))
        extraction_wall_s = time.perf_counter() - started
        page_count = len(extraction.pages)
        chunk_started = time.perf_counter()
        chunks = chunk_extracted_document(
            extraction=extraction,
            file_name=filename,
            title=filename,
            stream="benchmark",
            semester="1",
            section="A",
            subject="benchmark",
            module="fixture",
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
        )
        chunking_s = time.perf_counter() - chunk_started
        texts = [chunk.raw_content for chunk in chunks]
        embedding_started = time.perf_counter()
        vectors = asyncio.run(embed_texts_via_service(texts, is_query=False)) if texts else []
        embedding_s = time.perf_counter() - embedding_started
        if len(vectors) != len(chunks):
            raise AssertionError(f"Embedding count mismatch for {filename}")
        rows.append({
            "document": filename,
            "fixture_type": fixture_type,
            "file_size_bytes": len(buffer),
            "pdf_pages": page_count,
            "extracted_characters": len(extraction.full_text),
            "chunks": len(chunks),
            "ocr_processed_pages": int(extraction.timings.get("ocr_pages", 0)),
            "text_extraction_s_including_ocr": extraction.timings.get("text_extraction_s", extraction_wall_s),
            "extraction_wall_s": round(extraction_wall_s, 6),
            "separate_ocr_call_durations_s": [round(x, 6) for x in ocr_timings],
            "ocr_time_s": round(sum(ocr_timings), 6),
            "chunking_s": round(chunking_s, 6),
            "embedding_generation_s_http": round(embedding_s, 6),
            "embedding_throughput_chunks_per_s": round(len(chunks) / embedding_s, 3) if embedding_s else None,
            "database_indexing_s": None,
            "end_to_end_excluding_database_s": round(extraction_wall_s + chunking_s + embedding_s, 6),
            "full_end_to_end_s": None,
            "worker_chunk_parameters": {"chunk_size_tokens": settings.chunk_size, "overlap_tokens": settings.chunk_overlap,
                                         "tokenizer": settings.chunk_tokenizer},
            "extraction_subtimings": extraction.timings,
        })
    ocr_module.ocr_pil_image = original_ocr
    return {
        "status": "measured_partial_pipeline",
        "documents": rows,
        "database_indexing": "blocked: no isolated PostgreSQL/pgvector server; Docker daemon unavailable and no native PostgreSQL tools found",
        "scanned_document": "synthetic image-only PDF; no scanned existing PDF was found among the seven checked-in sample PDFs",
        "ocr_language_override": "eng (host Tesseract has eng and osd only; hin traineddata unavailable)",
        "limitations": [
            "No database write/indexing stage was run; timings stop after local embedding service responses.",
            "Existing academic PDFs in test-material were inspected for page text counts; all selected source PDFs were text-based.",
            "OCR timing is instrumented around the actual worker OCR function during extraction.",
            "The synthetic scanned PDF is a generated test fixture, not a real scanned academic document.",
        ],
    }


def main() -> int:
    environment = environment_snapshot()
    (RESULTS / "environment.json").write_text(json.dumps(environment, indent=2) + "\n", encoding="utf-8")
    output: dict[str, Any] = {
        "timestamp_utc": utc_now(),
        "git_commit": environment.get("git_commit"),
        "embedding": {"status": "not_run"},
        "ingestion": {"status": "not_run"},
        "retrieval_ablation": {
            "status": "not_run_blocked",
            "blocker": "No isolated PostgreSQL/pgvector instance was available: Docker daemon could not be reached and no native PostgreSQL executables or listener were present.",
            "prepared_dataset": "benchmark/datasets/retrieval_eval.json",
            "prepared_query_count": 24,
            "prepared_qrel_count": 28,
            "metrics": None,
            "configurations_not_measured": ["dense_only", "postgresql_lexical_only", "hybrid_rrf", "hybrid_rrf_cross_encoder_reranked"],
        },
        "academic_scope_isolation": {
            "status": "not_run_blocked",
            "blocker": "Scope retrieval requires the unavailable isolated PostgreSQL/pgvector test database.",
            "authorized_retrievals": None,
            "unauthorized_retrievals": None,
            "unexpected_exclusions": None,
        },
        "citation_generation_smoke": {
            "status": "not_run",
            "reason": "No running application/backend test environment or approved safe model credentials were available; no credential was inspected and no external API request was made.",
            "time_to_first_token_ms": None,
            "total_response_latency_ms": None,
        },
    }
    server = None
    thread = None
    try:
        server, thread, port, startup_ms, rss_before = start_service()
        base_url = f"http://127.0.0.1:{port}"
        output["embedding"] = benchmark_embeddings(base_url)
        output["embedding"]["service_startup_to_ready_ms"] = round(startup_ms, 3)
        output["embedding"]["memory_rss_before_service_start_mb"] = round(rss_before, 3) if rss_before is not None else None
        output["ingestion"] = benchmark_ingestion(base_url)
    except Exception as exc:
        output["status"] = "partial_or_blocked"
        output["error_type"] = type(exc).__name__
        output["error"] = str(exc)[:1000]
    finally:
        if server is not None:
            server.should_exit = True
        if thread is not None:
            thread.join(timeout=15)
    (RESULTS / "local_benchmarks.json").write_text(json.dumps(output, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(output, indent=2))
    return 0 if output.get("embedding", {}).get("status") == "measured" else 1


if __name__ == "__main__":
    raise SystemExit(main())
