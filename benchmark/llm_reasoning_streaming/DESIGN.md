# Reasoning-effort and streaming benchmark

## Objective
Compare response quality and user-visible latency when each provider uses its supported reasoning-effort settings. This is a smaller, matched single-turn follow-up to `benchmark/llm_teaching_eval`; its scores use a single-turn rubric and should not be compared numerically to the 300-turn report.

## Provider capabilities and matrix

The API controls are not symmetric, so an across-the-board `off / low / medium / high` grid is not possible:

| Model | Tested API values | Unsupported / alias notes |
|---|---|---|
| Gemini 3.5 Flash-Lite | `minimal`, `low`, `medium`, `high` via `thinkingConfig.thinkingLevel` | Thinking cannot be turned off for this model; `minimal` is the closest supported setting, not off. |
| DeepSeek V4.1 Flash 1017 | `none`, `low`, `medium`, `high` via Sarvam `reasoning_effort` | `none` is reasoning off. Sarvam documents `medium` as served at `high`; both inputs are included as requested but are not independent underlying effort levels. |
| GLM 5.3 Flash | `low`, `high` via Sarvam `reasoning_effort` | Reasoning cannot be disabled; `medium` is not accepted on this Chat Completions route. |

This yields ten tested model-setting conditions: four Gemini, four DeepSeek, and two GLM. A requested `off` condition is run only for DeepSeek. Missing cells are marked unsupported, not synthesized.

## Test set

There are five short paraphrased study contexts from separate OpenStax subjects (mechanics, cell biology, microeconomics, psychology, calculus). Each subject has one fixed student question used unchanged under both `standard` and `teaching` mode instructions. Thus each model-setting condition answers ten prompts (five per mode); every model sees the same prompt and context in every supported condition. This is **30 responses per common setting** when all three models support it, and **100 successful streamed responses** across the ten actual conditions if every request succeeds.

The questions include a kinetic-energy calculation/misconception, membrane osmosis, simultaneous supply/demand shifts, proactive/retroactive interference, and a chain-rule derivative error. Full contexts, exact prompts, and OpenStax section URLs are in `cases.json`.

## Generation and streaming measurements

- Temperature 0.4; maximum output 4,096 tokens; no tools or live retrieval; one independent request per case, no conversation history.
- The exact shared grounding rules and the two mode prompts from the prior benchmark are reused.
- Gemini uses the streaming `streamGenerateContent` SSE API. Sarvam uses Chat Completions V2 with `stream: true` and usage in the final stream chunk.
- TTFT is defined as elapsed wall time from request start until the first non-empty **visible answer text** delta. Sarvam `reasoning_content` is never retained or shown and does not count as visible TTFT. Full-response time ends when the stream is complete.
- The runner stores answer text, visible TTFT, total stream duration, usage metadata, finish reason, status, attempts, and timestamps. It never stores private reasoning text or API keys.
- Gemini requests are spaced at least 4.5 seconds apart (13.33 RPM). Both Sarvam models share one 1.25-second limiter, so combined requests stay at or below 48 RPM under the 55 RPM account cap. Transient errors retry with exponential backoff, and failed request rows are preserved but not scored.

## Blind evaluation

A fresh `gpt-6.2-sol` high-reasoning agent receives the 100 responses under randomized condition labels. It sees prompts, study context, mode, and answers, but not model identity, provider, reasoning setting, latency, or token usage. The single-turn rubric scores context accuracy (25), intent completion (15), explanation/reasoning (20), mode fit (15), useful examples/application (10), clarity (10), and calibration (5). Teaching answers also receive a separate 0–100 active-learning score. The judge reports mean and median by condition and mode, factor means, matched case comparisons, teaching-usefulness scores, and serious error flags.

This small run is directional: ten prompts per condition, only five subject contexts, one sample per prompt/configuration, and one model judge. Streaming timings are client- and network-specific. There is no true off-vs-on comparison for Gemini or GLM.
