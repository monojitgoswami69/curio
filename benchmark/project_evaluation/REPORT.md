# Curio — Phase II Empirical Validation and Benchmark Report

> Historical benchmark report. Its standalone embedding implementation is archived under [`legacy_embedding_service/`](../legacy_embedding_service/); current deployments use `optimized-worker/`.

**Measured run:** 2026-12-03 16:11:27 UTC
**Source revision:** `573991dd3d087e2653f4674aad4cf42c38e9f169`
**Scope:** reproducible local embedding and partial document-ingestion measurements, selected existing checks, and retrieval-evaluation dataset preparation. This report does not repeat the general architecture audit.
**Evidence status:** all numeric results below are transcribed from the raw run artifacts linked in this report. A blocked or null result is not a zero.

## 1. Summary

The local `intfloat/multilingual-e5-small` embedding service was exercised in a fresh native Python process on Apple MPS, using model weights already in the local Hugging Face cache. The run collected 50 unique warm cache-miss query embeddings, 50 separate cache-hit requests, and five HTTP batch requests at each of batch sizes 1, 8, 16, 32, 64 and 128. A partial worker ingestion path was measured for two existing text-based PDFs and one generated image-only PDF. It covers extraction/OCR, chunking and embedding calls, but not database indexing or persistence.

TypeScript checking, seven existing unit tests and a production build completed successfully. The build emitted seven dynamic-filesystem tracing warnings. Database-backed retrieval comparisons, scope-isolation tests and live generation/citation tests were not run. No safe isolated PostgreSQL/pgvector service was available. No application database credential was inspected or used, and no external model API request was made.

The prepared preliminary retrieval evaluation has 24 questions and 28 internally annotated relevant-passage labels from two checked-in Operating Systems PDFs. It is not faculty-reviewed and is not an experiment result. Retrieval quality, retrieval latency, scope leakage, citation accuracy and generation latency remain **unknown**.

## 2. Reproduction, method and safety

### Commands

Run from the repository root, using the existing optimized-worker virtual environment and installed dependencies:

```sh
optimized-worker/.venv/bin/python benchmark/run_local_benchmarks.py
optimized-worker/.venv/bin/python benchmark/prepare_retrieval_eval.py
npm run lint
node --import tsx --test tests/*.test.ts
JWT_SECRET=phase2-benchmark-local /usr/bin/time -p npm run build
```

The benchmark runner writes `benchmark/results/environment.json` and `benchmark/results/local_benchmarks.json`; the preparation script writes `benchmark/results/retrieval_corpus_manifest.json`. Raw per-request observations are retained in JSON, so a separate CSV is not needed to reproduce the reported aggregate tables. The qrels are stored in `benchmark/datasets/retrieval_eval.json`.

### Experimental boundaries

- The embedding service was started in-process with Uvicorn on an ephemeral loopback port. It did not start Next.js, PostgreSQL, Docker, object storage, or a queue.
- Hugging Face and Transformers offline modes were enabled. Model files were loaded from the existing local cache; there was no model download or external API request.
- The worker settings required a `DATABASE_URL` value. The scripts set a deliberately invalid `benchmark.invalid` sentinel and do not import or call the worker DB client. No `.env` file, production DB URL, or credential was read.
- The two embedding latency categories are separate. The miss set uses 50 distinct query texts after model warm-up. The cache set primes a different query once and then measures 50 hits. Cache hits were asserted by response metadata. Batch embedding uses a separate uncached batch endpoint.
- HTTP wall time is measured around a loopback JSON request; service model time is reported separately. Approximate HTTP overhead is a derived per-sample subtraction (wall time minus reported model time), not a separately instrumented component.
- Percentiles use the runner's nearest-rank method (`ceil(p*n)-1`). With five batch observations, nearest-rank p95 is the observed maximum and is statistically weak.
- Ingestion calls the repository worker's extraction and chunking functions. Embeddings are requested from the local HTTP service. Chunk settings were 800 characters and 100 characters of overlap. No database write, object-storage write, upload route, or queue timing was included.
- The synthetic image-only PDF is generated in the benchmark runner. It is not an existing scanned academic document. OCR used English (`eng`) because Hindi trained data was unavailable on the host.

The scripts are the reproducible procedure, not production application changes. No application logic or production data was modified by the benchmark run.

