"""
Configuration for the embedding service.
"""
from pathlib import Path
from typing import Optional
from pydantic_settings import BaseSettings
from pydantic import AliasChoices, Field


class Settings(BaseSettings):
    """Embedding service settings."""

    # Model
    model_name: str = Field(default="intfloat/e5-small-v2", alias="EMBEDDING_MODEL")
    model_dim: int = Field(default=384, alias="EMBEDDING_DIM")
    batch_size: int = Field(default=4, alias="EMBEDDING_BATCH_SIZE", ge=1)

    # Cache
    cache_max_size: int = Field(default=64, alias="EMBEDDING_CACHE_MAX_SIZE")

    # Server
    host: str = Field(default="127.0.0.1", alias="EMBEDDING_HOST")
    port: int = Field(default=8100, validation_alias=AliasChoices("PORT", "EMBEDDING_PORT"))

    # Cross-Encoder Reranker
    reranker_model: str = Field(
        default="cross-encoder/ms-marco-MiniLM-L-6-v2", alias="RERANKER_MODEL"
    )
    reranker_enabled: bool = Field(default=False, alias="RERANKER_ENABLED")
    api_key: str = Field(default="", alias="EMBEDDING_API_KEY")

    model_config = {
        "env_file": [str(Path(__file__).parent.parent / ".env"), ".env"],
        "env_file_encoding": "utf-8",
        "extra": "ignore",
    }


class MacSettings(Settings):
    """macOS defaults for native MLX inference; environment values still win."""

    batch_size: int = Field(default=1, alias="EMBEDDING_BATCH_SIZE", ge=1)
