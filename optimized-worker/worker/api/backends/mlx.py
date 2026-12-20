"""Native MLX backend for the stock intfloat/e5-small-v2 checkpoint.

MLX inference is kept on one owned worker thread and one explicit Metal
stream. FastAPI may call ``encode`` from multiple AnyIO/Starlette worker
threads; those callers are serialized through this adapter's executor so
thread-local MLX stream state is never mixed across request threads.
"""
from __future__ import annotations

import json
import logging
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

logger = logging.getLogger(__name__)

_MODEL_REPO = "intfloat/e5-small-v2"
_REQUIRED_FILES = ("config.json", "model.safetensors", "tokenizer.json")
_ALLOWED_IGNORED_KEYS = {
    "embeddings.position_ids",
    "pooler.dense.bias",
    "pooler.dense.weight",
}


def _resolve_model_dir(model_name: str) -> Path:
    """Resolve a local model/snapshot or download the HF allow-listed files."""
    candidate = Path(model_name).expanduser()
    if candidate.is_dir():
        if (candidate / "config.json").is_file():
            return _require_assets(candidate)
        snapshots = candidate / "snapshots"
        if snapshots.is_dir():
            ref = candidate / "refs" / "main"
            preferred = snapshots / ref.read_text().strip() if ref.is_file() else None
            options = ([preferred] if preferred and preferred.is_dir() else [])
            options.extend(sorted(snapshots.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True))
            for snapshot in options:
                if snapshot and (snapshot / "config.json").is_file():
                    return _require_assets(snapshot)
        raise FileNotFoundError(
            f"Local model directory {candidate} is missing config.json, model.safetensors, or tokenizer.json"
        )

    if model_name != _MODEL_REPO:
        raise ValueError(
            f"This MLX backend supports only {_MODEL_REPO!r}; got {model_name!r}. "
            "Pass that Hub ID or a local directory containing the stock checkpoint."
        )

    try:
        from huggingface_hub import snapshot_download
    except ImportError as exc:
        raise RuntimeError("Install huggingface_hub to resolve intfloat/e5-small-v2") from exc

    allow = list(_REQUIRED_FILES)
    offline = os.environ.get("HF_HUB_OFFLINE", "").strip().lower() in {"1", "true", "yes"}
    try:
        local = snapshot_download(
            repo_id=_MODEL_REPO,
            allow_patterns=allow,
            local_files_only=True,
        )
        return _require_assets(Path(local))
    except Exception as local_exc:
        if offline:
            raise RuntimeError(
                f"{_MODEL_REPO} is not complete in the Hugging Face cache and HF_HUB_OFFLINE is set. "
                "Provide a local model directory with config.json, model.safetensors, and tokenizer.json."
            ) from local_exc

    try:
        downloaded = snapshot_download(repo_id=_MODEL_REPO, allow_patterns=allow)
        return _require_assets(Path(downloaded))
    except Exception as exc:
        raise RuntimeError(
            f"Could not resolve {_MODEL_REPO} from the Hugging Face cache or Hub. "
            "Provide a local model directory with config.json, model.safetensors, and tokenizer.json."
        ) from exc


def _require_assets(path: Path) -> Path:
    missing = [name for name in _REQUIRED_FILES if not (path / name).is_file()]
    if missing:
        raise FileNotFoundError(f"Model directory {path} is missing required files: {', '.join(missing)}")
    return path


def _validate_config(cfg: dict[str, Any], model_dir: Path) -> None:
    expected = {
        "model_type": "bert",
        "hidden_size": 384,
        "num_hidden_layers": 12,
        "num_attention_heads": 12,
        "intermediate_size": 1536,
        "vocab_size": 30522,
        "max_position_embeddings": 512,
        "type_vocab_size": 2,
        "hidden_act": "gelu",
        "position_embedding_type": "absolute",
    }
    mismatches = {
        name: (cfg.get(name), value)
        for name, value in expected.items()
        if cfg.get(name) != value
    }
    if cfg.get("architectures") not in (None, ["BertModel"]):
        mismatches["architectures"] = (cfg.get("architectures"), ["BertModel"])
    if mismatches:
        details = ", ".join(f"{key}={got!r} (expected {want!r})" for key, (got, want) in mismatches.items())
        raise ValueError(f"Unsupported E5 checkpoint config in {model_dir}: {details}")
    if not isinstance(cfg.get("layer_norm_eps"), (int, float)) or cfg["layer_norm_eps"] <= 0:
        raise ValueError(f"Invalid layer_norm_eps in {model_dir / 'config.json'}")


