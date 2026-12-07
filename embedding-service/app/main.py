"""Shared FastAPI router factory and the PyTorch-compatible app entrypoint."""
from __future__ import annotations

import asyncio
import importlib.util
import logging
import time
from contextlib import asynccontextmanager
from typing import Type

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from .auth import require_embedding_api_key
from .cache import EmbeddingCache
from .config import MacSettings, Settings
from .model import E5Embedder, clear_default_model_reference, load_embedder, set_default_embedder
from .reranker import Reranker
from .schemas import (
    BatchEmbedRequest,
    BatchEmbedResponse,
    EmbedRequest,
    EmbedResponse,
    HealthResponse,
    MetricsResponse,
    RerankItem,
    RerankRequest,
    RerankResponse,
)

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s %(levelname)-8s %(name)s — %(message)s",
                    datefmt="%H:%M:%S")
logger = logging.getLogger("embedding-service")
logging.getLogger("sentence_transformers").setLevel(logging.WARNING)
logging.getLogger("transformers").setLevel(logging.WARNING)


class EndpointFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return record.getMessage().find("/health") == -1


logging.getLogger("uvicorn.access").addFilter(EndpointFilter())


# Compatibility helper used by tests and old callers of app.main.
_INFERENCE_SLOTS = asyncio.Semaphore(2)
_INFERENCE_ADMISSION = asyncio.Semaphore(16)


async def _run_with_limits(func, slots: asyncio.Semaphore, admission: asyncio.Semaphore,
                           *args, **kwargs):
    try:
        await asyncio.wait_for(admission.acquire(), timeout=0.05)
    except TimeoutError as exc:
        raise HTTPException(
            status_code=503,
            detail="Embedding service is at capacity; retry shortly",
            headers={"Retry-After": "2"},
        ) from exc
    try:
        async with slots:
            return await run_in_threadpool(func, *args, **kwargs)
    finally:
        admission.release()


async def _run_bounded_inference(func, *args, **kwargs):
    """Legacy bounded-inference API retained for existing tests/callers."""
    return await _run_with_limits(func, _INFERENCE_SLOTS, _INFERENCE_ADMISSION, *args, **kwargs)


