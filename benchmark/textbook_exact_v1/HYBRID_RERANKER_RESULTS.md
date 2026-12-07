# Exact-chunk hybrid retrieval and reranker benchmark

## Result

On this fixed OpenStax textbook benchmark, **E5-small-v2 is the strongest tested first-stage embedder**, and the configured `cross-encoder/ms-marco-MiniLM-L-6-v2` improved the ranking of E5's candidates. Current strict full-text retrieval contributed almost nothing to exact retrieval on these natural-language questions, so current RRF mostly reproduces the dense ranking. A simple OR-based lexical variant retrieved more exact chunks than strict keyword search by itself, but adding it through the current RRF settings reduced end-to-end exact hits. Do not replace the current lexical query with that naive OR variant based on this run.

| Method | Hit@1 | Hit@5 | Hit@10 | Hit@12 | Hit@25 | MRR@12 |
|---|---:|---:|---:|---:|---:|---:|
| E5-small-v2 dense | 47.1% | 77.5% | 91.2% | 95.1% | 97.1% | 0.614 |
| E5 + current strict keyword + RRF | 47.1% | 77.5% | 91.2% | 95.1% | 97.1% | 0.612 |
| E5 + configured cross-encoder reranker | **56.9%** | **86.3%** | **95.1%** | **96.1%** | 97.1% | **0.700** |
| all-MiniLM-L6-v2 dense | 44.1% | 77.5% | 84.3% | 91.2% | 95.1% | 0.590 |
| MiniLM + current strict keyword + RRF | 44.1% | 77.5% | 84.3% | 91.2% | 95.1% | 0.590 |
| E5 + OR keyword + RRF (exploratory) | 38.2% | 74.5% | 89.2% | 92.2% | 97.1% | 0.539 |
| MiniLM + OR keyword + RRF (exploratory) | 37.3% | 68.6% | 86.3% | 89.2% | 95.1% | 0.524 |

Hit@k means at least one explicitly labeled exact gold chunk ID occurs in the first k results. It does not give credit for an adjacent chunk, same page, or topical similarity. MRR@12 is the mean reciprocal rank of the first gold chunk, with misses scored zero.

The reranker lifted E5 Hit@5 by **8.8 percentage points** and MRR@12 by **0.086** over current RRF. At Hit@12 it added one more answered case (from 97/102 to 98/102). The candidate ceiling was 99/102 at top 25, so three cases had no gold chunk in the first-stage candidate pool. The reranker cannot repair those; it also left one available gold outside its top 12. Those four cases are `UPV1-C02-01`, `UPV1-C09-01`, `UPV1-C10-06`, and `UPV1-C16-03`.

The 17-answerable-case holdout split showed E5 current RRF Hit@5 94.1% and Hit@12 100%; E5 plus reranking scored 94.1% and 100%. This holdout is too small to establish broad generalization. It was isolated by deterministic case ID modulo 5 and was not used to tune settings.

## What ran

- Corpus: 2,470 persisted chunks from *University Physics, Volume 1* (OpenStax), chunked at 320 tokens with 48-token overlap. Corpus SHA-256: `8b67400dcff66e6ecd7e3c989c0365d51bbbbc815e1038c2043a22b5d5fc80e4`.
- Cases: 122 total, 102 answerable and 20 no-answer controls; 198 gold chunk links. Automated checks confirmed every answerable case has a known gold ID and its normalized evidence quote occurs in at least one gold chunk.
- Application configuration reproduced: pgvector cosine top 25, PostgreSQL `to_tsvector('simple')` + `plainto_tsquery('simple')`/`ts_rank_cd` top 15, RRF `k=60`, top 12, tie-break by vector similarity. The RRF test omitted application scope predicates because this corpus contains one textbook and has no competing scope values.
- Reranker: the project-configured `cross-encoder/ms-marco-MiniLM-L-6-v2`, applied after current E5+RRF to the same deduplicated candidate IDs. It scored 3,050 query/chunk pairs in 28.3 seconds in one offline batched run. That is about 0.23 seconds per query arithmetically; it is not a measurement of production API latency, startup, or concurrent throughput.
- Exploratory alternative: lower-case query tokens, remove a fixed common-word list, combine remaining terms with OR in PostgreSQL `to_tsquery('simple')`, then retain top 15 and apply the same RRF `k=60`. It is included as a diagnostic, not an app change.
- Environment: Apple Silicon macOS host; local Python 3.14.10, Sentence Transformers 6.3.0, PyTorch 2.15.0, NumPy 2.4.6; disposable local PostgreSQL 16.16 with pgvector. Model execution was CPU-only and offline. No production database, external API, or application code was used or changed.

Corpus-encoding measurements in this environment were 43.37 seconds for E5-small-v2 and 16.57 seconds for all-MiniLM-L6-v2; these are local benchmark timings, not serving latency.

## Interpretation and next tests

The exact-case results support keeping E5-small-v2 over MiniLM for retrieval quality here, but the margin is modest: E5 gains 3.9 points at Hit@12 and 2.0 points at Hit@25, with the same Hit@5. The configured cross-encoder has the larger measured ranking effect when its memory and latency budget is acceptable. Retrieval recall must be addressed separately for the three cases missing from its candidate pool.