## 3. Environment

Captured by the runner at the time of testing in [`results/environment.json`](../results/environment.json).

| Item | Observed value |
|---|---|
| Hardware / CPU | Apple M5, arm64 |
| Physical memory | 16 GiB (17,179,869,184 bytes) |
| OS | macOS 27.2.1, arm64 |
| Python | 3.9.6 (Clang 21.0.0) in `optimized-worker/.venv` |
| Node.js / npm | Node v26.13.1 / npm 11.20.0 |
| Inference runtime | PyTorch 2.8.0; MPS built and available, CUDA unavailable; model device `mps:0` |
| Execution topology | Native Python virtualenv; in-process Uvicorn bound to loopback; Docker not used |
| Python packages captured | sentence-transformers 5.1.2; torch 2.8.0; NumPy 2.0.2; FastAPI 0.128.8; Uvicorn 0.39.0; PyMuPDF 1.26.5; Pillow 11.3.0; pytesseract 0.3.13; psycopg 3.2.13; httpx 0.28.1; pydantic-settings 2.11.0; mammoth 1.12.1; python-pptx 1.0.2 |
| Node packages captured | Next.js 16.3.1; React / React DOM 19.2.8; TypeScript 6.0.3; Drizzle ORM 0.45.2; `pg` 8.23.0; Google Generative AI SDK 0.24.1; Neon serverless 1.1.0 |
| PostgreSQL / Docker | No local PostgreSQL executables or listener; Docker CLI 29.7.2 present but daemon unavailable |
| Git revision | `573991dd3d087e2653f4674aad4cf42c38e9f169` |

The process RSS method was `ps` on macOS (the runner uses `psutil` if installed, otherwise `ps`). Network access was not used for model fetching or AI inference. Availability probes are recorded in [`results/service_probes.json`](../results/service_probes.json).

## 4. Existing checks

Full recorded results and reasons are in [`results/checks.json`](../results/checks.json).

| Check | Command | Result | Count / duration | Qualification |
|---|---|---|---|---|
| TypeScript type check | `npm run lint` (mapped to `tsc --noEmit` in `package.json`) | Passed | 0 diagnostics; 1.02 s | This command performs type checking; it is not reported as a separate stylistic lint run. |
| Unit tests | `node --import tsx --test tests/*.test.ts` | Passed | 7 passed, 0 failed; 5.163 s | Reranker test's live-service assertion is conditional; the run exercised offline fallback and does not prove a live cross-encoder result. |
| Production build | `JWT_SECRET=phase2-benchmark-local /usr/bin/time -p npm run build` | Passed with warnings | 0 failures; 3.66 s real; 7 warnings | Seven Turbopack dynamic-filesystem tracing warnings in document-file/storage-related code. |
| Integration tests | Not run | Blocked / deliberately avoided | No pass/fail count | No isolated PostgreSQL/pgvector service. `scripts/run-integration.sh` binds fixed resources and its cleanup force-removes a named container and volumes; it was not launched to avoid impacting unrelated local state. |

The build's placeholder JWT secret was local to the command and was not a project credential.

## 5. Local embedding benchmark

### Configuration and initialization

The measured model was `intfloat/multilingual-e5-small`, producing 384-dimensional vectors on `mps:0`. The embedding service reported configured batch size 32 and the reranker was not ready/enabled in this run. Model identity/configuration is also documented in the result JSON and embedding service config. Loading was from the existing local Hugging Face cache.

| Measurement | n | p50 (ms) | p95 (ms) | Mean (ms) | Min (ms) | Max (ms) |
|---|---:|---:|---:|---:|---:|---:|
| Model load reported by service | 1 | — | — | 649 ms | — | — |
| Fresh service process start to ready | 1 | — | — | 777.94 ms | — | — |
| Warm unique query, service-reported model encoding | 50 | 6.48 | 10.66 | 7.473 | 6.10 | 29.60 |
| Warm unique query, HTTP wall latency | 50 | 6.9721 | 11.3745 | 7.9901 | 6.5461 | 30.7341 |
| Repeated cache-hit query, HTTP wall latency | 50 | 0.4037 | 0.4426 | 0.4084 | 0.3704 | 0.4583 |
| Approximate miss HTTP overhead (wall minus encoding) | 50 | 0.4776 | 0.7145 | 0.5171 | 0.4255 | 1.1341 |

