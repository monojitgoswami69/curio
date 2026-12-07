# Textbook exact-chunk retrieval benchmark v1

This benchmark corrects the earlier page-level scoring mistake. It contains **122 cases**: 102 answerable physics questions and 20 questions whose answers are absent from this textbook. The answerable items target exact chunks in the same 2,470-chunk OpenStax University Physics Volume 1 corpus used for the embedding-model comparison.

## What counts as a hit

For an answerable case, a hit at k requires one of that case’s explicitly listed `gold_chunk_ids` to occur in the top k ranked results. A neighboring chunk, another chunk on the same PDF page, a related passage, or a same-chapter result is a miss unless it is separately listed as a gold because it independently contains the cited evidence. Page-level tolerance is never applied.

Each case includes a verbatim, whitespace-normalized `gold_evidence_quote` and an expected concise answer. Exact copies of a full evidence quote in other chunks are added as co-golds. Questions are written to target the cited textbook fact or worked example. Questions with no textbook answer have an empty gold list and are reported separately; they do not enter answerable Hit@k or MRR denominators.

The quote and chunk-ID consistency checks are automated. The qrels have been manually checked against the cited passages. Exact quote duplicates are included, but semantically equivalent paraphrases elsewhere in the book may still need additional qrels. For high-stakes model selection, adjudicate the provided cases with a second reviewer and add any independently sufficient chunks before treating the numbers as exhaustive gold-standard scores.

## Corpus and attribution

- Source: *University Physics, Volume 1*, Samuel J. Ling, Jeff Sanny, and Bill Moebs, OpenStax/Rice University, 2016.
- License: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).
- Source record: [OpenStax/eCampusOntario repository record](https://openlibrary-repo.ecampusontario.ca/jspui/handle/123456789/432?mode=full).
- The included extracted text is provided under that license; retain this attribution when redistributing it.
- `corpus_chunks.jsonl` stores stable integer chunk IDs, PDF page numbers, chapter metadata, token counts, and extracted text. Its SHA-256 is in `manifest.json`.
- Chunking configuration: 320 tokens with 48-token overlap. The persisted corpus has 2,470 chunks. Do not rebuild with a different extractor, tokenizer, or chunking setup and reuse these qrels: create a new corpus version and remap every case to new IDs.

## Run an embedding model

Use a local model cache; this runner makes no database or API calls. E5 is given its required `query: ` and `passage: ` prefixes automatically when the model name contains `e5`. Other models are unprefixed by default.

```bash
HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
python benchmark/textbook_exact_v1/run_exact_retrieval.py \
  --model intfloat/e5-small-v2 --name e5-small-v2

HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 \
python benchmark/textbook_exact_v1/run_exact_retrieval.py \
  --model sentence-transformers/all-MiniLM-L6-v2 --name all-MiniLM-L6-v2
```

The default device is CPU and default embedding batch size is 32. Supply `--device` and `--batch-size` to compare another execution setup. `--query-prefix` and `--passage-prefix` can set model-specific prefixes. Keep corpus, prefixes, tokenizer settings, and normalization fixed when comparing models.

## Reported measures

For answerable cases the runner reports exact chunk Hit@1/5/10, MRR@10, qrel Recall@1/5/10, and per-chapter/per-category Hit@5. These measure dense first-stage retrieval with cosine similarity over normalized embeddings; they do not test the application’s keyword retrieval, RRF fusion, filters, reranker, prompt construction, generation, citations, or abstention behavior.

The 20 unanswerable cases report top-1 cosine score summaries and top-ranked IDs. Those scores are diagnostic only: no abstention threshold has been calibrated, and a high cosine score alone does not mean the system answered incorrectly. A separate answerability/abstention decision metric needs a defined threshold or generation evaluation.

Embedding timing is measured locally for full-corpus and all-query encoding. It excludes model download/load and all application/service, lexical retrieval, RRF, reranking, and LLM generation time. Do not present it as end-to-end request latency.

## Files

- `cases.jsonl` — query, answerability, exact gold IDs, verbatim evidence, concise answer key, topic metadata.
- `corpus_chunks.jsonl` — the stable retrieval corpus.
- `manifest.json` — source/license, hashes, corpus and case counts, chunk configuration, and annotation status.
- `run_exact_retrieval.py` — reusable local evaluator.
- `results/` — raw model summaries and per-case top-10 rankings; add one file pair per evaluated model and retain them unchanged.
