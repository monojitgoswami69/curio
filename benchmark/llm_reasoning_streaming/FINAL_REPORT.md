# Streaming reasoning-effort benchmark

**Run date:** 2026-12-08
**Result:** 100 successful streamed completions, blindly scored by one independent judge.

## What was tested

This is a small, matched single-turn follow-up to `benchmark/llm_teaching_eval`. It uses five study contexts (mechanics, biology, economics, psychology, calculus), each with one fixed question in both standard and teaching modes. Every supported model/setting receives the same ten prompts: five standard and five teaching. Calls use temperature 0.4, a 4,096-token output ceiling, no tools, and no chat history.

The “30 tests” interpretation here is **30 completions for each common setting**: 10 prompts × 3 models. Low and high each have 30 responses. Settings the APIs do not support are left out; as a result, the full matrix is 100 completions rather than 120:

| Model | Tested values | Responses |
|---|---|---:|
| Gemini 3.5 Flash-Lite | `minimal`, `low`, `medium`, `high` | 40 |
| DeepSeek V4.1 Flash 1017 on Sarvam | `none`, `low`, `medium`, `high` | 40 |
| GLM 5.3 Flash on Sarvam | `low`, `high` | 20 |

These values are **not a symmetric four-level comparison**. Gemini's `minimal` is its lowest available thinking level, not off. GLM reasoning cannot be disabled, and its Chat Completions route does not offer medium. Sarvam documents DeepSeek `medium` as being served at `high`; treat the separate medium/high samples as stochastic repetitions of the same effective reasoning level, not as distinct effort tiers. See [Gemini thinking controls](https://ai.google.dev/gemini-api/docs/thought-signatures?authuser=3&hl=ru), [Sarvam Chat Completion V2](https://docs.sarvam.ai/api-reference/chat/chat-completions-v2), [DeepSeek V4.1 Flash 1017](https://docs.sarvam.ai/api/token-factory/models/deepseek-v4.1-flash-1017), and [GLM 5.3 Flash](https://docs.sarvam.ai/api/token-factory/models/glm-5-3-flash).

Sarvam calls used SSE with usage in the final chunk. Both Sarvam models shared a limiter at 48 requests/minute, below the stated 55 RPM account cap. Gemini calls were spaced for at most 13.3 RPM, below its 15 RPM cap. The runner records time from request start through the first non-empty **visible answer** delta (TTFT) and through stream completion. Hidden reasoning deltas were not retained or evaluated. Provider latency varies with network, load, and output length, so these are measurements of this run rather than fixed service guarantees.

## Blind quality and latency results

Scores are out of 100. “Active learning” is a separate teaching-only score. Latencies are milliseconds, shown as **mean / median** across ten responses per setting. Serious flags count responses the judge identified as containing a material factual or context error; a flagged answer is not automatically wholly wrong.

| Model | Effort | Quality mean (median) | Standard mean | Teaching mean | Active learning | TTFT mean / median | Full response mean / median | Serious flags |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash 1017 | none | **96.4 (97.5)** | 95.4 | 97.4 | **93.0** | **386 / 385** | **1,544 / 1,534** | 0/10 |
| DeepSeek V4.1 Flash 1017 | low | **97.9 (99)** | 98.6 | 97.2 | 90.4 | 1,244 / 977 | 2,008 / 1,648 | 0/10 |
| DeepSeek V4.1 Flash 1017 | medium* | 98.1 (98.5) | 98.8 | 97.4 | 91.8 | 1,764 / 1,397 | 2,408 / 1,997 | 0/10 |
| DeepSeek V4.1 Flash 1017 | high | **98.3 (99)** | 98.0 | **98.6** | 92.2 | 1,863 / 1,472 | 2,481 / 2,002 | 0/10 |
| Gemini 3.5 Flash-Lite | minimal† | 88.3 (92.5) | 88.6 | 88.0 | 74.8 | 2,073 / **995** | 8,064 / 3,327 | 3/10 |
| Gemini 3.5 Flash-Lite | low | 95.6 (96.5) | 95.2 | **96.0** | 89.6 | 5,360 / 5,303 | 6,089 / 6,070 | 1/10 |
| Gemini 3.5 Flash-Lite | medium | 91.4 (97) | 89.0 | 93.8 | 88.0 | 5,478 / 5,068 | 6,201 / 5,767 | 1/10 |
| Gemini 3.5 Flash-Lite | high | 95.1 (97.5) | 97.2 | 93.0 | 83.0 | 4,514 / 3,752 | 5,165 / 4,160 | 0/10 |
| GLM 5.3 Flash | low | 88.0 (95) | 85.2 | 90.8 | 86.6 | **562 / 587** | **1,344 / 1,322** | 4/10 |
| GLM 5.3 Flash | high | 90.6 (96.5) | 90.0 | 91.2 | 88.6 | 619 / 616 | 1,645 / 1,700 | 2/10 |