“Model load” is fresh-process initialization from cached weights, **not** a cold download or first-ever model startup. The service startup measurement includes initialization, warm-up and readiness. The log recorded 79 ms of startup warm-up. The cache ended at 50 hits and 51 misses (the distinct query misses plus cache prime); the cache was initially empty for the measured requests.

RSS was 348.359 MiB before service/model startup and 725.0 MiB after model loading and startup warm-up. The arithmetic difference is 376.641 MiB. These are individual current-process RSS snapshots, not peak measurements, not a memory profile, and not a general hardware requirement. The latter includes Python/PyTorch and warm-up.

### Batch embedding

Each batch size was sent in five requests. The table gives HTTP wall latency and aggregate throughput across those five requests. Throughput is `total input texts / summed HTTP wall seconds`, not a concurrent-serving or saturated-capacity result.

| Texts per request | Wall p50 (ms) | Wall p95 (ms) | Wall mean (ms) | Wall min (ms) | Wall max (ms) | Aggregate throughput (texts/s) | Requests |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 7.5418 | 20.5813 | 11.1178 | 7.0692 | 20.5813 | 89.946 | 5 |
| 8 | 11.0952 | 41.6417 | 18.6504 | 10.3795 | 41.6417 | 428.945 | 5 |
| 16 | 15.0397 | 34.9132 | 18.9921 | 14.6603 | 34.9132 | 842.455 | 5 |
| 32 | 23.0615 | 40.5671 | 26.4500 | 22.5597 | 40.5671 | 1,209.831 | 5 |
| 64 | 45.0186 | 45.1844 | 44.6039 | 43.0008 | 45.1844 | 1,434.852 | 5 |
| 128 | 85.6813 | 92.5502 | 86.6854 | 84.2051 | 92.5502 | 1,476.604 | 5 |

Batch requests are sequential; HTTP serialization and loopback transport are included. The five-sample p95 equals the observed maximum under the nearest-rank calculation. These measurements characterize this machine, local MPS, fixtures, software versions and endpoint only.

## 6. Document ingestion benchmark

The tested stages were worker PDF extraction (including OCR where needed), chunking, then HTTP embedding. The end-to-end column is the sum of extraction wall time, chunking and embedding request time; it excludes any database or storage stage.

| Document / fixture | Format | Size (bytes) | Pages | Extracted chars | Chunks | OCR pages | Text extraction reported (s) | Extraction wall (s) | OCR time (s) | Chunking (s) | Embedding HTTP (s) | End-to-end excluding DB (s) | DB indexing / full E2E |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `Chapter2_OS_Structures_Notes.pdf` | Existing text PDF | 315,881 | 6 | 11,728 | 21 | 0 | 0.0177 | 0.019167 | 0 | 0.000097 | 0.152991 | 0.172256 | Not measured / null |
| `1. OOPS.pdf` | Existing text PDF | 333,773 | 6 | 12,104 | 34 | 0 | 0.0157 | 0.016554 | 0 | 0.000089 | 0.198096 | 0.214739 | Not measured / null |
| `synthetic_scanned_fixture.pdf` | Generated image-only PDF | 10,563,522 | 1 | 288 | 1 | 1 | 0.2416 | 0.243110 | 0.225674 | 0.000037 | 0.027729 | 0.270877 | Not measured / null |

The two existing source PDFs used for this ingestion timing test were text-based; no OCR ran for them. The generated 10.56 MB one-page image-only PDF was OCR-processed with English Tesseract data. Its extraction wall time includes image/PDF handling and OCR. OCR time is also instrumented separately and should not be added to extraction wall time again. The one-page synthetic OCR sample is not representative evidence for real scanned academic material, recognition accuracy, or other languages.

All three cases used 800-character chunk size and 100-character overlap. The database indexing and full end-to-end fields are `null` in the raw JSON because no isolated PostgreSQL/pgvector service was available. Thus no upload, object storage, database persistence/indexing, queue wait, or web API timings are claimed.

## 7. Retrieval ablation and evaluation dataset

### Dataset preparation