def create_app(
    backend: str = "pytorch",
    settings: Settings | None = None,
    settings_type: Type[Settings] = Settings,
    active_slots: int | None = None,
    inference_slots: asyncio.Semaphore | None = None,
    inference_admission: asyncio.Semaphore | None = None,
    legacy_model_api: bool = False,
) -> FastAPI:
    """Create an isolated service app while sharing routes and request policy."""
    backend = backend.lower()
    if backend not in {"pytorch", "mlx"}:
        raise ValueError("backend must be 'pytorch' or 'mlx'")
    configured = settings if settings is not None else settings_type()
    if active_slots is None:
        active_slots = 1 if backend == "mlx" else 2
    slots = inference_slots or asyncio.Semaphore(active_slots)
    admission = inference_admission or asyncio.Semaphore(16)
    cache = EmbeddingCache(max_size=configured.cache_max_size)

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        logger.info("Starting Curio embedding service (backend=%s)...", backend)
        logger.info("Model: %s; dim=%d; batch=%d; reranker=%s; cache=%d",
                    configured.model_name, configured.model_dim, configured.batch_size,
                    configured.reranker_enabled, configured.cache_max_size)
        reranker = Reranker()
        embedder: E5Embedder | None = None
        try:
            if backend == "mlx" and configured.reranker_enabled:
                missing = []
                for package in ("sentence_transformers", "torch"):
                    try:
                        present = importlib.util.find_spec(package) is not None
                    except (ImportError, ModuleNotFoundError, ValueError):
                        present = False
                    if not present:
                        missing.append(package)
                if missing:
                    raise RuntimeError(
                        "RERANKER_ENABLED=true on the MLX entrypoint requires sentence-transformers and PyTorch "
                        f"(missing {', '.join(missing)}). Install the PyTorch requirements or set "
                        "RERANKER_ENABLED=false; refusing to load the MLX model first."
                    )
            embedder = load_embedder(configured, backend=backend)
            application.state.embedder = embedder
            if legacy_model_api and backend == "pytorch":
                set_default_embedder(embedder)
            reranker.load(configured)
            application.state.reranker = reranker
            logger.info("Curio embedding service READY (backend=%s)", backend)
            yield
        finally:
            logger.info("Shutting down embedding service (backend=%s).", backend)
            try:
                if embedder is not None:
                    await run_in_threadpool(embedder.close)
                    if legacy_model_api and backend == "pytorch":
                        clear_default_model_reference(embedder)
            finally:
                reranker.close()
                application.state.embedder = None
                application.state.reranker = None

    application = FastAPI(
        title="Curio Embedding Service",
        description="English E5-small-v2 embedding service for Curio",
        version="1.1.0",
        lifespan=lifespan,
    )
    application.state.settings = configured
    application.state.cache = cache
    application.state.inference_slots = slots
    application.state.inference_admission = admission
    application.state.embedder = None
    application.state.reranker = None
    application.state.total_requests = 0

    application.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def authorize(key: str | None) -> None:
        require_embedding_api_key(key, configured.api_key)

    async def run_bounded(func, *args, **kwargs):
        return await _run_with_limits(func, slots, admission, *args, **kwargs)

    @application.get("/health", response_model=HealthResponse)
    async def health():
        embedder: E5Embedder | None = application.state.embedder
        reranker: Reranker | None = application.state.reranker
        if embedder is None or not embedder.ready:
            return HealthResponse(status="starting")
        info = embedder.info()
        rerank_info = reranker.info() if reranker is not None else {"enabled": False, "ready": False}
        return HealthResponse(
            status="ready", model=info["model_name"], dim=info["dim"],
            reranker_model=rerank_info.get("model_name") if rerank_info["enabled"] else None,
            reranker_ready=rerank_info["ready"], uptime_s=info["uptime_s"],
        )

    @application.post("/embed", response_model=EmbedResponse)
    async def embed(req: EmbedRequest,
                    x_embedding_api_key: str | None = Header(default=None, alias="X-Embedding-API-Key")):
        authorize(x_embedding_api_key)
        application.state.total_requests += 1
        embedder: E5Embedder | None = application.state.embedder
        if embedder is None or not embedder.ready:
            raise HTTPException(status_code=503, detail="Model not ready")
        if req.is_query:
            cached = cache.get(req.text)
            if cached is not None:
                return EmbedResponse(embedding=cached, dim=len(cached), cached=True, latency_ms=0.0)
        started = time.perf_counter()
        vector = await run_bounded(embedder.encode_single, req.text, is_query=req.is_query)
        latency = (time.perf_counter() - started) * 1000
        embedding = vector.tolist()
        if req.is_query:
            cache.put(req.text, embedding)
        return EmbedResponse(embedding=embedding, dim=len(embedding), cached=False, latency_ms=round(latency, 2))

    @application.post("/embed/batch", response_model=BatchEmbedResponse)
    async def embed_batch(req: BatchEmbedRequest,
                          x_embedding_api_key: str | None = Header(default=None, alias="X-Embedding-API-Key")):
        authorize(x_embedding_api_key)
        application.state.total_requests += 1
        embedder: E5Embedder | None = application.state.embedder
        if embedder is None or not embedder.ready:
            raise HTTPException(status_code=503, detail="Model not ready")
        started = time.perf_counter()
        vectors = await run_bounded(embedder.encode_texts, req.texts,
                                    is_query=req.is_query, batch_size=configured.batch_size)
        latency = (time.perf_counter() - started) * 1000
        values = [vector.tolist() for vector in vectors]
        return BatchEmbedResponse(embeddings=values, dim=configured.model_dim,
                                 count=len(values), latency_ms=round(latency, 2))

    @application.post("/rerank", response_model=RerankResponse)
    async def rerank(req: RerankRequest):
        application.state.total_requests += 1
        reranker: Reranker | None = application.state.reranker
        if reranker is None or not reranker.is_ready():
            raise HTTPException(status_code=503, detail="Reranker model is not ready or disabled")
        started = time.perf_counter()
        results = await run_bounded(reranker.rerank_documents, req.query, req.documents, top_k=req.top_k)
        latency = (time.perf_counter() - started) * 1000
        return RerankResponse(results=[RerankItem(**item) for item in results],
                              model=reranker.model_name, time_ms=round(latency, 2), count=len(results))

    @application.get("/metrics", response_model=MetricsResponse)
    async def metrics():
        embedder: E5Embedder | None = application.state.embedder
        info = embedder.info() if embedder is not None else {
            "model_name": configured.model_name, "dim": configured.model_dim, "uptime_s": 0,
        }
        return MetricsResponse(cache_hits=cache.hits, cache_misses=cache.misses,
                               cache_size=cache.size, cache_max_size=cache.max_size,
                               cache_hit_rate=round(cache.hit_rate, 4),
                               total_requests=application.state.total_requests,
                               model=info["model_name"], dim=info["dim"], uptime_s=info["uptime_s"])

    return application


# Keep the current Docker/Linux command and import surface working.
settings = Settings()
app = create_app(backend="pytorch", settings=settings, active_slots=2,
                 inference_slots=_INFERENCE_SLOTS, inference_admission=_INFERENCE_ADMISSION,
                 legacy_model_api=True)
cache = app.state.cache


def _authorize_embedding_request(x_embedding_api_key: str | None) -> None:
    require_embedding_api_key(x_embedding_api_key, settings.api_key)
