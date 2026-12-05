"""
Embedding Service — FastAPI application.

The SentenceTransformer model is loaded EAGERLY during the lifespan startup
event, BEFORE the server accepts any HTTP requests.

Endpoints:
    GET  /health        — readiness check (starting | ready)
    POST /embed         — single text → 384-dim vector (LRU cached for queries)
    POST /embed/batch   — batch texts → list of vectors
    GET  /metrics       — cache and service statistics
"""
from __future__ import annotations

import logging
import time
import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from .config import Settings
from .auth import require_embedding_api_key
from .model import load_model, is_ready, get_model_info, encode_single, encode_texts
from .reranker import load_reranker, is_reranker_ready, get_reranker_info, rerank_documents
from .cache import EmbeddingCache
from .schemas import (
    EmbedRequest,
    EmbedResponse,
    BatchEmbedRequest,
    BatchEmbedResponse,
    HealthResponse,
    MetricsResponse,
    RerankRequest,
    RerankResponse,
    RerankItem,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-8s %(name)s — %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("embedding-service")

def _authorize_embedding_request(x_embedding_api_key: str | None) -> None:
    require_embedding_api_key(x_embedding_api_key, settings.api_key)

# Suppress noisy libraries
logging.getLogger("sentence_transformers").setLevel(logging.WARNING)
logging.getLogger("transformers").setLevel(logging.WARNING)

# Suppress repetitive Docker healthcheck pings from access log
class EndpointFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return record.getMessage().find("/health") == -1

logging.getLogger("uvicorn.access").addFilter(EndpointFilter())

settings = Settings()
cache = EmbeddingCache(max_size=settings.cache_max_size)
_total_requests = 0
# Keep CPU inference bounded while leaving the ASGI event loop free to answer
# health checks. The admission limit includes active work and queued requests.
_INFERENCE_SLOTS = asyncio.Semaphore(2)
_INFERENCE_ADMISSION = asyncio.Semaphore(16)


async def _run_bounded_inference(func, *args, **kwargs):
    """Run blocking model work off-loop with a bounded, non-blocking queue."""
    try:
        await asyncio.wait_for(_INFERENCE_ADMISSION.acquire(), timeout=0.05)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Embedding service is at capacity; retry shortly",
            headers={"Retry-After": "2"},
        ) from exc

    try:
        async with _INFERENCE_SLOTS:
            return await run_in_threadpool(func, *args, **kwargs)
    finally:
        _INFERENCE_ADMISSION.release()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Lifespan handler: load the models BEFORE accepting requests.

    The /health endpoint returns "starting" until this completes.
    After models are loaded, /health returns "ready" and the
    server begins accepting /embed and /rerank requests.
    """
    logger.info("🚀 Starting Curio embedding service...")
    logger.info("   Model: %s", settings.model_name)
    logger.info("   Dim: %d", settings.model_dim)
    logger.info("   Reranker enabled: %s", settings.reranker_enabled)
    logger.info("   Cache: %d entries max", settings.cache_max_size)
    logger.info("   Batch size: %d", settings.batch_size)

    load_model(settings)
    load_reranker(settings)

    logger.info("✅ Curio embedding service READY on http://%s:%d", settings.host, settings.port)
    yield
    logger.info("Shutting down embedding service.")


app = FastAPI(
    title="Curio Embedding Service",
    description="English E5-small-v2 embedding service for Curio",
    version="1.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", response_model=HealthResponse)
async def health():
    """Service readiness check."""
    if not is_ready():
        return HealthResponse(status="starting")

    info = get_model_info()
    rerank_info = get_reranker_info()
    return HealthResponse(
        status="ready",
        model=info["model_name"],
        dim=info["dim"],
        reranker_model=rerank_info["model_name"] if rerank_info["enabled"] else None,
        reranker_ready=rerank_info["ready"],
        uptime_s=info["uptime_s"],
    )


@app.post("/embed", response_model=EmbedResponse)
async def embed(
    req: EmbedRequest,
    x_embedding_api_key: str | None = Header(default=None, alias="X-Embedding-API-Key"),
):
    """
    Generate embedding for a single text.

    Query embeddings are cached (LRU, configurable max size).
    Document embeddings are not cached.

    Preprocessing applied:
    - E5 prefix: "query: " for queries, "passage: " for documents
    - L2 normalization
    """
    _authorize_embedding_request(x_embedding_api_key)
    global _total_requests
    _total_requests += 1

    if not is_ready():
        raise HTTPException(status_code=503, detail="Model not ready")

    # Check cache for queries
    if req.is_query:
        cached = cache.get(req.text)
        if cached is not None:
            return EmbedResponse(
                embedding=cached,
                dim=len(cached),
                cached=True,
                latency_ms=0.0,
            )

    t0 = time.perf_counter()
    vec = await _run_bounded_inference(encode_single, req.text, is_query=req.is_query)
    latency = (time.perf_counter() - t0) * 1000

    embedding = vec.tolist()

    # Cache query embeddings
    if req.is_query:
        cache.put(req.text, embedding)

    return EmbedResponse(
        embedding=embedding,
        dim=len(embedding),
        cached=False,
        latency_ms=round(latency, 2),
    )


@app.post("/embed/batch", response_model=BatchEmbedResponse)
async def embed_batch(
    req: BatchEmbedRequest,
    x_embedding_api_key: str | None = Header(default=None, alias="X-Embedding-API-Key"),
):
    """
    Generate embeddings for a batch of texts.

    Batch embeddings are NOT cached (designed for ingestion).
    Uses the configured low-memory batch size for inference.

    Preprocessing applied:
    - E5 prefix: "query: " for queries, "passage: " for documents
    - L2 normalization
    """
    _authorize_embedding_request(x_embedding_api_key)
    global _total_requests
    _total_requests += 1

    if not is_ready():
        raise HTTPException(status_code=503, detail="Model not ready")

    t0 = time.perf_counter()
    vecs = await _run_bounded_inference(
        encode_texts, req.texts, is_query=req.is_query, batch_size=settings.batch_size
    )
    latency = (time.perf_counter() - t0) * 1000

    embeddings = [v.tolist() for v in vecs]

    return BatchEmbedResponse(
        embeddings=embeddings,
        dim=settings.model_dim,
        count=len(embeddings),
        latency_ms=round(latency, 2),
    )


@app.post("/rerank", response_model=RerankResponse)
async def rerank(req: RerankRequest):
    """
    Rerank candidate document passages against a query using CrossEncoder.

    Returns the documents sorted by relevance score descending,
    preserving each document's original index.
    """
    global _total_requests
    _total_requests += 1

    if not is_reranker_ready():
        raise HTTPException(
            status_code=503,
            detail="Reranker model is not ready or disabled",
        )

    t0 = time.perf_counter()
    results = await _run_bounded_inference(
        rerank_documents, req.query, req.documents, top_k=req.top_k
    )
    latency = (time.perf_counter() - t0) * 1000

    info = get_reranker_info()
    return RerankResponse(
        results=[RerankItem(**r) for r in results],
        model=info["model_name"],
        time_ms=round(latency, 2),
        count=len(results),
    )


@app.get("/metrics", response_model=MetricsResponse)
async def metrics():
    """Cache and service metrics."""
    info = get_model_info()
    return MetricsResponse(
        cache_hits=cache.hits,
        cache_misses=cache.misses,
        cache_size=cache.size,
        cache_max_size=cache.max_size,
        cache_hit_rate=round(cache.hit_rate, 4),
        total_requests=_total_requests,
        model=info["model_name"],
        dim=info["dim"],
        uptime_s=info["uptime_s"],
    )