Current full-question `plainto_tsquery('simple', ...)` matched at least one chunk for only **1 of 122** queries, and none of the 102 answerable questions had an exact gold among the strict keyword top 15. This is consistent with PostgreSQL's plain query parser requiring all query terms to occur. The broad OR variant raised standalone keyword Hit@5 to 55.9%, but its RRF blend lost exact hits, so lexical matching needs better term selection and/or fusion calibration rather than simply changing AND to OR.

Recommended follow-up is to adjudicate the four reranker misses, test a restrained query expansion / lexical scoring method on development cases, and then run it once on a larger untouched evaluation set. Add more books and independently review the qrels before treating these percentages as a project-wide guarantee. No application changes are included in this benchmark.

## Follow-up: stronger embedders and a wider candidate pool

I evaluated two larger English embedding models on the same corpus and labels. E5-base-v2 used the required `query: ` / `passage: ` prefixes. BGE-base-en-v1.5 used BAAI's suggested query instruction and unprefixed passages. The same configured cross-encoder then reranked each model's current-RRF candidate pool.

| Embedder / path | Dense Hit@12 | Dense candidate Hit@25 | Reranked Hit@12 | Reranked MRR@12 | Corpus encoding |
|---|---:|---:|---:|---:|---:|
| E5-small-v2, current top-25 | 95.1% | 97.1% | 96.1% | 0.700 | 43.4 s |
| E5-base-v2, top-25 | 90.2% | **98.0%** | 96.1% | **0.705** | 104.3 s |
| BGE-base-en-v1.5, top-25 | 93.1% | 96.1% | 94.1% | 0.700 | 103.6 s |
| E5-small-v2, top-50 then rerank | 95.1% | 99.0% at candidate 50 | 96.1% | 0.698 | 43.4 s |

E5-base improved candidate recall by one case over E5-small at top 25, but its dense top-12 result was lower and reranking brought it only to the same 96.1% Hit@12. BGE-base did not beat E5-small on this benchmark. Both base model weight files are about 418 MB before Python/PyTorch runtime memory, so they are poor fits for a 512 MB worker without a different runtime or quantization.

For reference, the existing E5-small encoder alone has exact candidate Hit@50 of 101/102 = 99.0%. Reranking all 50 candidates still produced 96.1% exact Hit@12 (98/102); returning the first 25 reranked results produced 98.0%. Thus, widening the candidate pool can make a 99% *candidate-recall* score possible, but did not make the actual top-12 result 99%. A different reranker/ranking method or better question/corpus coverage is still needed for that top-12 target.

A larger model worth considering for a later, resource-separated test is [Qwen3-Embedding-0.6B](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B). Its card lists 0.6B parameters, 32K context, up to 1,024 dimensions, and an English MTEB-v2 retrieval score of 61.83; those leaderboard results are not directly comparable to this benchmark's exact-chunk Hit@k. At BF16, 0.6B parameters alone imply roughly 1.2 GB for weights, before runtime overhead, so it cannot fit a 512 MB worker in that form. Do not expect a leaderboard score to imply 99% on this textbook evaluation.

## Follow-up: compact reranker candidate

I tested [Mixedbread `mxbai-rerank-xsmall-v1`](https://huggingface.co/mixedbread-ai/mxbai-rerank-xsmall-v1), a 70.8M-parameter reranker, on the same E5-small-v2 + RRF top-25 candidates. Both rerankers used CPU, FP32, batch size 32 and the same 3,050 query/chunk pairs. Results:

| Reranker | Hit@1 | Hit@5 | Hit@10 | Hit@12 | MRR@12 | Scoring time |
|---|---:|---:|---:|---:|---:|---:|
| `cross-encoder/ms-marco-MiniLM-L-6-v2` | 56.9% | 86.3% | 95.1% | 96.1% | 0.700 | 28.3 s |
| `mixedbread-ai/mxbai-rerank-xsmall-v1` | 56.9% | **90.2%** | 95.1% | 96.1% | 0.707 | 112.7 s |

On this set, xsmall moves four more answerable queries into the top five, but it does not improve exact Hit@12 (both are 98/102). MRR@12 is effectively tied. The 17-case holdout reaches Hit@12 100% for both; xsmall has one additional holdout case at Hit@5, which is too small a sample to establish a general advantage. Despite its smaller parameter count, xsmall was about four times slower in this CPU benchmark. Model parameter count alone does not predict runtime, and this local timing is not a Render/Heroku serving measurement. Its smaller checkpoint makes it a plausible memory experiment, but memory under the actual worker runtime has not been measured; do not infer that it fits a 512 MB dyno solely from its weight size.

Conclusion for the present top-12 setup: **do not replace the configured reranker yet**. Xsmall is a candidate if top-five ordering matters and deployment memory/latency are acceptable, but it does not solve the missed top-12 chunks or improve overall MRR meaningfully. The candidate file is [`rerank_mxbai-xsmall-v1.json`](results/rerank_mxbai-xsmall-v1.json).

## Raw files

- [`cases.jsonl`](cases.jsonl) and [`corpus_chunks.jsonl`](corpus_chunks.jsonl)
- [`prepare_dense_vectors.py`](prepare_dense_vectors.py)
- [`evaluate_hybrid.js`](evaluate_hybrid.js)
- [`evaluate_reranker.py`](evaluate_reranker.py)
- [`hybrid_e5-small-v2.json`](results/hybrid_e5-small-v2.json)
- [`hybrid_all-MiniLM-L6-v2.json`](results/hybrid_all-MiniLM-L6-v2.json)
- [`rerank_e5-small-v2.json`](results/rerank_e5-small-v2.json)
