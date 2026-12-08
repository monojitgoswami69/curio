# Chapter outline and retrieval-scope benchmark

Run from the repository root:

```sh
python3 benchmark/textbook_exact_v1/chapter_structure/benchmark.py
```

The script uses the existing OpenStax *University Physics Volume 1* benchmark corpus (2,470 chunks, 1,018 source pages) and the persisted E5-small-v2 similarity matrix. It does not download the book or recompute embeddings. Predicted chapter labels come only from the first stored chunk on each page; the corpus's `chapter` metadata is used afterward as gold for scoring.

## Chapter detection

| Measure | Result |
| --- | ---: |
| Gold / detected chapters | 17 / 17 |
| Exact start-page matches | 17 / 17 |
| Boundary precision / recall | 100% / 100% |
| Chunk assignment accuracy, including front matter | 100% |

All predicted boundaries match the gold starts: pages 15, 53, 117, 169, 219, 279, 343, 375, 413, 491, 563, 605, 653, 709, 769, 815, and 875. The detector labels all 17 as `text_heading`; the complete source PDF/bookmark tree was not available for this run.

## Retrieval comparison

The same stored dense E5 scores are ranked with no chapter filter and with each case's labeled chapter treated as the learner's explicit selection. This tests the filter after a learner chooses a chapter; it does not test automatic chapter inference from question wording.

| Metric on 102 answerable cases | Unscoped | Selected chapter | Change |
| --- | ---: | ---: | ---: |
| Exact Hit@1 | 47.1% | 50.0% | +2.9 pp |
| Exact Hit@5 | 77.5% | 82.4% | +4.9 pp |
| Exact Hit@10 | 91.2% | 96.1% | +4.9 pp |
| Exact Hit@15 | 95.1% | 97.1% | +2.0 pp |
| Gold chunk recall@10 | 76.4% | 81.6% | +5.2 pp |
| MRR@10 | 0.609 | 0.649 | +0.040 |

## Interpretation and limits

The feature is worth keeping for navigation and focused study, and chapter scope improves retrieval on this book's existing cases. It does not materially alter embeddings or ranking within the selected chapter; it removes out-of-chapter candidates before ranking. All 102 answerable cases had chapter labels, so this benchmark does not characterize whole-document or unanswerable queries. The benchmark is a single book with explicit, clean opening-page headings; the perfect detection result is not evidence of 100% accuracy on arbitrary PDFs. Re-index existing documents after applying the schema migration to populate their outline and chapter links.

Machine-readable output: [`results.json`](results.json). Detector implementation: [`optimized-worker/worker/chapters.py`](../../../optimized-worker/worker/chapters.py).