def _build_model(cfg: dict[str, Any], mx: Any, nn: Any):
    """Build just the supported BERT encoder; pooling is performed by caller."""

    class Embeddings(nn.Module):
        def __init__(self):
            super().__init__()
            h = cfg["hidden_size"]
            self.word_embeddings = nn.Embedding(cfg["vocab_size"], h)
            self.position_embeddings = nn.Embedding(cfg["max_position_embeddings"], h)
            self.token_type_embeddings = nn.Embedding(cfg["type_vocab_size"], h)
            self.LayerNorm = nn.LayerNorm(h, eps=cfg["layer_norm_eps"])

        def __call__(self, input_ids, token_type_ids):
            batch, length = input_ids.shape
            pos = mx.broadcast_to(mx.arange(length, dtype=mx.int32)[None, :], (batch, length))
            x = (self.word_embeddings(input_ids) + self.position_embeddings(pos)
                 + self.token_type_embeddings(token_type_ids))
            return self.LayerNorm(x)

    class SelfAttention(nn.Module):
        def __init__(self):
            super().__init__()
            h = cfg["hidden_size"]
            self.heads = cfg["num_attention_heads"]
            self.head_dim = h // self.heads
            self.query = nn.Linear(h, h)
            self.key = nn.Linear(h, h)
            self.value = nn.Linear(h, h)

        def __call__(self, x, attention_mask):
            batch, length, _ = x.shape

            def split(linear):
                return linear(x).reshape(
                    batch, length, self.heads, self.head_dim
                ).transpose(0, 2, 1, 3)

            query, key, value = split(self.query), split(self.key), split(self.value)
            scores = (query @ key.transpose(0, 1, 3, 2)) * (self.head_dim ** -0.5)
            scores = mx.where(
                attention_mask[:, None, None, :] != 0,
                scores,
                mx.array(-1.0e4, dtype=scores.dtype),
            )
            probs = mx.softmax(scores, axis=-1)
            context = (probs @ value).transpose(0, 2, 1, 3).reshape(
                batch, length, self.heads * self.head_dim
            )
            return context

    class AttentionOutput(nn.Module):
        def __init__(self):
            super().__init__()
            h = cfg["hidden_size"]
            self.dense = nn.Linear(h, h)
            self.LayerNorm = nn.LayerNorm(h, eps=cfg["layer_norm_eps"])

        def __call__(self, context, residual):
            return self.LayerNorm(self.dense(context) + residual)

    class Attention(nn.Module):
        def __init__(self):
            super().__init__()
            self.self_module = SelfAttention()
            self.output = AttentionOutput()

        def __call__(self, x, mask):
            return self.output(self.self_module(x, mask), x)

    class Intermediate(nn.Module):
        def __init__(self):
            super().__init__()
            self.dense = nn.Linear(cfg["hidden_size"], cfg["intermediate_size"])

        def __call__(self, x):
            x = self.dense(x)
            # Hugging Face BERT's hidden_act="gelu" is exact GELU.
            return 0.5 * x * (1.0 + mx.erf(x * (2.0 ** -0.5)))

    class LayerOutput(nn.Module):
        def __init__(self):
            super().__init__()
            self.dense = nn.Linear(cfg["intermediate_size"], cfg["hidden_size"])
            self.LayerNorm = nn.LayerNorm(cfg["hidden_size"], eps=cfg["layer_norm_eps"])

        def __call__(self, x, residual):
            return self.LayerNorm(self.dense(x) + residual)

    class BertLayer(nn.Module):
        def __init__(self):
            super().__init__()
            self.attention = Attention()
            self.intermediate = Intermediate()
            self.output = LayerOutput()

        def __call__(self, x, mask):
            attended = self.attention(x, mask)
            return self.output(self.intermediate(attended), attended)

    class Encoder(nn.Module):
        def __init__(self):
            super().__init__()
            self.layer = [BertLayer() for _ in range(cfg["num_hidden_layers"])]

        def __call__(self, x, mask):
            for layer in self.layer:
                x = layer(x, mask)
            return x

    class BertModel(nn.Module):
        def __init__(self):
            super().__init__()
            self.embeddings = Embeddings()
            self.encoder = Encoder()

        def __call__(self, input_ids, attention_mask, token_type_ids):
            return self.encoder(self.embeddings(input_ids, token_type_ids), attention_mask)

    return BertModel()


class MlxEmbedder:
    """FP32 E5-small-v2 embedder with serialized, thread-owned Metal inference."""

    def __init__(self, model_name: str):
        self.model_name = model_name
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx-embedding")
        self._lifecycle_lock = threading.Lock()
        self._closed = False
        try:
            self._state = self._executor.submit(self._initialize_on_worker, model_name).result()
        except BaseException:
            self._executor.shutdown(wait=True, cancel_futures=True)
            self._closed = True
            raise
        self._model_dir = self._state["model_dir"]

    @staticmethod
    def _initialize_on_worker(model_name: str) -> dict[str, Any]:
        # Import and device/stream setup occur on the same dedicated thread that
        # will own every inference call. This avoids MLX's thread-local default
        # stream changing with Starlette's worker-thread selection.
        try:
            import mlx.core as mx
            import mlx.nn as nn
            from safetensors.numpy import load_file
            from tokenizers import Tokenizer
        except ImportError as exc:
            raise RuntimeError(
                "The MLX backend requires mlx, mlx-metal (Apple Silicon), tokenizers, and safetensors"
            ) from exc

        if not hasattr(mx, "new_stream") or not hasattr(mx, "stream"):
            raise RuntimeError("Installed MLX does not provide explicit stream support required by this backend")
        mx.set_default_device(mx.gpu)
        stream = mx.new_stream(mx.gpu)
        with mx.stream(stream):
            model_dir = _resolve_model_dir(model_name)
            cfg = json.loads((model_dir / "config.json").read_text(encoding="utf-8"))
            _validate_config(cfg, model_dir)
            model = _build_model(cfg, mx, nn)

            state = load_file(str(model_dir / "model.safetensors"))
            ignored = {key for key in state if key in _ALLOWED_IGNORED_KEYS}
            if "embeddings.position_ids" in state:
                expected_ignored = _ALLOWED_IGNORED_KEYS
            else:
                expected_ignored = _ALLOWED_IGNORED_KEYS - {"embeddings.position_ids"}
            if ignored != expected_ignored:
                raise ValueError(
                    "Unsupported E5 checkpoint tensors: expected only position_ids and the unused BERT pooler; "
                    f"found ignored keys {sorted(ignored)}"
                )
            mapped = [
                (name.replace(".attention.self.", ".attention.self_module."), mx.array(value))
                for name, value in state.items()
                if name not in ignored
            ]
            # strict=True catches missing or mismatched encoder parameters.
            model.load_weights(mapped, strict=True)
            model.eval()

            tokenizer = Tokenizer.from_file(str(model_dir / "tokenizer.json"))
            pad_id = tokenizer.token_to_id("[PAD]")
            if pad_id is None:
                pad_id = cfg.get("pad_token_id")
            if pad_id is None:
                raise ValueError(f"Could not resolve [PAD] token ID for {model_dir / 'tokenizer.json'}")
            tokenizer.enable_truncation(max_length=512)
            tokenizer.enable_padding(
                direction="right",
                pad_id=int(pad_id),
                pad_type_id=0,
                pad_token="[PAD]",
            )

            # Force materialization on the owning stream before accepting work.
            sample = tokenizer.encode("service startup warmup", add_special_tokens=True)
            ids = mx.array([sample.ids], dtype=mx.int32)
            mask = mx.array([sample.attention_mask], dtype=mx.int32)
            types = mx.array([sample.type_ids], dtype=mx.int32)
            hidden = model(ids, mask, types)
            mx.eval(hidden)

        logger.info(
            "Loaded %s with native MLX on Metal (float32, %d encoder tensors)",
            model_name,
            len(mapped),
        )
        return {
            "mx": mx,
            "model": model,
            "tokenizer": tokenizer,
            "stream": stream,
            "model_dir": model_dir,
            "hidden_size": cfg["hidden_size"],
            "weight_count": len(mapped),
        }

    def _encode_on_worker(self, texts: list[str], batch_size: int) -> np.ndarray:
        state = self._state
        mx, model, tokenizer, stream = (
            state["mx"], state["model"], state["tokenizer"], state["stream"]
        )
        outputs: list[np.ndarray] = []
        with mx.stream(stream):
            for start in range(0, len(texts), batch_size):
                group = texts[start:start + batch_size]
                encodings = tokenizer.encode_batch(group, add_special_tokens=True)
                ids_np = np.asarray([e.ids for e in encodings], dtype=np.int32)
                mask_np = np.asarray([e.attention_mask for e in encodings], dtype=np.int32)
                types_np = np.asarray([e.type_ids for e in encodings], dtype=np.int32)
                ids = mx.array(ids_np)
                mask = mx.array(mask_np)
                types = mx.array(types_np)
                hidden = model(ids, mask, types)
                mask_f = mask.astype(hidden.dtype)[..., None]
                pooled = (hidden * mask_f).sum(axis=1) / mx.maximum(mask_f.sum(axis=1), 1.0)
                normalized = pooled / mx.maximum(
                    mx.sqrt((pooled * pooled).sum(axis=1, keepdims=True)), 1e-12
                )
                # mx.eval synchronizes the GPU result before conversion to NumPy.
                mx.eval(normalized)
                outputs.append(np.asarray(normalized, dtype=np.float32))
        result = np.concatenate(outputs, axis=0)
        if result.shape != (len(texts), 384) or not np.isfinite(result).all():
            raise RuntimeError(f"MLX encoder returned invalid vectors with shape {result.shape}")
        norms = np.linalg.norm(result, axis=1)
        if not np.allclose(norms, 1.0, rtol=2e-3, atol=2e-3):
            raise RuntimeError("MLX encoder returned non-normalized vectors")
        return result

    def _release_on_worker(self) -> None:
        """Synchronize and free model buffers on their owning MLX stream/thread."""
        state = self._state
        if state is None:
            return
        mx, stream = state["mx"], state["stream"]
        with mx.stream(stream):
            mx.synchronize(stream)
            # Drop the model and tokenizer before clearing the Metal allocator's
            # reusable cache. Keep only local references needed to clear it.
            self._state = None
            del state
            mx.clear_cache()

    def peak_memory_bytes(self) -> int:
        """Process-lifetime MLX allocator high-water mark, separate from RSS."""
        return self._state['mx'].get_peak_memory()

    def encode(self, texts: list[str], batch_size: int) -> np.ndarray:
        """Encode already-prefixed texts into normalized float32 vectors."""
        if batch_size <= 0:
            raise ValueError("batch_size must be positive")
        if not texts:
            return np.empty((0, 384), dtype=np.float32)
        with self._lifecycle_lock:
            if self._closed:
                raise RuntimeError("MlxEmbedder is closed")
            future = self._executor.submit(self._encode_on_worker, list(texts), int(batch_size))
        return future.result()

    def close(self) -> None:
        """Drain pending work and release the dedicated inference worker."""
        with self._lifecycle_lock:
            if self._closed:
                return
            self._closed = True
            release_future = self._executor.submit(self._release_on_worker)
        try:
            release_future.result()
        finally:
            self._executor.shutdown(wait=True, cancel_futures=False)

    def __enter__(self) -> "MlxEmbedder":
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()
