"""In-process E5 inference with bounded work and query LRU cache."""
from __future__ import annotations

import asyncio
import logging
import os
import platform
import threading
import time
from collections import OrderedDict
from typing import Any, Optional, Union

from fastapi import HTTPException
from starlette.concurrency import run_in_threadpool

from .settings import ApiSettings

logger = logging.getLogger(__name__)
MAX_TEXT_CHARS = 10_000
MAX_BATCH_TEXTS = 32
_model: Any = None
_model_name = ""
_model_dim = 384
_backend = "pytorch"
_inference_batch_size = 4
_load_time = 0.0
_start_time = 0.0
_cache: OrderedDict[str, list[float]] = OrderedDict()
_cache_lock = threading.Lock()
_cache_hits = 0
_cache_misses = 0
_inference_slots = asyncio.Semaphore(2)
_inference_admission = asyncio.Semaphore(16)


def load_model(settings: ApiSettings, backend: Optional[str] = None) -> None:
    """Load and warm the platform-selected encoder before serving requests."""
    global _model, _model_name, _model_dim, _backend, _inference_batch_size, _load_time, _start_time
    _start_time = time.time()
    _model_name = settings.model_name
    _model_dim = settings.model_dim
    _backend = (backend or settings.embedding_backend or ("mlx" if platform.system() == "Darwin" else "pytorch")).lower()
    if _backend not in {"mlx", "pytorch"}:
        raise ValueError("EMBEDDING_BACKEND must be 'mlx' or 'pytorch'")
    _inference_batch_size = (
        1 if _backend == "mlx" and not os.environ.get("EMBEDDING_BATCH_SIZE")
        else settings.inference_batch_size
    )
    logger.info("Loading embedding model %s (dim=%d, backend=%s)", _model_name, _model_dim, _backend)
    started = time.perf_counter()
    if _backend == "mlx":
        from .backends.mlx import MlxEmbedder
        _model = MlxEmbedder(_model_name)
    else:
        from sentence_transformers import SentenceTransformer
        _model = SentenceTransformer(_model_name)
    _load_time = time.perf_counter() - started
    _encode(["warmup"], is_query=True, batch_size=1)


def is_ready() -> bool:
    return _model is not None


def model_info() -> dict[str, Any]:
    return {
        "model_name": _model_name,
        "dim": _model_dim,
        "backend": _backend,
        "batch_size": _inference_batch_size,
        "load_time_s": round(_load_time, 3),
        **({"mlx_peak_memory_bytes": _model.peak_memory_bytes()} if hasattr(_model, 'peak_memory_bytes') else {}),
        "uptime_s": round(time.time() - _start_time, 1) if _start_time else 0,
    }


def _encode(texts: list[str], is_query: bool, batch_size: int) -> list[list[float]]:
    if _model is None:
        raise RuntimeError("Embedding model is not loaded")
    if "e5" in _model_name.lower():
        prefix = "query: " if is_query else "passage: "
        texts = [prefix + text for text in texts]
    if _backend == "mlx":
        vectors = _model.encode(texts, batch_size=batch_size)
    else:
        vectors = _model.encode(texts, batch_size=batch_size, normalize_embeddings=True, show_progress_bar=False)
    return [vector.tolist() for vector in vectors]


def close_model() -> None:
    """Release the loaded model, including its native MLX worker thread."""
    global _model
    model, _model = _model, None
    close = getattr(model, "close", None)
    if callable(close):
        close()


def _cache_key(text: str) -> str:
    return text.strip().lower()


def _cache_get(text: str) -> Optional[list[float]]:
    global _cache_hits, _cache_misses
    key = _cache_key(text)
    with _cache_lock:
        if key in _cache:
            _cache_hits += 1
            _cache.move_to_end(key)
            return _cache[key]
        _cache_misses += 1
        return None


def _cache_put(text: str, vector: list[float], max_size: int) -> None:
    key = _cache_key(text)
    with _cache_lock:
        if key in _cache:
            _cache.move_to_end(key)
        elif len(_cache) >= max_size:
            _cache.popitem(last=False)
        _cache[key] = vector


async def _bounded_inference(func, *args, **kwargs):
    try:
        await asyncio.wait_for(_inference_admission.acquire(), timeout=0.05)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Embedding service is at capacity; retry shortly",
            headers={"Retry-After": "2"},
        ) from exc
    try:
        async with _inference_slots:
            return await run_in_threadpool(func, *args, **kwargs)
    finally:
        _inference_admission.release()


async def embed_one(text: str, is_query: bool, settings: ApiSettings) -> tuple[list[float], bool, float]:
    if not is_ready():
        raise HTTPException(status_code=503, detail="Model not ready")
    if is_query:
        cached = _cache_get(text)
        if cached is not None:
            return cached, True, 0.0
    started = time.perf_counter()
    vectors = await _bounded_inference(_encode, [text], is_query, 1)
    vector = vectors[0]
    if len(vector) != settings.model_dim:
        raise HTTPException(status_code=500, detail="Embedding model returned an unexpected dimension")
    if is_query:
        _cache_put(text, vector, settings.cache_max_size)
    return vector, False, round((time.perf_counter() - started) * 1000, 2)


async def embed_many(texts: list[str], is_query: bool, settings: ApiSettings) -> tuple[list[list[float]], float]:
    if not is_ready():
        raise HTTPException(status_code=503, detail="Model not ready")
    started = time.perf_counter()
    vectors = await _bounded_inference(_encode, texts, is_query, _inference_batch_size)
    if len(vectors) != len(texts) or any(len(v) != settings.model_dim for v in vectors):
        raise HTTPException(status_code=500, detail="Embedding model returned an unexpected shape")
    return vectors, round((time.perf_counter() - started) * 1000, 2)


def cache_metrics() -> dict[str, Union[int, float]]:
    with _cache_lock:
        total = _cache_hits + _cache_misses
        return {
            "cache_hits": _cache_hits,
            "cache_misses": _cache_misses,
            "cache_size": len(_cache),
            "cache_hit_rate": _cache_hits / total if total else 0.0,
        }
