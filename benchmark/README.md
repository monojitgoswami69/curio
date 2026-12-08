# Benchmark archive and reports

This folder contains Curio's benchmark reports, methods, reusable runners, datasets, and raw results. Benchmark artifacts are research records; they are not part of the production runtime.

## Reports

| Area | Main report or entry point | Supporting material |
|---|---|---|
| Project evaluation | [Phase II empirical validation](project_evaluation/REPORT.md) | Shared run metadata, checks, and retrieval evaluation data are in [`results/`](results/) and [`datasets/`](datasets/). |
| LLM teaching mode | [Teaching evaluation report](llm_teaching_eval/FINAL_REPORT.md) | Design, prompts, scenarios, blind rubric, transcripts, and scored results are in [`llm_teaching_eval/`](llm_teaching_eval/). |
| LLM reasoning and streaming | [Reasoning and streaming report](llm_reasoning_streaming/FINAL_REPORT.md) | Design, rubric, transcripts, and timing results are in [`llm_reasoning_streaming/`](llm_reasoning_streaming/). |
| Chunking and chapter detection | [Multi-book benchmark](multibook_chunking/README.md) | Runner and generated results are alongside the report. |
| Embedding and reranking | [RAG configuration report](rag_matrix/REPORT.md) · [PyTorch/ONNX comparison](rag_matrix/ONNX_COMPARISON.md) | Synthetic corpus, configurations, and raw results are in [`rag_matrix/`](rag_matrix/). |
| Exact-chunk retrieval | [Benchmark guide](textbook_exact_v1/README.md) · [Hybrid/reranker findings](textbook_exact_v1/HYBRID_RERANKER_RESULTS.md) | Attribution, cases, corpus, runners, and model results are in [`textbook_exact_v1/`](textbook_exact_v1/). |

## Archived code

[`legacy_embedding_service/`](legacy_embedding_service/README.md) contains the retired standalone embedding service only to reproduce historical benchmark runs. It is not a supported deployment target; the active AI backend is [`../optimized-worker/`](../optimized-worker/DEPLOYMENT.md).

## Organization

- `project_evaluation/` — overall Phase II empirical report.
- `llm_teaching_eval/`, `llm_reasoning_streaming/` — model quality and latency evaluations.
- `multibook_chunking/`, `textbook_exact_v1/` — chunking, chapter structure, and retrieval studies.
- `rag_matrix/` — embedding model, reranker, runtime, and memory comparisons.
- `datasets/`, `results/` — shared evaluation inputs and recorded outputs.
- `legacy_embedding_service/` — archived benchmark implementation.
