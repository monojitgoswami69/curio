"""FastAPI app for Curio's unified Python backend."""
from __future__ import annotations

import ipaddress
import secrets
from contextlib import asynccontextmanager
from typing import Annotated, Optional

from fastapi import APIRouter, FastAPI, Header, HTTPException, Request
from pydantic import BaseModel, Field

from .. import db
from . import embeddings
from . import chat, generation, ingestion
from .settings import get_settings

router = APIRouter()


class EmbedRequest(BaseModel):
    text: str = Field(min_length=1, max_length=embeddings.MAX_TEXT_CHARS)
    is_query: bool = True


class BatchEmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=embeddings.MAX_BATCH_TEXTS)
    is_query: bool = False


@asynccontextmanager
async def _lifespan(app: FastAPI):
    settings = get_settings()
    if not settings.curio_api_key.strip():
        raise RuntimeError("CURIO_API_KEY is required to start the unified backend")
    embeddings.load_model(settings, backend=getattr(app.state, "embedding_backend", None))
    try:
        yield
    finally:
        embeddings.close_model()
        await db.close_pool()


def create_app(backend: str | None = None) -> FastAPI:
    application = FastAPI(title="Curio API", version="2.0.0", lifespan=_lifespan)
    application.state.embedding_backend = backend
    register_routers(application)
    return application


def _authorize_embedding_request(provided_key: str | None) -> None:
    configured = get_settings().curio_api_key
    if not configured or not secrets.compare_digest(provided_key or "", configured):
        raise HTTPException(status_code=401, detail="Invalid or missing Curio API key")


def _require_loopback_client(request: Request) -> None:
    """Keep model inference HTTP endpoints private to this worker instance."""
    client_host = request.client.host if request.client else ""
    try:
        is_loopback = ipaddress.ip_address(client_host).is_loopback
    except ValueError:
        is_loopback = False
    if not is_loopback:
        raise HTTPException(status_code=403, detail="Embedding endpoints are internal-only")


@router.get("/health")
async def health():
    if not embeddings.is_ready():
        raise HTTPException(status_code=503, detail="Embedding model is starting")
    return {"status": "ready", **embeddings.model_info()}


@router.post("/embed", include_in_schema=False)
async def embed(
    req: EmbedRequest,
    request: Request,
    x_curio_api_key: Annotated[Optional[str], Header(alias="X-Curio-API-Key")] = None,
):
    _require_loopback_client(request)
    _authorize_embedding_request(x_curio_api_key)
    vector, cached, latency = await embeddings.embed_one(req.text, req.is_query, get_settings())
    return {"embedding": vector, "dim": len(vector), "cached": cached, "latency_ms": latency}


@router.post("/embed/batch", include_in_schema=False)
async def embed_batch(
    req: BatchEmbedRequest,
    request: Request,
    x_curio_api_key: Annotated[Optional[str], Header(alias="X-Curio-API-Key")] = None,
):
    _require_loopback_client(request)
    _authorize_embedding_request(x_curio_api_key)
    if any(not text.strip() or len(text) > embeddings.MAX_TEXT_CHARS for text in req.texts):
        raise HTTPException(status_code=422, detail="Each text must contain 1 to 10000 characters")
    vectors, latency = await embeddings.embed_many(req.texts, req.is_query, get_settings())
    return {"embeddings": vectors, "dim": get_settings().model_dim, "count": len(vectors), "latency_ms": latency}


def register_routers(application: FastAPI) -> None:
    """Register the Python-owned AI, retrieval, and ingestion API surface."""
    application.include_router(router)
    application.include_router(chat.router)
    application.include_router(generation.router)
    application.include_router(ingestion.router)


app = create_app()
