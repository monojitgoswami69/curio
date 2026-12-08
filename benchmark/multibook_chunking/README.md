# Multi-book PDF chunking and chapter benchmark

This benchmark runs the worker's actual PDF extraction, local OCR fallback,
chapter detection, and E5-token chunker over three complete, openly available
OpenStax textbooks. The downloaded PDFs are kept in temporary storage and are
not checked into the repository.

## Books and results

| Book | Subject | PDF pages | Chunks | PDF chapter entries | Section entries |
| --- | --- | ---: | ---: | ---: | ---: |
| [Calculus Volume 1](https://openstax.org/details/books/calculus-volume-1) | Mathematics | 873 | 1,708 | 6 | 45 |
| [Chemistry 2e](https://openstax.org/details/books/chemistry-2e) | Chemistry | 1,331 | 2,966 | 21 | 114 |
| [Biology 2e](https://openstax.org/details/books/biology-2e) | Biology | 1,578 | 3,930 | 47 | 208 |
| **Total** |  | **3,782** | **8,604** | **74** | **367** |

The current chunk configuration is 320 E5 content tokens with 48-token
overlap. Across all 8,604 chunks, the maximum was **320 tokens** and **zero**
chunks exceeded the configured limit. The weighted mean was about **257 tokens**;
per-book medians were 310, 320, and 320. There were 324 chunks below 64 tokens
(3.8%), mostly short page or group tails; the benchmark records the count but
does not claim those short tails are all useful retrieval units. Median measured
same-group overlap was 48 tokens.

All **367 of 367** PDF-outline section headings were present in extracted page
text and retained in a generated chunk. A following prose sample was available
for 353 headings; it appeared in the same chunk as its heading for **348/353
(98.6%)**. The remaining five were split across adjacent chunks in the same
source group, and those chunks overlapped in source text. No sampled body text
was missing from all chunks.

| Book | Chapter detection using outline + fallback | Text-only fallback vs. PDF outline | Section heading retained | Heading + prose sample same chunk |
| --- | ---: | ---: | ---: | ---: |
| Calculus Volume 1 | 6/6 exact pages and titles | 6/6 exact pages and titles | 45/45 | 42/44 |
| Chemistry 2e | 21/21 exact pages and titles | 21/21 exact pages and titles | 114/114 | 111/111 |
| Biology 2e | 47/47 exact pages and titles | 47/47 exact pages and titles | 208/208 | 195/198 |

Chunk assignment to the PDF-reference chapter ranges was 100% for all three
books, with zero chunks spanning a chapter page boundary.

## What this verifies

- Production chapter detection uses explicit PDF bookmarks when available.
  Its page-match score is therefore not an independent test of those bookmark
  entries. The separate **text-only fallback** result is the useful test of
  detecting chapter openers from extracted page text without those bookmarks.
- The text-only detector matched all 74 reference chapter pages and titles.
  Chemistry exposed a common format where `Chapter N` and a wrapped title are
  on separate lines; the detector now handles that format and ignores matching
  strings in answer-key pages. A regression test covers both cases.
- The chunk-size check measures actual E5 tokenizer IDs on emitted chunk text.
  Section checks locate the PDF-outline section on its target physical page,
  then verify its title and a following non-boilerplate prose sample in chunks.
- Local OCR fallback was attempted on 6 pages total (2 Calculus, 3 Chemistry,
  1 Biology). These books are text-based PDFs with embedded outlines and are not
  a substitute for testing a fully scanned book or image-only page OCR.
- This tests extraction/chunk structure and chapter assignment, not embedding
  quality, answer quality, or retrieval accuracy on these three books.

## Reproduce

OpenStax provides these textbooks as free PDF downloads through its book pages.
The exact source URLs and SHA-256 hashes used for this run are stored in
[`results.json`](results.json). From the repository root:

```sh
mkdir -p /private/tmp/curio-multibook-pdfs
curl -fL 'https://assets.openstax.org/oscms-prodcms/media/documents/CalculusVolume1-OP.pdf' -o /private/tmp/curio-multibook-pdfs/calculus-volume-1.pdf
curl -fL 'https://assets.openstax.org/oscms-prodcms/media/documents/Chemistry2e-OP.pdf' -o /private/tmp/curio-multibook-pdfs/chemistry-2e.pdf
curl -fL 'https://d3bxy9euw4e147.cloudfront.net/oscms-prodcms/media/documents/Biology2e-OP_aHSFm3Y.pdf' -o /private/tmp/curio-multibook-pdfs/biology-2e.pdf
cd optimized-worker
HF_HOME=/private/tmp/curio-hf-cache .venv/bin/python ../benchmark/multibook_chunking/benchmark.py
```

The runner writes aggregate measurements only; it does not place source
passages in the result file.
