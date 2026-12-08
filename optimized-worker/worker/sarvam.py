"""Shared Sarvam DeepSeek client and process-local request pacing."""
from __future__ import annotations

import asyncio
import os
import random
import time
from typing import Any

import httpx

CHAT_COMPLETIONS_URL = "https://api.sarvam.ai/v2/chat/completions"
MIN_REQUEST_INTERVAL_SECONDS = 1.25  # 48 starts/minute, below the 55 RPM account limit.
_request_lock = asyncio.Lock()
_last_request_at = 0.0


def sarvam_api_key() -> str:
    key = os.environ.get("SARVAM_API_KEY", "").strip()
    if not key or key.startswith(("dummy", "your_", "replace-with")):
        raise RuntimeError("SARVAM_API_KEY is not configured.")
    return key


def deepseek_model() -> str:
    return os.environ.get("DEEPSEEK_MODEL", "deepseekv4.1-flash-1017").strip()


def reasoning_effort() -> str:
    effort = os.environ.get("DEEPSEEK_REASONING_EFFORT", "low").strip().lower()
    if effort not in {"none", "low", "high", "max"}:
        raise RuntimeError("DEEPSEEK_REASONING_EFFORT must be none, low, high, or max.")
    return effort


async def wait_for_sarvam_request_slot() -> None:
    """Pace request starts across chat, generation, and concept extraction."""
    global _last_request_at
    async with _request_lock:
        delay = _last_request_at + MIN_REQUEST_INTERVAL_SECONDS - time.monotonic()
        if _last_request_at and delay > 0:
            await asyncio.sleep(delay)
        _last_request_at = time.monotonic()


async def chat_completion(
    messages: list[dict[str, str]],
    *,
    max_tokens: int,
    timeout: float,
    temperature: float = 0.2,
    json_mode: bool = False,
) -> str:
    """Call the one configured DeepSeek model, optionally in JSON mode."""
    key = sarvam_api_key()
    body: dict[str, Any] = {
        "model": deepseek_model(),
        "messages": messages,
        "temperature": temperature,
        "max_tokens": max_tokens,
        "reasoning_effort": reasoning_effort(),
    }
    if json_mode:
        body["response_format"] = {"type": "json_object"}

    timeout_config = httpx.Timeout(timeout, connect=min(timeout, 10.0))
    async with httpx.AsyncClient(timeout=timeout_config) as client:
        for attempt in range(3):
            await wait_for_sarvam_request_slot()
            try:
                response = await client.post(
                    CHAT_COMPLETIONS_URL,
                    headers={"api-subscription-key": key},
                    json=body,
                )
            except httpx.RequestError:
                if attempt == 2:
                    raise RuntimeError("Sarvam DeepSeek request failed. Please try again.")
                await asyncio.sleep((0.75 * (2**attempt)) + random.random() * 0.2)
                continue

            if response.status_code in (429, 502, 503, 504) and attempt < 2:
                retry_after = response.headers.get("retry-after", "")
                try:
                    delay = min(max(float(retry_after), 0.0), 10.0) if retry_after else 0.0
                except ValueError:
                    delay = 0.0
                await asyncio.sleep(delay or (0.75 * (2**attempt)) + random.random() * 0.2)
                continue
            if response.status_code >= 400:
                raise RuntimeError(f"Sarvam DeepSeek request failed (HTTP {response.status_code}).")

            try:
                content = response.json()["choices"][0]["message"]["content"]
            except (KeyError, IndexError, TypeError, ValueError) as exc:
                raise RuntimeError("Sarvam DeepSeek returned an invalid response.") from exc
            if not isinstance(content, str) or not content.strip():
                raise RuntimeError("Sarvam DeepSeek returned no visible answer content.")
            return content

    raise RuntimeError("Sarvam DeepSeek request failed. Please try again.")
