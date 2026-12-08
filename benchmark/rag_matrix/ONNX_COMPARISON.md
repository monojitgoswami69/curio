# Local PyTorch vs ONNX embedding comparison

> Historical comparison. The standalone implementation used for these measurements is archived under [`../legacy_embedding_service/`](../legacy_embedding_service/); the current production backend is `optimized-worker/`.

**Run date:** 6 December 2026
**Purpose:** Check whether an ONNX Runtime embedding worker can reduce Curio's embedding-service memory use without harming this project's hybrid retrieval quality, and measure one dynamic INT8 variant.

## Result

The ONNX O4 model is the best candidate from this local test. It preserved hybrid retrieval quality within one answerable query of the current PyTorch result while lowering the sampled worker peak by about **250 MiB** under the same 512 MiB cap. Its ingestion throughput and first-seen query retrieval latency were also better in this run.

Dynamic INT8 made inference faster, but it materially worsened top-five retrieval on this synthetic set. Hit@5 fell by **5.0 percentage points** and Recall@5 by **7.8 points** relative to PyTorch; the drop was concentrated in misconception questions. This specific INT8 conversion also produced a slightly larger model file and a higher sampled memory peak than ONNX O4 FP16. I would not deploy this INT8 artifact based on these results.

| Runtime | Model precision | Sampled worker peak / 512 MiB | Remaining cap headroom | Hit@5 | Recall@5 | Hit@10 | MRR@10 | nDCG@10 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Sentence Transformers + PyTorch | FP32 | 413.7 MiB | 98.3 MiB | 87.19% | 72.81% | 96.88% | 0.43309 | 0.58653 |
| ONNX Runtime, O4 export | FP16 weights | 163.4 MiB | 348.6 MiB | 86.88% | 72.81% | 97.19% | 0.42983 | 0.58643 |
| ONNX Runtime, dynamic INT8 | INT8 MatMul weights, float activations | 181.6 MiB | 330.4 MiB | 82.19% | 65.00% | 96.88% | 0.40986 | 0.55284 |

The O4 result differs from PyTorch by one top-five hit among 320 answerable questions. The mean overlap of its top-five passage IDs with PyTorch was **98.15% across all 400 prompts**. INT8's top-five overlap was **77.80% across all 400 prompts**; among the 320 answerable questions it improved the hit result on 15, lost a hit on 31, and tied on 274.

## Does quantization make retrieval worse?

In this test, yes, by a noticeable amount at the top of the ranking, though not uniformly at every cutoff:

| Question type (80 each) | PyTorch Hit@5 | ONNX O4 Hit@5 | Dynamic INT8 Hit@5 |
|---|---:|---:|---:|
| Direct | 96.25% | 96.25% | 91.25% |
| Paraphrase | 86.25% | 85.00% | 96.25% |
| Misconception | 67.50% | 67.50% | 46.25% |
| Reasoning | 98.75% | 98.75% | 95.00% |

INT8's Hit@10 stayed close to baseline, so a larger final context can recover some relevant passages. However, Recall@5 and nDCG@10 both fell, and the misconception group lost 17 relevant top-five hits compared with PyTorch. That is a real ranking regression for a Socratic/RAG tutor, even though it does not mean every answer will be worse. This benchmark did not send those retrieved chunks to an LLM, so it measures retrieval evidence quality rather than final answer quality.

This conclusion applies to **this dynamic-INT8 conversion**, not every possible quantization recipe. The local repository had a 63 MiB `model_O4.onnx` with FP16 initializers. ONNX Runtime's dynamic quantizer did not accept its FP16 intermediate graph directly, so the experiment converted that graph to FP32 and dynamically quantized MatMul weights. The resulting artifact was **66 MiB**, versus 63 MiB for O4; converting the embedding table to FP32 offset the weight-size savings. A different export/quantization pipeline could behave differently and needs its own quality test.

## Speed and memory

The test used a 512 MiB container cap and an internal embedding batch size of 4, matching `../legacy_embedding_service/.env.example`. Docker memory was sampled repeatedly through each full ingestion and retrieval run; the recorded series contain 185 ONNX O4, 101 INT8, and 430 PyTorch samples, roughly every 2–3 seconds. These are sampled peaks and can miss short spikes.

| Runtime | Ingest 15,336 chunks | Throughput | Mean encode time per 64-text request | First-seen retrieval latency for 277 unique question strings (mean / median / p95) |
|---|---:|---:|---:|---:|
| PyTorch | 810.8 s | 18.9 chunks/s | 3,320 ms | 63.1 / 76.3 / 106.2 ms |
| ONNX O4 FP16 | 608.9 s | 25.2 chunks/s | 2,483 ms | 20.5 / 20.9 / 25.9 ms |
| Dynamic INT8 | 193.6 s | 79.2 chunks/s | 741 ms | 8.9 / 8.7 / 11.2 ms |

