"""Loopback client for the embedding API in the same unified backend deploy.

The ingestion consumer does not load a second model; it requests bounded batches
from the sibling FastAPI process, which owns the sole model instance.
"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Awaitable, Callable
from typing import Optional

import httpx
import numpy as np

logger = logging.getLogger(__name__)

WORKER_API_URL = os.environ.get("LOCAL_EMBEDDING_URL") or "http://127.0.0.1:8100"
TIMEOUT_S = 120.0
CURIO_API_KEY = os.environ.get("CURIO_API_KEY", "")


def get_service_url() -> str:
    """Return the sibling API's local embedding URL."""
    return os.environ.get("LOCAL_EMBEDDING_URL", WORKER_API_URL)


def set_service_url(url: str) -> None:
    """Override the sibling API URL for tests and local development."""
    global WORKER_API_URL
    WORKER_API_URL = url


def format_vector(values) -> str:
    """Format a numpy array or list as PostgreSQL pgvector string '[0.1,0.2,...]'."""
    if isinstance(values, np.ndarray):
        values = values.tolist()
    if isinstance(values, list) and len(values) > 0 and isinstance(values[0], list):
        values = values[0]
    return "[" + ",".join(f"{v:.6f}" for v in values) + "]"


async def check_service_ready() -> bool:
    """Check if the sibling API has loaded its embedding model."""
    url = get_service_url()
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.get(f"{url}/health", timeout=5.0)
            if resp.status_code == 200:
                data = resp.json()
                return data.get("status") == "ready"
    except Exception:
        pass
    return False


async def wait_for_service(max_wait_s: Optional[float] = None, poll_interval_s: float = 2.0) -> bool:
    """Wait for the sibling API to finish loading its embedding model."""
    import asyncio
    url = get_service_url()
    elapsed = 0.0
    while max_wait_s is None or elapsed < max_wait_s:
        if await check_service_ready():
            logger.info("✅ Unified API embedding endpoint is ready at %s", url)
            return True
        logger.info("⏳ Waiting for unified API at %s... (%.0fs)", url, elapsed)
        await asyncio.sleep(poll_interval_s)
        elapsed += poll_interval_s
    logger.error("❌ Unified API not ready after %.0fs at %s", max_wait_s or 0, url)
    return False


async def embed_texts_via_service(
    texts: list[str],
    is_query: bool = False,
    on_batch: Optional[Callable[[int, int], Awaitable[None]]] = None,
) -> list[list[float]]:
    """
    Get batch embeddings from the sibling API via loopback HTTP.

    This does NOT load SentenceTransformer locally.
    The API process handles model loading, E5 prefixes, and normalization.
    """
    BATCH_CHUNK = 32
    all_embeddings: list[list[float]] = []
    url = get_service_url()
    t0 = time.perf_counter()

    async with httpx.AsyncClient(timeout=180.0) as client:
        for i in range(0, len(texts), BATCH_CHUNK):
            batch = texts[i : i + BATCH_CHUNK]
            for attempt in range(3):
                try:
                    resp = await client.post(
                        f"{url}/embed/batch",
                        json={"texts": batch, "is_query": is_query},
                        headers={"X-Curio-API-Key": CURIO_API_KEY} if CURIO_API_KEY else None,
                    )
                except httpx.TimeoutException as exc:
                    raise RuntimeError(f'Embedding batch starting at chunk {i + 1} timed out (180s).') from exc
                if resp.status_code != 503 or attempt == 2:
                    break
                await asyncio.sleep(2 ** (attempt + 1))

            if resp.status_code != 200:
                raise RuntimeError(
                    f"Embedding service returned HTTP {resp.status_code} for chunks {i + 1}–{i + len(batch)}."
                )

            data = resp.json()
            vectors = data["embeddings"]
            if len(vectors) != len(batch):
                raise RuntimeError(f"Embedding service returned {len(vectors)} vectors for {len(batch)} texts")
            all_embeddings.extend(vectors)
            if on_batch:
                await on_batch(len(all_embeddings), len(texts))

    elapsed = time.perf_counter() - t0
    logger.info(
        "✅ Embedded %d texts via service in %.2fs (%.1f texts/sec)",
        len(texts), elapsed, len(texts) / elapsed if elapsed > 0 else 0,
    )

    return all_embeddings


async def embed_single_via_service(text: str, is_query: bool = True) -> list[float]:
    """Get a single embedding from the sibling unified API process."""
    url = get_service_url()
    async with httpx.AsyncClient() as client:
        resp = await client.post(
            f"{url}/embed",
            json={"text": text, "is_query": is_query},
            headers={"X-Curio-API-Key": CURIO_API_KEY} if CURIO_API_KEY else None,
            timeout=TIMEOUT_S,
        )

    if resp.status_code != 200:
        raise RuntimeError(
            f"Embedding service returned {resp.status_code}: {resp.text}"
        )

    return resp.json()["embedding"]


def get_model_dim() -> int:
    """Return the embedding dimension (384 for E5-small)."""
    return 384
