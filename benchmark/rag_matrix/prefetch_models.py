#!/usr/bin/env python3
"""Prefetch only public model files into a benchmark-local cache, unauthenticated."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

MODELS = ["intfloat/e5-small-v2"]
ALLOW_PATTERNS = [
    "modules.json", "sentence_bert_config.json", "config.json", "model.safetensors",
    "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", "vocab.txt",
    "1_Pooling/config.json", "README.md", "config_sentence_transformers.json",
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--cache", type=Path, default=Path(__file__).parent / "hf_cache")
    args = ap.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    os.environ["HF_HOME"] = str(args.cache)
    os.environ["HF_HUB_DISABLE_IMPLICIT_TOKEN"] = "1"
    os.environ["HF_TOKEN"] = ""
    os.environ["HUGGING_FACE_HUB_TOKEN"] = ""
    from huggingface_hub import snapshot_download

    for repo in MODELS:
        path = Path(snapshot_download(repo_id=repo, cache_dir=str(args.cache / "hub"),
                                      allow_patterns=ALLOW_PATTERNS, token=False))
        files = []
        for item in sorted(path.iterdir()):
            if item.is_file():
                files.append({"name": item.name, "bytes": item.stat().st_size})
        print(json.dumps({"repo": repo, "snapshot": str(path), "files": files}, sort_keys=True))


if __name__ == "__main__":
    main()
