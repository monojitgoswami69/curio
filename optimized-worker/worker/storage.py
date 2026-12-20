"""
Storage download — Cloudflare R2 (S3-compatible) and local filesystem.
"""
from __future__ import annotations

import asyncio
import logging
import os
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)
MAX_UPLOAD_BYTES = 512 * 1024 * 1024


def local_storage_dir() -> Path:
    """Resolve local storage consistently from the repo root or container root."""
    backend_dir = Path(__file__).resolve().parents[1]
    project_root = backend_dir.parent if (backend_dir.parent / "package.json").is_file() else backend_dir
    configured = os.environ.get("LOCAL_STORAGE_PATH")
    storage_path = Path(configured) if configured else Path(".storage")
    return (storage_path if storage_path.is_absolute() else project_root / storage_path).resolve()


async def download_file(file_key: str, provider: str = "r2") -> Optional[bytes]:
    """Download a file from Cloudflare R2 or local storage."""
    return await asyncio.to_thread(_download_file, file_key, provider)


def _read_source(stream, size: int) -> bytes:
    if size > MAX_UPLOAD_BYTES:
        raise ValueError('Stored source file exceeds the 512 MiB ingestion limit.')
    data = stream.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise ValueError('Stored source file exceeds the 512 MiB ingestion limit.')
    return data


def _download_file(file_key: str, provider: str) -> Optional[bytes]:
    from .config import get_settings
    settings = get_settings()

    clean_key = file_key.lstrip("/")

    # 1. Cloudflare R2 (S3-compatible)
    if provider in ("r2", "") and settings.r2_access_key_id and not settings.r2_access_key_id.startswith("dummy"):
        try:
            import boto3
            from botocore.config import Config
            s3 = boto3.client(
                "s3",
                endpoint_url=f"https://{settings.r2_account_id}.r2.cloudflarestorage.com",
                aws_access_key_id=settings.r2_access_key_id,
                aws_secret_access_key=settings.r2_secret_access_key,
                region_name="auto",
                config=Config(connect_timeout=10, read_timeout=120, retries={'max_attempts': 2}),
            )
            response = s3.get_object(Bucket=settings.r2_bucket_name, Key=clean_key)
            from contextlib import closing
            with closing(response['Body']) as stream:
                return _read_source(stream, response['ContentLength'])
        except ValueError:
            raise
        except Exception as e:
            logger.warning("R2 download error for %s: %s (checking local storage fallback)", clean_key, e)

    # 2. Local filesystem storage (.storage/ or LOCAL_STORAGE_PATH)
    storage_dir = local_storage_dir()
    candidates = [storage_dir / clean_key, storage_dir / Path(clean_key).name]
    local_dir = os.environ.get("LOCAL_STORAGE_PATH", "")
    if local_dir:
        candidates.extend([Path(local_dir) / clean_key, Path(local_dir) / Path(clean_key).name])
    for base in [Path.cwd(), Path.cwd().parent, Path(__file__).parent.parent.parent]:
        candidates.append(base / ".storage" / clean_key)
        candidates.append(base / ".storage" / Path(clean_key).name)

    for candidate in candidates:
        if candidate.exists() and candidate.is_file():
            try:
                with candidate.open('rb') as stream:
                    return _read_source(stream, os.fstat(stream.fileno()).st_size)
            except ValueError:
                raise
            except Exception as e:
                logger.error("Error reading local storage file %s: %s", candidate, e)

    logger.error("Could not find file in R2 or local storage: %s", file_key)
    return None