Retrieval latency includes the embedding HTTP request and local PostgreSQL hybrid search; it excludes LLM generation and outside-network client time. The latency comparison uses only the first encounter with each exact question text, avoiding warm query-cache hits. Ingestion throughput is from one sequential local run and is directional; it is not a Heroku capacity guarantee.

The deployed Heroku dashboard screenshot previously showed a **401.9 MB** maximum for the current worker. This local PyTorch run peaked at 413.7 MiB, in the same range. ONNX O4 peaked at 163.4 MiB in this container test, suggesting about 250 MiB more memory room than the local PyTorch worker. The ONNX INT8 variant peaked at 181.6 MiB, so it was still much smaller than PyTorch but did not beat the O4 model on memory.

## Test method and limits

- Three fresh worker processes used `intfloat/e5-small-v2`, the same E5 `query:` and `passage:` prefixes, the same tokenizer limit, mean pooling, L2 normalization, synthetic input hashes, and 512 MiB memory / 2 CPU limits. Each model used a separate run against a disposable pgvector database capped at 512 MiB / 1 CPU.
- Each run embedded **15,336 chunks** and evaluated the same deterministic **400-question** sample: 80 direct, 80 paraphrase, 80 misconception, 80 reasoning, and 80 unsupported. Quality metrics cover the **320 answerable** questions. The synthetic corpus has 3,528 total generated questions and includes two gold passage replicas per answerable question.
- Retrieval followed the benchmark's scope-filtered hybrid RRF path: vector top 25, PostgreSQL text top 15, RRF constant 60, then top 10. The reranker was disabled. The current application was recently configured to pass 12 chunks; this comparison keeps the existing benchmark's top-10 output for consistency across runtimes. Hit@5 and the main ranking comparison are unaffected by that shared final cutoff, but top-12 behavior was not separately rescored.
- Corpus and question SHA-256 values match across all three JSON outputs. This is a generated computer-science dataset, not faculty-reviewed course material. Candidate recall was 100% in the synthetic sample, which does not guarantee the same result on real files.
- The test container ran Linux `aarch64` on Docker Desktop. The ONNX adapter is a small benchmark-only FastAPI server: it implements tokenization, model execution, pooling, normalization, and the benchmark endpoints, but not the production worker's auth, bounded queue, or query cache. The PyTorch baseline used the existing benchmark image (Torch 2.15.0 CPU, Sentence Transformers 6.3.0, Transformers 5.26.0); the ONNX test used ONNX Runtime 1.32.0. CPU speed may differ on Heroku. This did not exercise app authentication, ingestion jobs, the real Next.js query route, reranking, answer generation, citations, or Socratic response quality.
- A preliminary ONNX run at batch 32 was discarded because it did not match the `.env.example` default and approached the 512 MiB cap. The reported runs all use batch size 4. A separate local cached worker image has batch size 8; I did not verify the live Heroku worker's current batch-size environment variable, so the precise memory gain at that deployment setting remains to be measured.

## Recommendation

Pilot the ONNX O4 FP16 path for the English `e5-small-v2` worker. Its retrieval quality matched the current PyTorch pipeline on this benchmark and it provided substantially more measured memory headroom. Keep the current PyTorch worker available as a rollback while validating the ONNX implementation against the actual deployed image, authentication/cache behavior, real course documents, and Heroku's architecture. Do not select the tested dynamic-INT8 artifact yet: its quality loss is meaningful, particularly for misconception questions, and it did not reduce the model file or peak memory compared with O4.

## Evidence

- [`results/pytorch_batch4_no_rerank.json`](results/pytorch_batch4_no_rerank.json)
- [`results/onnx_o4_no_rerank.json`](results/onnx_o4_no_rerank.json)
- [`results/onnx_int8_no_rerank.json`](results/onnx_int8_no_rerank.json)
- [`results/pytorch_batch4.docker_stats.csv`](results/pytorch_batch4.docker_stats.csv)
- [`results/onnx_o4.docker_stats.csv`](results/onnx_o4.docker_stats.csv)
- [`results/onnx_int8.docker_stats.csv`](results/onnx_int8.docker_stats.csv)
- Benchmark adapter: [`onnx_runtime/serve.py`](onnx_runtime/serve.py)
- INT8 conversion helper: [`onnx_runtime/quantize_model.py`](onnx_runtime/quantize_model.py)
- Existing RRF harness: [`run_scenario.py`](run_scenario.py)

No application code was changed for this comparison. Temporary database and worker containers were removed after the runs.
