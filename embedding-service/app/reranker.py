"""Optional CrossEncoder reranker with a lazy dependency import."""
from __future__ import annotations

import logging
import time
from typing import Any, Optional

from .config import Settings

logger = logging.getLogger("embedding-service.reranker")


class Reranker:
    def __init__(self) -> None:
        self.model: Any = None
        self.model_name = ""
        self.load_time = 0.0
        self.enabled = False

    def load(self, settings: Settings) -> None:
        self.enabled = settings.reranker_enabled
        self.model_name = settings.reranker_model
        if not self.enabled:
            logger.info("Cross-encoder reranker is DISABLED via config.")
            return

        # Keep sentence-transformers out of imports and startup when reranking is off.
        try:
            from sentence_transformers import CrossEncoder
        except ImportError as exc:
            raise RuntimeError(
                "RERANKER_ENABLED=true requires sentence-transformers and PyTorch. "
                "Install the PyTorch requirements or set RERANKER_ENABLED=false."
            ) from exc

        logger.info("Loading cross-encoder reranker model: %s...", self.model_name)
        started = time.perf_counter()
        self.model = CrossEncoder(self.model_name)
        self.load_time = time.perf_counter() - started
        self.model.predict([("warmup query", "warmup passage")])
        logger.info("Reranker loaded in %.2fs", self.load_time)

    def is_ready(self) -> bool:
        return self.model is not None

    def info(self) -> dict[str, Any]:
        return {"model_name": self.model_name, "enabled": self.enabled,
                "ready": self.model is not None, "load_time_s": round(self.load_time, 3)}

    def rerank_documents(self, query: str, documents: list[str], top_k: Optional[int] = None) -> list[dict]:
        if not documents:
            return []
        if self.model is None:
            raise RuntimeError("Reranker model not loaded or disabled.")
        raw_scores = self.model.predict([(query, doc) for doc in documents], show_progress_bar=False)
        scores = raw_scores.tolist() if hasattr(raw_scores, "tolist") else [float(s) for s in raw_scores]
        indexed_scores = [{"index": idx, "score": float(scores[idx])} for idx in range(len(documents))]
        indexed_scores.sort(key=lambda item: item["score"], reverse=True)
        if top_k is not None and top_k > 0:
            indexed_scores = indexed_scores[:top_k]
        return indexed_scores

    def close(self) -> None:
        self.model = None


# Legacy module singleton API for existing callers and tests.
_default_reranker = Reranker()
_reranker: Any = None
_reranker_model_name = ""
_reranker_load_time = 0.0
_reranker_enabled = False


def load_reranker(settings: Settings) -> None:
    global _reranker, _reranker_model_name, _reranker_load_time, _reranker_enabled
    _default_reranker.load(settings)
    _reranker = _default_reranker.model
    _reranker_model_name = _default_reranker.model_name
    _reranker_load_time = _default_reranker.load_time
    _reranker_enabled = _default_reranker.enabled


def is_reranker_ready() -> bool:
    return _default_reranker.is_ready()


def get_reranker_info() -> dict[str, Any]:
    return _default_reranker.info()


def rerank_documents(query: str, documents: list[str], top_k: Optional[int] = None) -> list[dict]:
    return _default_reranker.rerank_documents(query, documents, top_k=top_k)
