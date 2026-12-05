"""
Pydantic schemas for request/response models.
"""
from pydantic import BaseModel, Field
from typing import Annotated, List, Optional


MAX_TEXT_CHARS = 10_000
MAX_BATCH_TEXTS = 32
EmbeddingText = Annotated[str, Field(min_length=1, max_length=MAX_TEXT_CHARS)]


class EmbedRequest(BaseModel):
    """Single text embedding request."""
    text: EmbeddingText = Field(..., description="Text to embed")
    is_query: bool = Field(default=True, description="True for queries, False for documents")


class EmbedResponse(BaseModel):
    """Single embedding response."""
    embedding: List[float]
    dim: int
    cached: bool = False
    latency_ms: float = 0.0


class BatchEmbedRequest(BaseModel):
    """Batch embedding request."""
    texts: List[EmbeddingText] = Field(
        ..., min_length=1, max_length=MAX_BATCH_TEXTS,
        description=f"Texts to embed (maximum {MAX_BATCH_TEXTS} per request)",
    )
    is_query: bool = Field(default=False, description="True for queries, False for documents")


class BatchEmbedResponse(BaseModel):
    """Batch embedding response."""
    embeddings: List[List[float]]
    dim: int
    count: int
    latency_ms: float = 0.0


class HealthResponse(BaseModel):
    """Health check response."""
    status: str  # "starting" | "ready" | "unhealthy"
    model: Optional[str] = None
    dim: Optional[int] = None
    reranker_model: Optional[str] = None
    reranker_ready: Optional[bool] = None
    uptime_s: Optional[float] = None


class RerankRequest(BaseModel):
    """Cross-encoder rerank request."""
    query: str = Field(..., min_length=1, description="Search query")
    documents: List[str] = Field(..., description="Candidate document passages to rerank")
    top_k: Optional[int] = Field(default=None, description="Max results to return")


class RerankItem(BaseModel):
    """Individual reranked item."""
    index: int = Field(..., description="Original index in documents list")
    score: float = Field(..., description="Cross-encoder relevance score")


class RerankResponse(BaseModel):
    """Cross-encoder rerank response."""
    results: List[RerankItem]
    model: str
    time_ms: float
    count: int


class MetricsResponse(BaseModel):
    """Cache and service metrics."""
    cache_hits: int
    cache_misses: int
    cache_size: int
    cache_max_size: int
    cache_hit_rate: float
    total_requests: int
    model: str
    dim: int
    uptime_s: float
