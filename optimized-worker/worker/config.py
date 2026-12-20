"""
Configuration — Pydantic Settings with environment variable validation.
"""
from __future__ import annotations

import logging

from pydantic_settings import BaseSettings
from pydantic import Field, model_validator
from typing import Optional


class Settings(BaseSettings):
    """Application settings — validated on startup, fails fast on missing required values."""

    # Database
    database_url: str = Field(..., alias="DATABASE_URL")

    # Storage
    storage_provider: str = Field(default="r2", alias="STORAGE_PROVIDER")
    r2_account_id: str = Field(default="", alias="R2_ACCOUNT_ID")
    r2_access_key_id: str = Field(default="", alias="R2_ACCESS_KEY_ID")
    r2_secret_access_key: str = Field(default="", alias="R2_SECRET_ACCESS_KEY")
    # Legacy fallback retains access to existing R2 objects.
    r2_bucket_name: str = Field(default="siksha-saathi", alias="R2_BUCKET_NAME")


    # Embedding model
    embedding_model: str = Field(
        default="intfloat/e5-small-v2", alias="LOCAL_EMBEDDING_MODEL"
    )
    embedding_dim: int = Field(default=384, alias="LOCAL_EMBEDDING_DIM")
    embedding_batch_size: int = Field(default=4, alias="EMBEDDING_BATCH_SIZE")

    # OCR
    tesseract_langs: str = Field(default="eng+hin", alias="TESSERACT_LANGS")
    ocr_min_text_chars: int = Field(default=20, alias="OCR_MIN_TEXT_CHARS")
    ocr_max_pages: int = Field(default=50, alias="OCR_MAX_PAGES")

    # Token-based chunking uses the embedding model's tokenizer.
    chunk_size: int = Field(default=320, alias="CHUNK_SIZE")
    chunk_overlap: int = Field(default=48, alias="CHUNK_OVERLAP")
    chunk_tokenizer: str = Field(default="intfloat/e5-small-v2", alias="CHUNK_TOKENIZER")

    # Worker
    poll_interval_ms: int = Field(default=5000, alias="POLL_INTERVAL_MS")
    max_attempts: int = Field(default=3, alias="MAX_ATTEMPTS")

    # Benchmark
    benchmark_mode: bool = Field(default=False, alias="BENCHMARK_MODE")

    model_config = {"env_file": ".env", "env_file_encoding": "utf-8", "extra": "ignore", "hide_input_in_errors": True}

    @model_validator(mode="after")
    def _validate_chunking(self) -> "Settings":
        # Older installations configured character windows (often 800/100).
        # Stock E5 has 512 positions, including [CLS], passage, :, and [SEP].
        if self.embedding_model == 'intfloat/e5-small-v2' and self.chunk_size > 508:
            logging.getLogger(__name__).warning('CHUNK_SIZE is in tokens; limiting the E5 content window to 508 to avoid truncation')
            self.chunk_size = 508
        if self.chunk_size <= 0:
            raise ValueError("CHUNK_SIZE must be a positive token count")
        if self.chunk_overlap < 0:
            raise ValueError("CHUNK_OVERLAP must be a non-negative token count")
        if self.chunk_overlap >= self.chunk_size:
            raise ValueError(
                f"CHUNK_OVERLAP ({self.chunk_overlap} tokens) must be smaller than "
                f"CHUNK_SIZE ({self.chunk_size} tokens)"
            )
        return self


# Singleton
_settings: Optional[Settings] = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings
