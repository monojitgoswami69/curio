# Curio chatbot and teaching mode benchmark

**Run date:** 8 December 2026
**Scope:** model response quality under two system prompts, plus client-observed API timing and token usage.

## Executive result

The blind evaluator ranked **DeepSeek V4.1 Flash 1017 highest in both modes**: 98.11/100 in standard chat and 96.53/100 in teaching mode. Gemini 3.5 Flash-Lite was second (96.93 and 95.36); GLM 5.3 Flash was third (94.30 and 93.54).

The custom teaching prompt produced useful active-learning behavior, but it did **not** improve the overall weighted score over standard mode for any model. Its separate teaching-usefulness scores were highest for DeepSeek (87.6/100), followed by Gemini (81.8) and GLM (80.4). The scores support trying the teaching mode, with a shorter and more selective question style; they do not show that the tested prompt is already better than standard chat overall.

## Corpus and procedure

- Five short, paraphrased study-context sets from five distinct OpenStax subjects: mechanics, cell biology, microeconomics, psychology, and calculus. The source sections include [University Physics: Work](https://openstax.org/books/university-physics-volume-1/pages/7-1-work), [Biology 2e: Passive Transport](https://openstax.org/books/biology-2e/pages/5-2-passive-transport), [Principles of Economics: Demand, Supply, and Equilibrium](https://openstax.org/books/principles-economics-3e/pages/3-1-demand-supply-and-equilibrium-in-markets-for-goods-and-services), [Psychology 2e: How Memory Functions](https://openstax.org/books/psychology-2e/pages/8-1-how-memory-functions), and [Calculus: The Chain Rule](https://openstax.org/books/calculus-volume-1/pages/3-6-the-chain-rule).
- Each context was tested in both modes, with ten scripted student turns in one persistent conversation. This is 3 models × 5 contexts × 2 modes = **30 chats and 300 scored answers**. Each model completed 10 chats and 100 scored answers.
- All models received the same context and turn sequence per condition. Shared grounding rules were identical; the standard and teaching mode instructions differed. The teaching prompt asked the model to answer clearly while scaffolding reasoning, using useful examples, and asking at most one focused question when appropriate.
- Settings: temperature 0.4, 4,096-token output ceiling, low reasoning effort (Gemini thinking level LOW; Sarvam reasoning effort low), full chat history within each chat, no tools, browsing, or live retrieval.
- Gemini request starts were paced at least 4.25 seconds apart (maximum 14.12 RPM), below the user's stated 15 RPM ceiling. Sarvam model calls were paced at least 1.3 seconds apart (46.2 RPM), below the stated 55 RPM ceiling.
- A separate `gpt-6.2-sol` high reasoning subagent scored the anonymized transcripts against the supplied context and rubric. It did not receive provider names, timing, token usage, cost, or the label mapping. The mapping was applied only after scoring.

## Blind quality results

Mean and median are across the five subject-level conversation scores for each model and mode. Scores are out of 100.

| Model | Blind label | Standard mean | Standard median | Teaching mean | Teaching median | Teaching-usefulness mean |
|---|---|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash 1017 | C | **98.11** | 97.86 | **96.53** | 97.28 | **87.60** |
| Gemini 3.5 Flash-Lite | A | 96.93 | **98.35** | 95.36 | 95.89 | 81.80 |
| GLM 5.3 Flash | B | 94.30 | 96.03 | 93.54 | 94.56 | 80.40 |

Unblinded mapping: A = Gemini 3.5 Flash-Lite (`gemini-3.5-flash-lite`); B = GLM 5.3 Flash (`glm5.3-flash`); C = DeepSeek V4.1 Flash 1017 (`deepseekv4.1-flash-1017`).

| Model | Teaching minus standard mean | Subjects higher / lower | Serious flags across 100 answers |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash 1017 | −1.59 | 1 / 4 | 3 |
| Gemini 3.5 Flash-Lite | −1.57 | 1 / 4 | 4 |
| GLM 5.3 Flash | −0.75 | 2 / 3 | 14 |

The judge's 21 serious flags were substantive factual, source-boundary, or teaching-instruction issues, not failed API calls. Most GLM flags concerned membrane transport, including contradictory or reversed osmosis directions, plus overlong/leading teaching prompts. Gemini had isolated contradictions in osmosis, kinetic-energy explanations, and memory interference. DeepSeek's few flags were context-specific teaching errors around mechanics, memory interference, and a calculus explanation.

DeepSeek had the highest mean in all eight factors in standard mode. In teaching mode it led seven factors; Gemini led clarity/organization (92.94 versus DeepSeek's 89.28). This matches the qualitative note that DeepSeek's teaching answers were strong but could be more concise.

Subject wins varied. DeepSeek led standard mode in mechanics, cell biology, microeconomics, and psychology; Gemini led calculus. In teaching mode, DeepSeek led mechanics, cell biology, and microeconomics; GLM led psychology and calculus. Several of those leads were narrow, and Gemini was within one point of the high score in a few conditions.

## Timing and token usage

Latency is the client-observed HTTP round-trip for the successful response attempt. The intentional rate-limit wait is excluded. `p95` is nearest-rank over 50 answers in each mode. These APIs were called non-streaming, so TTFT was not measured.

| Model | Mode | Mean | Median | p95 | Min–max |
|---|---|---:|---:|---:|---:|
| Gemini 3.5 Flash-Lite | Standard | 8.63 s | 8.28 s | 16.07 s | 1.79–27.21 s |
| Gemini 3.5 Flash-Lite | Teaching | 6.70 s | 6.14 s | 12.86 s | 1.81–17.15 s |
| DeepSeek V4.1 Flash 1017 | Standard | 2.12 s | 1.78 s | 3.76 s | 0.67–13.50 s |
| DeepSeek V4.1 Flash 1017 | Teaching | 2.97 s | 2.34 s | 6.46 s | 0.73–9.02 s |
| GLM 5.3 Flash | Standard | 1.86 s | 1.78 s | 2.87 s | 0.56–3.43 s |
| GLM 5.3 Flash | Teaching | 2.61 s | 2.49 s | 4.81 s | 1.02–5.14 s |

Two Gemini turns initially encountered HTTP 503 “high demand” responses. Each failed request sequence is preserved in the raw data, and both turns were later completed successfully. The two failed sequences used three attempts apiece. After those events, the retry maximum was raised to five with exponential backoff; prompts and generation settings stayed the same. The blind evaluation saw only eventual successful answers. These outage attempts are excluded from the latency table and listed separately in the performance summary. The smoke check, excluded pilot, and scored run together used 229 Gemini API requests, below the user's stated 500/day limit.

| Model | Input tokens | Output tokens | Estimated Sarvam cost for 100 answers |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash 1017 | 194,616 | 46,837 | ₹5.30 |
| GLM 5.3 Flash | 200,624 | 31,173 | ₹4.11 |
| **Sarvam total** | **395,240** | **78,010** | **₹9.41** |
| Gemini 3.5 Flash-Lite | 164,445 | 20,453 | Not estimated; run used the user's stated free-tier quota |

Sarvam estimates use the current public per-million-token rates of ₹14/₹55 for DeepSeek and ₹13.5/₹45 for GLM; the catalog marks DeepSeek's rate as introductory. These are list-price estimates, exclude taxes/account-specific billing, and use successful-response token usage. See [Sarvam's model and pricing catalog](https://docs.sarvam.ai/api/token-factory/models). Google confirms the exact Gemini model identifier and token limits in its [model documentation](https://aistudio.google.com/docs/models/gemini-3.5-flash-lite).

## Recommendation

For the tested prompts and contexts, **DeepSeek is the strongest quality choice in both standard and teaching mode**. Its teaching-usefulness score is also the highest, despite the overall teaching score being 1.59 points below its standard score. GLM was fastest and cost about ₹1.19 less for these 100 answers, but its lower quality and larger number of serious flags make it the weaker choice when correctness matters most. Gemini stayed within the stated free quota but was slower and scored between DeepSeek and GLM.

Keep standard chat as the default for direct answers. Offer teaching mode as a separate, opt-in interaction style, and tune it to ask fewer, more targeted questions and to avoid unnecessary verbosity. In particular, the GLM teaching prompt did not reliably prevent confusing or contradictory explanations in biology.

## Limitations

- This is five independent subject contexts, with one scripted conversation per model/mode/context and no repeated sampling. Ten turns in a chat are dependent observations; the independent context sample is five, so small score differences are descriptive, not statistically decisive.
- The evaluator was one model judge. Blindness reduces identity bias but does not make its judgments ground truth; a human review of flagged turns is sensible before choosing a production default.
- Contexts were concise, paraphrased study packets based on source sections, not full textbook ingests or live Curio retrieval results. This does not evaluate retrieval recall, citations, OCR, file ingestion, concurrency, or end-to-end application latency.
- The benchmark used fixed prompts and no web/tools. Results may differ with other subjects, student behavior, model versions, or generation settings.

## Files

- [Blind scoring data](results/blind_scores.json)
- [Blind evaluation report](results/blind_eval_report.md)
- [Performance and corpus validation summary](results/performance_summary.json)
- [Exact prompts and benchmark design](DESIGN.md), [prompt text](prompts.json), and [scenario/context corpus](scenarios.json)
- [Raw scored-run responses](results/raw_results.jsonl); [excluded 1,200-token pilot](results/pilot_1200/)
