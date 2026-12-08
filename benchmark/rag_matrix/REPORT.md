# Curio RAG configuration benchmark

> Historical benchmark report. The standalone service used for these runs is archived under [`../legacy_embedding_service/`](../legacy_embedding_service/); it is not part of Curio's current runtime.

**Run date:** 5 December 2026 UTC
**Report prepared:** 6 December 2026 (Asia/Kolkata)
**Purpose:** Compare the current multilingual embedding model with a smaller English embedding model, both with and without the current cross-encoder reranker. Measure retrieval quality, query/ingestion latency, and embedding-service container memory under an isolated Docker workload.

## Executive findings

For this English-only synthetic corpus, `intfloat/e5-small-v2` with the existing reranker is the best balanced candidate from these four configurations. It matched the current multilingual model on hit@5 (89.69%), was marginally higher on hit@10 (98.13% vs 97.81%), and used a lower sampled peak for the embedding-service container (605 MiB vs 1,128 MiB). Its mean retrieval latency was 835 ms vs 943 ms in this shared-CPU run. The measured quality differences are small; they do not establish a statistically significant win.

If the design requires no reranker, `e5-small-v2` retrieved better than multilingual E5 on this English dataset: hit@5 was 87.19% vs 53.75%, and nDCG@10 was 0.587 vs 0.450. Its unreranked measured latency was not lower in this run (241 ms mean vs 144 ms); query latency is mixed with repeated-query cache hits and shared-host scheduling, so the no-reranker latency comparison should be treated as directional only.

The small English model also passed a separate hard 512 MiB memory-and-swap cap test with reranking disabled. It embedded a 256-passage batch and 100 unique queries without being OOM-killed. Its highest sampled container memory was **508.2 MiB**, only **3.8 MiB below the cap**. This proves that this exact process completed this test under the cap; it does **not** show that a 512 MiB deployment has safe operating headroom. A 512 MiB service limit remains a fragile target, especially with concurrency, other processes, a larger batch, or a different runtime.

This is a retrieval benchmark, not an end-to-end RAG or student-quality evaluation. It does not measure generated answers, citations, Socratic teaching, quizzes, or actual out-of-scope refusal. No generation time-to-first-token (TTFS) was measured.

## Configurations and results

Each configuration used a fresh embedding-service container and a separate fresh PostgreSQL/pgvector database. Each used the same corpus, question sample, retrieval SQL, indexes, scope filters, and scoring code.

| Configuration | Embedding model | Reranker | Hit@5 | Recall@5 | Hit@10 | MRR@10 | nDCG@10 | Candidate recall@40 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Current + reranker | `intfloat/multilingual-e5-small` | Yes | 89.69% | 60.78% | 97.81% | 0.398 | 0.580 | 100% |
| English small + reranker | `intfloat/e5-small-v2` | Yes | 89.69% | 60.78% | 98.13% | 0.399 | 0.581 | 100% |
| Current, no reranker | `intfloat/multilingual-e5-small` | No | 53.75% | 43.13% | 93.44% | 0.276 | 0.450 | 100% |
| English small, no reranker | `intfloat/e5-small-v2` | No | 87.19% | 72.81% | 96.88% | 0.433 | 0.587 | 100% |

Quality metrics use **320 answerable questions**. `Hit@k` asks whether at least one of the two gold source replicas appeared in the top k. `Recall@k` counts how many of the two replicas appeared, averaged over questions. Candidate recall@40 is 100% in all four cases, so in this generated sample the positives entered the hybrid candidate pool; most differences are in the ordering of those candidates. The high candidate recall is a property of this synthetic corpus and should not be assumed for real course materials.

### Quality by question type

Hit@5 over 80 questions in each answerable category:

| Configuration | Direct | Paraphrase | Misconception | Reasoning |
|---|---:|---:|---:|---:|
| Current + reranker | 100.00% | 82.50% | 82.50% | 93.75% |
| English small + reranker | 100.00% | 82.50% | 82.50% | 93.75% |
| Current, no reranker | 76.25% | 45.00% | 20.00% | 73.75% |
| English small, no reranker | 96.25% | 86.25% | 67.50% | 98.75% |

The reranker substantially helped the multilingual model's hit@5 and nDCG@10 in this test. On the English model, adding it raised hit@5 by 2.50 percentage points, while its MRR@10 and nDCG@10 were slightly lower than the no-reranker variant. Thus “reranking helps” depends on the ranking measure and embedding model; the small English no-reranker setup was already strong on this generated question set.

## Latency and ingestion

Retrieval latency is wall time for query embedding HTTP + hybrid database retrieval + reranker HTTP, where enabled. It excludes LLM answer generation, response streaming, and client/network latency outside this local harness. The table includes all 400 questions, including 80 unsupported prompts.

| Configuration | Mean retrieval | Median | P95 | Mean embedding HTTP | Mean DB search | Mean reranker HTTP |
|---|---:|---:|---:|---:|---:|---:|
| Current + reranker | 943 ms | 873 ms | 1,402 ms | 189 ms | 8.2 ms | 745 ms |
| English small + reranker | 835 ms | 798 ms | 1,244 ms | 139 ms | 6.9 ms | 689 ms |
| Current, no reranker | 144 ms | 145 ms | 323 ms | 135 ms | 7.7 ms | — |
| English small, no reranker | 241 ms | 313 ms | 410 ms | 231 ms | 9.1 ms | — |

The evaluation keeps the service query cache enabled. Of the 400 sampled prompts, only 277 strings are unique because the same topic question is used across course scopes; repeated strings can therefore be cache hits. The runner also separately repeated 100 queries to measure the warm embedding-cache path. These latency values represent this mix of repeated and first-seen questions, not pure cold-query model latency. All four configurations ran concurrently on a shared 10-vCPU Docker host, and each worker had a 2-vCPU cap. This adds scheduling contention and makes small latency differences non-conclusive.

Each ingestion run embedded and inserted 15,336 chunks in batches of 64. The measured total times and rates were:

| Configuration | Ingestion wall time | Total throughput |
|---|---:|---:|
| Current + reranker | 825.1 s | 18.59 chunks/s |
| English small + reranker | 808.8 s | 18.96 chunks/s |
| Current, no reranker | 882.9 s | 17.37 chunks/s |
| English small, no reranker | 800.5 s | 19.16 chunks/s |

Ingestion throughput includes the embedding HTTP work and database insert path and was measured while the other benchmark workers were also active. It is not a single-worker production capacity estimate.

## Container memory and CPU

The four main embedding-service containers were capped at 1.5 GiB and 2 CPUs. Docker stats were sampled at approximately one-second intervals. The table reports sampled peak container memory and sampled peak CPU percentage; CPU can exceed 100% because Docker reports one full CPU as 100%.

| Configuration | Sampled worker memory peak | Sampled worker CPU peak |
|---|---:|---:|
| Current + reranker | 1,128.45 MiB | 221.18% |
| English small + reranker | 605.10 MiB | 218.99% |
| Current, no reranker | 862.70 MiB | 218.34% |
| English small, no reranker | 527.70 MiB | 219.44% |

These are cgroup/container memory readings, not process RSS, and one-second sampling can miss brief spikes. They cover the embedding-service containers, not the entire deployed application. The four PostgreSQL containers each had a 512 MiB cap and tmpfs database storage; continuous database memory peaks were not recorded, so the worker figures must not be mistaken for total-stack requirements.

### Separate 512 MiB check: English small, no reranker

A new container was started with **512 MiB memory and 512 MiB total memory-plus-swap**, 2 CPUs, offline model files, and `RERANKER_ENABLED=false`. It reached ready state, returned 384-dimensional embeddings for 256 passages in one batch, processed 100 unique query embeddings, and returned a cache hit for a repeated query. Container inspection reported `OOMKilled=false` and exit code 0 before cleanup.

| Check | Result |
|---|---:|
| Memory and swap cap | 512 MiB each |
| Sample count | 31 |
| Sampled peak memory | 508.2 MiB |
| Headroom at peak | 3.8 MiB |
| OOM-killed | No |
| 256-passage batch model time | 4,303.6 ms |
| 100-query mean HTTP time | 69.5 ms |

The sample peak is extremely close to the configured limit. This test supports “it completed once under this exact cap,” not “512 MiB is a safe production size.” The full matrix’s uncapped small/no-reranker worker reached 527.7 MiB under concurrent load, which further argues for allocating more than 512 MiB or measuring a smaller/quantized runtime and the intended platform directly.

## Unsupported questions and refusal limitation

The sampled set contained 80 questions asking about invented `ZXQ-####` theorems absent from the corpus. For the reranked configurations, all 80 top cross-encoder scores were below the current streaming route’s `-3.0` out-of-scope threshold:

| Configuration | Mean score | Median score | Highest score | Count at/above -3.0 |
|---|---:|---:|---:|---:|
| Current + reranker | -7.13 | -7.21 | -4.27 | 0/80 |
| English small + reranker | -7.41 | -7.07 | -4.21 | 0/80 |

This checks only whether the reranker score would trigger the project’s threshold on these synthetic prompts. The no-reranker configurations have no reranker score to check. The benchmark did **not** invoke the query route or a generative model, so it did not observe whether an assistant actually refuses, states uncertainty, cites sources, or is vulnerable to prompt injection/jailbreak instructions. A separate end-to-end answer-generation and jailbreak benchmark is needed for those claims.

## Test design and environment

- Synthetic deterministic English corpus: 15,336 chunks, comprising 1,704 gold source replicas and 13,632 hard-negative passages; 12 generated course scopes based on 71 canonical CS facts.
- Synthetic question bank: 3,528 questions total (3,408 answerable and 120 unsupported). Each configuration evaluated the same seeded, stratified sample of 400: 80 direct, 80 paraphrase, 80 misconception, 80 reasoning, and 80 unsupported questions.
- Every answerable fact has two gold passage replicas, allowing recall as well as any-hit scoring. The negative passages include contradictory misconceptions and unrelated distractors.
- Retrieval path: query embedding; scope-filtered pgvector cosine top 25 and PostgreSQL simple full-text top 15; reciprocal-rank fusion with K=60; final top 10, with the cross-encoder reranking enabled or disabled per configuration. Each database used pgvector 0.8.7, HNSW cosine index, and a full-text GIN index.
- Four isolated embedding-service containers and four separate PostgreSQL 16.16 databases. Main-run model services used Docker limits of 2 CPUs and 1.5 GiB memory; databases used separate 512 MiB limits and tmpfs. Docker ran Linux `aarch64` with 10 vCPUs and 8,319,504,384 bytes of host memory available to the VM.
- Runtime observed in the worker: torch 2.15.0+cpu, sentence-transformers 6.3.0, transformers 5.26.0, FastAPI 0.165.2. Model files were local and Hugging Face offline mode was enabled during measurement.
- The harness implements the same retrieval-stage limits, RRF constant, top-k, scope fields, E5 query/passage prefixes, and reranker service as the project pipeline. It uses its own clean schema and custom query SQL; it does not execute the Next.js API route or ingestion worker.
- Source tree HEAD at the time was `573991dd3d087e2653f4674aad4cf42c38e9f169`; the working tree already contained unrelated user changes. No application code was changed for this benchmark.

The two models both return 384-dimensional vectors. The `e5-small-v2` model card labels the model English-only, reports 33.4M parameters, and documents its 384-dimensional output. The multilingual E5-small card reports about 0.1B parameters and a multilingual language set. These model-card facts explain why the English model is relevant to the proposed English-first deployment, but do not replace the controlled results above. See the [e5-small-v2 model card](https://huggingface.co/intfloat/e5-small-v2) and [multilingual-e5-small model card](https://huggingface.co/intfloat/multilingual-e5-small).

## Recommendation

1. For an English-first Curio corpus and quality-focused retrieval, pilot `intfloat/e5-small-v2` with the current reranker. In this test it preserved the reranked retrieval quality while lowering sampled worker memory and mean retrieval time relative to the multilingual model.
2. If the deployment must remove the reranker, `e5-small-v2` is the stronger result on this generated English corpus. The reranker’s impact is not uniformly positive on MRR/nDCG, so validate on real course-material questions before deciding to remove it.
3. Do not treat 512 MiB as a comfortable production cap based on one successful run: sampled peak headroom was only 3.8 MiB. Use a larger memory allocation unless a repeatable deployment-specific load test shows adequate reserve.
4. Before changing the live system, build a faculty-reviewed evaluation set from actual course documents, include Hindi or other languages only if they remain in scope, test scope isolation and extraction errors, and call the real query route to score answer correctness, citation faithfulness, unsupported refusal, and prompt-injection resistance.

## Evidence files

- [`summary.json`](results/summary.json): recomputed aggregate, category, latency, memory, and unsupported-score metrics.
- [`current_rerank.json`](results/current_rerank.json), [`small_rerank.json`](results/small_rerank.json), [`current_no_rerank.json`](results/current_no_rerank.json), [`small_no_rerank.json`](results/small_no_rerank.json): full per-query observations and configuration-specific measurements.
- [`probe_512.json`](results/probe_512.json) and [`probe_512.docker_stats.csv`](results/probe_512.docker_stats.csv): separate capped-memory service probe and sampled stats.
- [`current_rerank.docker_stats.csv`](results/current_rerank.docker_stats.csv), [`small_rerank.docker_stats.csv`](results/small_rerank.docker_stats.csv), [`current_no_rerank.docker_stats.csv`](results/current_no_rerank.docker_stats.csv), [`small_no_rerank.docker_stats.csv`](results/small_no_rerank.docker_stats.csv): raw sampled worker stats.
- [`generate_synthetic.py`](generate_synthetic.py), [`run_scenario.py`](run_scenario.py), [`summarize_matrix.py`](summarize_matrix.py), [`probe_512.py`](probe_512.py), and [`compose.yaml`](compose.yaml): generator, runner, metric recomputation, cap probe, and isolated Docker configuration.
- Input SHA-256: chunks `d3aa13f65c5634738a4a22326c43d7d96b056b32a688a324137ea31f7a979f21`; full question bank `4fc4676560d46fe10ff42b5b347900290232da4e2d76dc651946f90eac39cb7b`.

All benchmark databases and temporary containers were stopped/removed after measurement; the generated inputs and result artifacts were retained locally. No credentials or application secrets were read or written by this benchmark.