[`datasets/retrieval_eval.json`](../datasets/retrieval_eval.json) contains 24 questions and 28 binary relevant-passage labels over two checked-in Operating Systems PDFs. It uses the repository worker's paragraph-aware chunker, 800-character chunks and 100-character overlap. Relevant passages were identified by inspecting source passages, not by using any retrieval method as its own ground truth. The labels are internal, preliminary annotations and have not been faculty-reviewed or independently validated.

[`results/retrieval_corpus_manifest.json`](../results/retrieval_corpus_manifest.json) records source file size/hash, page count, chunk count, chunk page ranges and content hashes. It deliberately omits passage text. The qrel sources produce 62 chunks in total (34 and 28). The preparation script re-extracts/chunks source PDFs and validates each qrel's chunk index, making changes to source material detectable through hashes.

### Requested comparison: not executed

| Configuration | Status | Retrieval metrics / latency |
|---|---|---|
| Dense vector only | Not run — blocked | Unknown |
| PostgreSQL lexical only | Not run — blocked | Unknown |
| Hybrid with Reciprocal Rank Fusion | Not run — blocked | Unknown |
| Hybrid RRF with cross-encoder reranking | Not run — blocked | Unknown |

No Recall@5, Recall@10, Precision@5, MRR, nDCG@10, or retrieval p50/p95 values were obtained. The blocker was lack of a safe isolated PostgreSQL/pgvector instance: no native PostgreSQL executables/listener were present, and the Docker daemon could not be reached. No unknown `DATABASE_URL` was used, Docker was not started, and the repository integration wrapper was not run because its fixed resource cleanup could delete unrelated local state. An in-memory lexical substitute was deliberately not used because it would not measure the app's PostgreSQL lexical query path. The reranker was disabled in the local service run, so these measurements say nothing about cross-encoder ranking or latency.

For reference only—not as benchmark measurements—the application retrieval code documents vector limit 25, lexical limit 15, RRF `k=60`, final top-k 10 in `src/lib/server/hybridRetrieval.ts:78-83`, and PostgreSQL `ts_rank_cd` / `plainto_tsquery('simple', ...)` lexical scoring around `:294-301`. The planned ablation should run every configuration over the same fixed corpus and questions, preserve qrels, and report relevance metrics and latency per query/configuration once an isolated database is available.

## 8. Academic scope isolation

No synthetic profile/document retrieval tests were run because scope-filtered retrieval also requires the unavailable PostgreSQL/pgvector test database. Authorized results, unauthorized results, unexpected exclusions, and wildcard outcomes are all **unknown**, not zero. No claim of scope enforcement was empirically verified in this benchmark.

A code-level caveat, not a measured result: `src/lib/server/hybridRetrieval.ts:197-240` builds predicates for supplied scope dimensions and allows exact, `General`, and `NULL` matches for those dimensions. Missing or empty profile dimensions omit the corresponding predicate. The practical effect on a user's retrieval was not tested. Before asserting isolation, test combinations of stream, semester, section and subject, plus general/null metadata and profiles with missing dimensions. Include positive, negative and expected-exclusion checks and inspect actual returned document identifiers.

## 9. Citation and generation smoke tests

No generation or citation request was attempted. There was no running safe application/backend test setup or approved safe model credential available for this test. No credential was inspected, and no external API call was made. Consequently, retrieved source IDs, generated answers, citation support, abstention behavior for insufficient evidence/out-of-syllabus questions, time to first token and total response latency are all **not measured**. No automated or human-validated citation-quality claim can be made from this run.

## 10. Limitations and next reproducible steps

1. **Single machine and small samples.** The numbers characterize one Apple M5/macOS environment. Query latency has 50 observations, but each batch size and each ingestion document has only five requests and one processing pass, respectively. The OCR fixture is one synthetic page.
2. **Cached model weights.** The measured model load excludes download time and is not a cold-download result. The service starts from a local model cache.
3. **No concurrency or production load.** All requests are sequential and loopback-only. No concurrency, sustained throughput, p95 under load, CPU utilization profile, or peak memory was measured.
4. **Partial ingestion.** Timing ends after embedding responses; the vector database, lexical index, object storage, upload endpoint and background-job path were not measured.
5. **No retrieval or generation outcomes.** The dataset is only prepared; retrieval metrics and citation/generation observations remain unavailable until a safe isolated test stack and approved credentials/configuration are supplied.
6. **Preliminary labels.** The qrels are small and internally annotated. Faculty review and broader representative query/document coverage are needed before treating retrieval evaluation as academic evidence.
7. **Operational prerequisite.** Provide a disposable isolated PostgreSQL/pgvector service with controlled ports and destructive cleanup confined to that service. Then benchmark all four retrieval variants and run scope-isolation fixtures. For generation, use a test credential approved for academic benchmarking, a bounded number of questions, and explicit data-handling approval.
8. **Repeated runs.** To improve stability, repeat the full run under controlled idle conditions, preserve each raw run separately, and report both per-run and aggregate results rather than pooling pilot runs. The results in this report are only the final persisted run; earlier pilots were not pooled.