* Sarvam routes DeepSeek `medium` to the same effective level as `high`. † Gemini `minimal` is thinking-on at its minimum setting, not reasoning-off. GLM reasoning is on for both tested levels.

The Gemini `minimal` full-response mean is skewed by one 31.8-second response; its median was 3.33 seconds. GLM's TTFT is fastest among its own configurations, but its quality scores were lower than DeepSeek's on this set. DeepSeek `none` had much faster visible TTFT than its reasoning-on settings while still receiving a 96.4 average score.

## Findings

### Sweet spot for Curio

**DeepSeek `low` is the best balanced starting point for general chat and teaching mode.** It scored 97.9 overall, 1.5 points above `none`, with zero serious-error flags. Compared with `high`, it was only 0.4 points lower in the unpaired condition means and had a 495 ms faster median TTFT and 354 ms faster median completion. The matched judge comparison between `low` and `high` had a median difference of zero; `high` won four of ten prompts, `low` won two, and four tied. This is not strong evidence that high is consistently better.

**Reasoning can be disabled for a speed-first DeepSeek path.** `none` scored 96.4 overall and 93.0 on the separate teaching active-learning score. Its mean and median TTFT were about 0.39 seconds, and the full-response median was 1.53 seconds. Relative to `low`, the score difference was 1.5 points (median paired difference 2); `low` scored higher on seven of ten matched prompts. For simpler requests or a latency-sensitive mode, `none` is a credible option. Use `low` when the extra quality margin is worth roughly 0.6 seconds of median TTFT in this sample.

**High effort may be useful for difficult teaching turns, but this evidence is small.** DeepSeek high's teaching mean was 98.6 vs 97.2 for low and 97.4 for none, with active-learning scores 92.2 vs 90.4 and 93.0. That is five teaching prompts per setting, with a single judge. Medium is not a separate option from high on this provider route.

No monotonic “more reasoning means better” pattern appeared for Gemini. Its low and high conditions scored well, but medium was lower; Gemini settings were also much slower in this sample. Gemini cannot provide a true off baseline. For GLM, high improved the condition mean by 2.6 points over low and had two rather than four serious flags, with a 378 ms slower median completion. The sample is too small to establish whether that improvement will generalize. GLM cannot provide an off baseline.

Across all 50 matched standard/teaching pairs, teaching averaged 0.74 points higher; the median paired difference was zero. Teaching won 20 pairs, standard won 23, and seven tied. The teaching prompt did earn a separate mean active-learning score of 87.8. So teaching instructions changed the learner-support behavior, but did not produce a reliable overall-score advantage on these five questions.

## Blind evaluation details and limitations

The blind judge saw randomized condition labels, study material, prompt, mode, and answer; it did not receive provider, model, reasoning setting, latency, or token usage. The rubric weighted context accuracy (25), intent completion (15), explanation (20), mode fit (15), useful application (10), clarity (10), and calibration (5). Teaching answers also received a separate active-learning score. It assigned 11 serious factual/context flags across the 100 answers, concentrated in the cart-work and derivative questions; see the response-level file for the exact cases and rationales.

This is directional evidence, not a definitive ranking: there are only five distinct questions, one completion per prompt/configuration, one judge, and no repeated stochastic runs. Settings are not fully comparable because the APIs expose different controls and DeepSeek medium aliases high. Streaming response time includes client/network/provider delay and varies with output length. The benchmark also does not test multi-turn adaptation, RAG retrieval quality, jailbreak resistance, or production concurrency.

## Files

- Test matrix and methodology: `DESIGN.md`
- Exact contexts and prompts: `cases.json`
- Runner: `run_streaming_benchmark.py`
- Blind corpus: `results/blind_streaming_transcripts.json`
- Blind mapping (keep away from judges): `results/condition_key.json`
- Per-response judge scores and rationales: `results/blind_scores.json`
- Judge summary: `results/blind_judgment_summary.md`
- Raw model answers and attempts: `results/streaming_raw.jsonl`
- Latency statistics: `results/latency_summary.json`
- Run counts: `results/run_summary.json`
