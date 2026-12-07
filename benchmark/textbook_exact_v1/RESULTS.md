# Initial exact-chunk baseline

These results use the **same 2,470 chunks and same 122-case file** for both models. The answerable retrieval metrics use 102 questions; the 20 unanswerable controls are reported separately. A hit means an explicitly labeled exact chunk ID occurs in top k. No page or neighbor tolerance is used.

| Model | Exact Hit@1 | Exact Hit@5 | Exact Hit@10 | MRR@10 | Corpus embedding time |
|---|---:|---:|---:|---:|---:|
| intfloat/e5-small-v2 | 47.06% | 77.45% | 91.18% | 0.6091 | 43.38 s |
| all-MiniLM-L6-v2 | 44.12% | 77.45% | 84.31% | 0.5818 | 16.64 s |

Query embedding for all 122 cases took 0.169 s with E5 and 0.084 s with MiniLM. These are local CPU encode timings on the recorded Apple Silicon/macOS environment, with batch size 32. They exclude model loading, web-service overhead, keyword retrieval, RRF, reranking, and generation; they are not deployed request latencies.

E5 and MiniLM tie on Hit@5 in this initial set. E5 is ahead at Hit@10 by 6.87 percentage points and has higher MRR@10. MiniLM embeds this corpus about 2.61 times faster in this setup. This is a retrieval-only comparison, not a recommendation about end-to-end answer quality or production throughput.

The 20 unanswerable questions produced mean top-1 cosine similarities of 0.809 for E5 and 0.333 for MiniLM. These values are diagnostic only and do not indicate whether a generated answer would correctly abstain. No abstention threshold has been calibrated.

## Qualification

These results replace the earlier page-level score for this exact-chunk benchmark only. They are **not directly comparable** to the earlier 34-query page-labeled run: this v1 has a different, larger query set and explicit chunk-ID qrels. The 198 gold qrels include repeated verbatim evidence spans found in additional chunks. The cases were checked against the cited passages, but paraphrastic duplicate answer passages may still be missing. Have a second reviewer adjudicate those before citing these measurements as exhaustive gold-standard performance.

Raw JSON metrics and every query’s top-10 exact IDs are in `results/e5-small-v2.json`, `results/e5-small-v2_rankings.jsonl`, `results/all-MiniLM-L6-v2.json`, and `results/all-MiniLM-L6-v2_rankings.jsonl`. Both runs record the same corpus SHA-256 and case SHA-256.