## 11. Result artifact index

- [`results/environment.json`](../results/environment.json): system, runtime, package versions, commit and offline/network mode.
- [`results/local_benchmarks.json`](../results/local_benchmarks.json): per-sample embedding observations, batch observations, ingestion measurements and explicit null/blocked statuses.
- [`results/checks.json`](../results/checks.json): check commands, outcomes, counts, durations and limitations.
- [`results/service_probes.json`](../results/service_probes.json): service/database/Docker availability and the safety decision.
- [`datasets/retrieval_eval.json`](../datasets/retrieval_eval.json): preliminary query set and relevance labels; no copied passage text.
- [`results/retrieval_corpus_manifest.json`](../results/retrieval_corpus_manifest.json): source/chunk checksums and metadata without passage text.
- [`run_local_benchmarks.py`](../run_local_benchmarks.py): local embedding and partial ingestion benchmark runner.
- [`prepare_retrieval_eval.py`](../prepare_retrieval_eval.py): corpus/qrel validation and privacy-conscious manifest generator.

## 12. Concise findings for an academic report

The measured local multilingual E5 Small service produced warm unique query embeddings at 7.9901 ms mean loopback HTTP latency (n=50; p50 6.9721 ms, p95 11.3745 ms) on an Apple M5 using PyTorch MPS, with 0.4084 ms mean cache-hit HTTP latency (n=50). Across five sequential requests per batch size, aggregate throughput ranged from 89.946 texts/s at batch size 1 to 1,476.604 texts/s at batch size 128. Two existing six-page text PDFs completed extraction, chunking and embedding in 0.172256 s and 0.214739 s, respectively; a generated one-page image-only PDF completed that partial path in 0.270877 s, including 0.225674 s OCR. These measurements exclude database indexing and persistence. TypeScript checking, seven unit tests and a production build passed; the build produced seven warnings. Retrieval ablations, scope-isolation outcomes, citation correctness and generation latency were not measured due to unavailable safe database/service conditions and no approved generation test setup. Preliminary internal qrels were prepared but are not faculty-reviewed.

