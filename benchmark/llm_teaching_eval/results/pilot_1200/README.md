# Excluded 1,200-token pilot

This pilot is retained for diagnosis and is excluded from all scored results.

- Gemini: 100 visible responses captured.
- GLM Flash: 100 visible responses captured.
- DeepSeek: 83 visible responses; the endpoint returned HTTP 200 without visible answer content at C2, standard mode, turn 4, so that provider worker stopped to preserve conversation integrity.
- Raw rows are in `raw_results.jsonl`. No judge received them.

The pilot used a 1,200-token output ceiling, which proved too restrictive for a fair comparison when provider reasoning tokens consume the same response budget. The final run uses a uniform 4,096-token ceiling and retains successful empty-content responses for blind scoring.
