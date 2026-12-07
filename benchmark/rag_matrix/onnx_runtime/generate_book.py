#!/usr/bin/env python3
"""Generate exact-token-count book chunks with token-based overlap."""
import argparse
import hashlib
import json
import re
from pathlib import Path

from tokenizers import Tokenizer

ROOT = Path(__file__).resolve().parents[1]

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--count', type=int, default=12000)
    ap.add_argument('--chunk-tokens', type=int, default=320)
    ap.add_argument('--overlap-tokens', type=int, default=48)
    ap.add_argument('--tokenizer', type=Path, required=True)
    ap.add_argument('--output', type=Path, required=True)
    args = ap.parse_args()
    if args.chunk_tokens <= 0 or not 0 <= args.overlap_tokens < args.chunk_tokens:
        raise ValueError('require 0 <= overlap_tokens < chunk_tokens')
    tokenizer = Tokenizer.from_file(str(args.tokenizer))
    source = [json.loads(line)['text'] for line in open(ROOT / 'data' / 'chunks.jsonl')]
    words = list(dict.fromkeys(re.findall(r'[A-Za-z]+', ' '.join(source))))
    encodings = tokenizer.encode_batch(words, add_special_tokens=False)
    safe_words = [word for word, encoding in zip(words, encodings) if len(encoding.ids) == 1]
    if len(safe_words) < 64:
        raise RuntimeError(f'only found {len(safe_words)} standalone one-token words')
    total_tokens = args.chunk_tokens + (args.count - 1) * (args.chunk_tokens - args.overlap_tokens)
    token_stream = [safe_words[(i * 37) % len(safe_words)] for i in range(total_tokens)]
    digest = hashlib.sha256()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('w') as out:
        step = args.chunk_tokens - args.overlap_tokens
        for i in range(args.count):
            start = i * step
            text = ' '.join(token_stream[start:start + args.chunk_tokens])
            count = len(tokenizer.encode(text, add_special_tokens=False).ids)
            if count != args.chunk_tokens:
                raise RuntimeError(f'chunk {i} has {count} tokens; expected {args.chunk_tokens}')
            row = json.dumps({'id': f'book-{i:05d}', 'text': text}, ensure_ascii=False)
            out.write(row + '\n')
            digest.update((row + '\n').encode())
    print(json.dumps({'chunks': args.count, 'tokens_per_chunk': args.chunk_tokens,
                      'overlap_tokens': args.overlap_tokens, 'standalone_words': len(safe_words),
                      'sha256': digest.hexdigest(), 'path': str(args.output)}))

if __name__ == '__main__':
    main()
