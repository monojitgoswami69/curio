"""Embedding backend loader with lazy, backend-specific imports."""
from __future__ import annotations

import logging
import time
from typing import Any

import numpy as np

from .config import Settings

logger = logging.getLogger("embedding-service.model")


class E5Embedder:
    """Normalize backend-specific model APIs behind one shared E5 interface."""

    def __init__(self, model: Any, model_name: str, model_dim: int, backend: str, load_time: float):
        self.model = model
        self.model_name = model_name
        self.model_dim = model_dim
        self.backend = backend
        self.load_time = load_time
        self.start_time = time.time()

    @property
    def ready(self) -> bool:
        return self.model is not None

    def info(self) -> dict[str, Any]:
        return {
            "model_name": self.model_name,
            "dim": self.model_dim,
            "load_time_s": round(self.load_time, 3),
            "uptime_s": round(time.time() - self.start_time, 1) if self.start_time else 0,
            "backend": self.backend,
        }

    def encode_texts(
        self, texts: list[str], is_query: bool = False, batch_size: int = 32
    ) -> np.ndarray:
        if self.model is None:
            raise RuntimeError("Model not loaded. Call load_embedder() first.")

        prefixed = list(texts)
        if self.backend == "mlx" or "e5" in self.model_name.lower():
            prefix = "query: " if is_query else "passage: "
            prefixed = [prefix + text for text in prefixed]

        if self.backend == "mlx":
            vectors = self.model.encode(prefixed, batch_size=batch_size)
        else:
            vectors = self.model.encode(
                prefixed,
                batch_size=batch_size,
                normalize_embeddings=True,
                show_progress_bar=False,
            )
        result = np.asarray(vectors, dtype=np.float32)
        if result.shape != (len(texts), self.model_dim):
            raise ValueError(
                f"Embedding backend returned {result.shape}; expected ({len(texts)}, {self.model_dim})"
            )
        return result

    def encode_single(self, text: str, is_query: bool = True) -> np.ndarray:
        return self.encode_texts([text], is_query=is_query, batch_size=1)[0]

    def close(self) -> None:
        close = getattr(self.model, "close", None)
        if callable(close):
            close()
        self.model = None


def load_embedder(settings: Settings, backend: str = "pytorch") -> E5Embedder:
    """Load exactly one backend, importing its heavy dependencies only here."""
    backend = backend.lower()
    if backend not in {"pytorch", "mlx"}:
        raise ValueError(f"Unsupported embedding backend: {backend}")
    logger.info("Loading embedding model: %s (dim=%d, backend=%s)...", settings.model_name, settings.model_dim, backend)
    started = time.perf_counter()

    model = None
    try:
        if backend == "mlx":
            from .backends.mlx import MlxEmbedder

            model = MlxEmbedder(settings.model_name)
        else:
            from sentence_transformers import SentenceTransformer

            model = SentenceTransformer(settings.model_name)

        embedder = E5Embedder(model, settings.model_name, settings.model_dim, backend,
                              time.perf_counter() - started)
        warmup_started = time.perf_counter()
        embedder.encode_texts(["warmup"], batch_size=1)
        logger.info("Model loaded in %.2fs; warmup %.3fs", embedder.load_time,
                    time.perf_counter() - warmup_started)
        return embedder
    except BaseException:
        close = getattr(model, "close", None)
        if callable(close):
            close()
        raise


# Legacy singleton API kept for the local benchmark and existing imports.
_default_embedder: E5Embedder | None = None
_model: Any = None
_model_name = ""
_model_dim = 384
_load_time = 0.0
_start_time = 0.0


def load_model(settings: Settings) -> None:
    set_default_embedder(load_embedder(settings, "pytorch"))


def set_default_embedder(embedder: E5Embedder) -> None:
    """Publish a PyTorch app's live metadata through the legacy module API."""
    global _default_embedder, _model, _model_name, _model_dim, _load_time, _start_time
    _default_embedder = embedder
    _model = _default_embedder.model
    _model_name = _default_embedder.model_name
    _model_dim = _default_embedder.model_dim
    _load_time = _default_embedder.load_time
    _start_time = _default_embedder.start_time


def clear_default_model_reference(embedder: E5Embedder) -> None:
    """Drop the legacy private model pointer after the default app shuts down."""
    global _model
    if _default_embedder is embedder:
        _model = None


def is_ready() -> bool:
    return _default_embedder is not None and _default_embedder.ready


def get_model_info() -> dict[str, Any]:
    if _default_embedder is not None:
        return _default_embedder.info()
    return {"model_name": _model_name, "dim": _model_dim, "load_time_s": round(_load_time, 3),
            "uptime_s": round(time.time() - _start_time, 1) if _start_time else 0}


def encode_texts(texts: list[str], is_query: bool = False, batch_size: int = 32) -> np.ndarray:
    if _default_embedder is None:
        raise RuntimeError("Model not loaded. Call load_model() first.")
    return _default_embedder.encode_texts(texts, is_query=is_query, batch_size=batch_size)


def encode_single(text: str, is_query: bool = True) -> np.ndarray:
    if _default_embedder is None:
        raise RuntimeError("Model not loaded. Call load_model() first.")
    return _default_embedder.encode_single(text, is_query=is_query)
