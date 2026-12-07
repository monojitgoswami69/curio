"""Settings for the unified API process."""
from __future__ import annotations

from functools import lru_cache
from pydantic import AliasChoices

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class ApiSettings(BaseSettings):
    jwt_secret: str = Field(default="", alias="JWT_SECRET")
    embedding_api_key: str = Field(default="", alias="EMBEDDING_API_KEY")
    ai_provider_egress_enabled: bool = Field(default=False, alias="AI_PROVIDER_EGRESS_ENABLED")
    model_name: str = Field(default="intfloat/e5-small-v2", validation_alias=AliasChoices("EMBEDDING_MODEL", "LOCAL_EMBEDDING_MODEL"))
    model_dim: int = Field(default=384, alias="EMBEDDING_DIM")
    inference_batch_size: int = Field(default=4, alias="EMBEDDING_BATCH_SIZE")
    cache_max_size: int = Field(default=64, alias="EMBEDDING_CACHE_MAX_SIZE")
    embedding_backend: str = Field(default="", alias="EMBEDDING_BACKEND")

    model_config = SettingsConfigDict(
        env_file=(".env.local", ".env"), extra="ignore", populate_by_name=True
    )


@lru_cache(maxsize=1)
def get_settings() -> ApiSettings:
    return ApiSettings()
