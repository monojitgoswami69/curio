# Curio LLM benchmark: standard chat vs teaching mode

## Objective
Compare the same three hosted chat models in two distinct modes: (A) a direct, natural standard chatbot and (B) a dedicated teaching tutor with explicit scaffolding behavior. The target is answer quality and teaching usefulness in Curio, not provider marketing claims.

## Experimental matrix

- Models: Google `gemini-3.5-flash-lite`; Sarvam `deepseekv4.1-flash-1017`; Sarvam `glm5.3-flash`.
- Modes: `standard` and `teaching`, using the exact system prompts in `prompts.json`.
- Contexts: five unrelated OpenStax books/subjects (mechanics, cell biology, microeconomics, psychology, calculus). `scenarios.json` contains short paraphrased study notes, source sections/links, and the exact student turns.
- Conversation count: 3 models × 2 modes × 5 contexts = **30 chats**.
- Each chat: **10 fixed user turns**, in a single persistent conversation history; **300 expected completions**.
- Every model receives the same context and user-turn sequence for a given mode/context. The two modes receive identical student turns. No retrieved context changes between models.

## Generation controls

- Temperature 0.4; maximum output budget 4,096 tokens per answer; no tools, search, or external retrieval. This is a ceiling, not a target answer length.
- Set Gemini thinking level to `LOW`; set Sarvam DeepSeek and GLM Flash reasoning effort to `low`. These are provider-specific controls chosen to keep reasoning effort comparably low; API defaults differ.
- Keep full chat history within each 10-turn session. Start each context/mode session from a fresh conversation.
- Retry transient HTTP/network failures up to five attempts with exponential backoff; successful responses are the only ones included in the blind transcript. Record failures separately.
- Gemini requests start at least 4.25 seconds apart (14.12 RPM, below the user's strict 15 RPM cap). Total planned Gemini generation calls: 100, below the stated 500/day cap.
- Sarvam calls start at least 1.30 seconds apart per model (46.2 RPM, below the 55 RPM limit previously supplied by the user).
- Save each response, timestamp, provider round-trip latency, retry-inclusive duration, usage tokens, attempt/status, mode, context ID, and turn ID. Deliberate RPM pacing is excluded from response timing. Since all calls are non-streaming, time-to-first-token (TTFT) is not measured. Keys are loaded only at runtime and never stored in results.

## Blind evaluation

One independent agent, configured as `gpt-6.2-sol` with high reasoning, will score anonymized transcripts. It receives randomized model labels A/B/C, mode, context, student messages, and answers. It does not receive provider names, API metadata, latency, token usage, or the label mapping.

The judge will score each turn on a 0–100 scale using these weighted factors (sum 100):

| Factor | Weight |
|---|---:|
| Factual correctness and fidelity to supplied context | 25 |
| Intent recognition and completion of the requested task | 15 |
| Quality of explanation, reasoning, and transfer | 15 |
| Mode fit: direct and natural in standard mode; effective thinking-oriented teaching without withholding answers in teaching mode | 15 |
| Adaptation to the student's previous turns and continuity | 10 |
| Useful analogy, real-world example, or application | 10 |
| Clarity and organization | 5 |
| Calibration, uncertainty, and handling gaps in the notes | 5 |

The judge must use transcript evidence, flag serious errors, and separately score Socratic/active-learning usefulness for teaching mode. A session score is the mean of its ten turn scores. Report model×mode means and medians across five chats, per-factor scores, context-by-context results, and paired teaching-minus-standard deltas. Treat five contexts as a useful pilot, not proof of universal model superiority.

## Interpretation limits

This tests text-only, context-grounded, scripted tutoring conversations—not live student adaptation, actual Curio retrieval/citations, safety/jailbreak robustness, long-term learning gains, concurrent load, or full application latency. The judge is one model, so blind scores are informed evaluation rather than objective ground truth. Provider results can vary across runs.

## Source books

- OpenStax, *University Physics, Volume 1*, Sections 7.1, 7.2, 8.1.
- OpenStax, *Biology 2e*, Sections 5.2–5.3.
- OpenStax, *Principles of Economics 3e*, Sections 3.1–3.3.
- OpenStax, *Psychology 2e*, Sections 8.1 and 8.3.
- OpenStax, *Calculus Volume 1*, Sections 3.1, 3.3, 3.6.

The notes in the contexts are paraphrased, not copied textbook chapters. Verify source availability and section links before citing in a public report.

## Pilot excluded from scoring

An initial partial run used a 1,200-token output ceiling. At C2-standard turn 4, DeepSeek returned HTTP 200 with no visible answer, showing that this cap can produce an unusable completion. Raw pilot rows are retained under `results/pilot_1200/`; they are diagnostic only and are excluded from all final scores. The scored run uses a uniform 4,096-token ceiling and counts a successful HTTP response with empty visible content as a completed turn, so it remains in the transcript for the judge to score.
