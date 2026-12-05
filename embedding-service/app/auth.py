"""Authentication helper for publicly reachable embedding endpoints."""
from __future__ import annotations

import secrets

from fastapi import HTTPException


def require_embedding_api_key(provided_key: str | None, configured_key: str) -> None:
    """Enforce the shared API key when configured, using constant-time comparison."""
    if configured_key and not secrets.compare_digest(provided_key or "", configured_key):
        raise HTTPException(status_code=401, detail="Invalid or missing embedding API key")