| Metric | Measured result | Sample size | Test conditions | Evidence file | Limitations |
|---|---|---:|---|---|---|
| E5 model load | 0.649 s | 1 | Fresh process; weights already in local cache; offline; Apple M5 / MPS | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Not a cold download; one startup |
| Service start to ready | 777.94 ms | 1 | Includes model initialization, warm-up and readiness | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | One service start; environment-specific |
| Warm unique query model encoding | p50 6.48 ms; p95 10.66 ms; mean 7.473 ms; min 6.10 ms; max 29.60 ms | 50 | Distinct query texts, warm model, cache misses | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Sequential loopback service; no concurrent load |
| Warm unique query HTTP latency | p50 6.9721 ms; p95 11.3745 ms; mean 7.9901 ms; min 6.5461 ms; max 30.7341 ms | 50 | Loopback JSON HTTP; unique cache misses | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Includes client/transport overhead; local only |
| Cache-hit HTTP latency | p50 0.4037 ms; p95 0.4426 ms; mean 0.4084 ms; min 0.3704 ms; max 0.4583 ms | 50 | One query primed, then repeated hit; distinct from miss sample | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | One key; sequential and process-local cache |
| Approximate HTTP overhead for uncached query | p50 0.4776 ms; p95 0.7145 ms; mean 0.5171 ms; min 0.4255 ms; max 1.1341 ms | 50 | Derived as HTTP wall minus service-reported model encoding | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Derived estimate, not independently instrumented |
| Batch throughput, size 1 | 89.946 texts/s; latency p50/p95 7.5418/20.5813 ms | 5 requests | Sequential HTTP batch endpoint; MPS; loopback | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max |
| Batch throughput, size 8 | 428.945 texts/s; latency p50/p95 11.0952/41.6417 ms | 5 requests | Same endpoint and environment | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max |
| Batch throughput, size 16 | 842.455 texts/s; latency p50/p95 15.0397/34.9132 ms | 5 requests | Same endpoint and environment | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max |
| Batch throughput, size 32 | 1,209.831 texts/s; latency p50/p95 23.0615/40.5671 ms | 5 requests | Same endpoint and environment | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max |
| Batch throughput, size 64 | 1,434.852 texts/s; latency p50/p95 45.0186/45.1844 ms | 5 requests | Same endpoint and environment | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max |
| Batch throughput, size 128 | 1,476.604 texts/s; latency p50/p95 85.6813/92.5502 ms | 5 requests | Same endpoint and environment | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Small sample; p95 equals max; no capacity claim |
| RSS before / after model startup | 348.359 / 725.0 MiB (derived delta 376.641 MiB) | 1 snapshot each | Current-process RSS before service start and after model warm-up | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Not peak memory; includes runtime; not a requirement |
| Existing text PDF ingestion: `Chapter2_OS_Structures_Notes.pdf` | 6 pages, 11,728 chars, 21 chunks; extraction 0.019167 s; chunking 0.000097 s; embedding 0.152991 s; partial E2E 0.172256 s | 1 pass | Worker pipeline; 800/100 chunk/overlap; no OCR or DB | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | One document/pass; excludes indexing/storage |
| Existing text PDF ingestion: `1. OOPS.pdf` | 6 pages, 12,104 chars, 34 chunks; extraction 0.016554 s; chunking 0.000089 s; embedding 0.198096 s; partial E2E 0.214739 s | 1 pass | Worker pipeline; 800/100 chunk/overlap; no OCR or DB | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | One document/pass; excludes indexing/storage |
| Synthetic image-only PDF ingestion | 1 page, 288 OCR chars, 1 chunk; OCR 0.225674 s; extraction 0.243110 s; chunking 0.000037 s; embedding 0.027729 s; partial E2E 0.270877 s | 1 page / 1 pass | Generated 10,563,522-byte fixture; Tesseract `eng`; no DB | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Synthetic, one page; no OCR quality validation |
| TypeScript check | Passed, 0 diagnostics; 1.02 s | 1 command | `npm run lint` (`tsc --noEmit`) | [`results/checks.json`](../results/checks.json) | Not a separate style lint |
| Unit tests | 7 passed, 0 failed; 5.163 s | 7 tests | `node --import tsx --test tests/*.test.ts` | [`results/checks.json`](../results/checks.json) | Live reranker assertion conditional/offline fallback |
| Production build | Passed; 0 failures; 3.66 s; 7 warnings | 1 build | Next.js production build; local placeholder JWT secret | [`results/checks.json`](../results/checks.json) | Dynamic-filesystem tracing warnings |
| Retrieval dataset prepared | 24 questions, 28 internal qrels; 62 source chunks | 24 queries | Two checked-in Operating Systems PDFs; not faculty-reviewed | [`datasets/retrieval_eval.json`](../datasets/retrieval_eval.json), [`results/retrieval_corpus_manifest.json`](../results/retrieval_corpus_manifest.json) | Dataset preparation only, no retrieval scores |
| Retrieval Recall/Precision/MRR/nDCG and latency | Not measured — blocked; unknown, not zero | 0 runs | No safe isolated PostgreSQL/pgvector instance | [`results/local_benchmarks.json`](../results/local_benchmarks.json), [`results/service_probes.json`](../results/service_probes.json) | Cannot assess retrieval quality without executing configurations |
| Scope isolation outcomes | Not measured — blocked; unknown | 0 tests | Scope SQL could not run without isolated PostgreSQL | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | Source-level caveat is untested |
| Citation correctness, TTFT and generation latency | Not run; unknown | 0 requests | No safe app setup or approved test credential; no external request | [`results/local_benchmarks.json`](../results/local_benchmarks.json) | No generated answers or human judgments |
