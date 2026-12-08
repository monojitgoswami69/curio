# Blind benchmark judgment

All 100 responses were scored across 10 blinded conditions. Each condition has five standard and five teaching responses. Overall scores sum the seven rubric factors. Teaching active learning is a separate score. The five prompts were each evaluated in both modes by one judge.

## Overall scores by condition and mode

| Condition | Overall mean | Overall median | Standard mean | Standard median | Teaching mean | Teaching median | Teaching active-learning mean |
|---|---:|---:|---:|---:|---:|---:|---:|
| C01 | 91.40 | 97 | 89.00 | 97 | 93.80 | 97 | 88.00 |
| C02 | 97.90 | 99 | 98.60 | 99 | 97.20 | 98 | 90.40 |
| C03 | 88.30 | 92.5 | 88.60 | 96 | 88.00 | 90 | 74.80 |
| C04 | 95.60 | 96.5 | 95.20 | 96 | 96.00 | 97 | 89.60 |
| C05 | 98.30 | 99 | 98.00 | 97 | 98.60 | 99 | 92.20 |
| C06 | 95.10 | 97.5 | 97.20 | 98 | 93.00 | 97 | 83.00 |
| C07 | 98.10 | 98.5 | 98.80 | 99 | 97.40 | 97 | 91.80 |
| C08 | 96.40 | 97.5 | 95.40 | 97 | 97.40 | 99 | 93.00 |
| C09 | 90.60 | 96.5 | 90.00 | 97 | 91.20 | 96 | 88.60 |
| C10 | 88.00 | 95 | 85.20 | 94 | 90.80 | 96 | 86.60 |
| All conditions | 93.97 | 97 | 93.60 | 97.5 | 94.34 | 97 | 87.80 |

C05 had the highest combined mean and teaching mean. C07 had the highest standard mean. C08 had the highest teaching active-learning mean.

## Weighted factor means

| Factor | Maximum | All (n=100) | Standard (n=50) | Teaching (n=50) |
|---|---:|---:|---:|---:|---:|
| Context accuracy and grounding | 25 | 23.93 | 23.72 | 24.14 |
| Intent recognition and task completion | 15 | 14.51 | 14.32 | 14.70 |
| Explanation and reasoning quality | 20 | 18.72 | 18.54 | 18.90 |
| Mode fit | 15 | 14.02 | 14.08 | 13.96 |
| Examples and application | 10 | 9.39 | 9.40 | 9.38 |
| Clarity and organization | 10 | 8.80 | 8.90 | 8.70 |
| Calibration | 5 | 4.60 | 4.64 | 4.56 |

Working through the student's own scenario earned application credit when it made the reasoning clearer. Focused transfer questions could raise active-learning scores. Clear explanations that supported transfer also earned credit without a question.

## Paired case comparisons

Across 50 matched prompt and condition pairs, teaching averaged 0.74 points higher and the median paired difference was 0. Teaching scored higher on 20 pairs, standard scored higher on 23, and 7 tied.

The three highest combined means, C05, C07 and C02, were within 0.40 points of one another. When paired on identical cases, C05 scored higher than C07 on three cases, tied on four, and scored lower on three. C05 scored higher than C02 on four cases, tied on four, and scored lower on two. The median paired gap was zero in each comparison among these three conditions.

The largest pooled mode gap was 5.30 points on the cart problem, where teaching averaged 88.30 and standard averaged 83.00. The derivative problem showed a 5.20-point teaching advantage. These are descriptive comparisons on this prompt set.

## Serious errors and incomplete responses

Eleven responses had a serious factual or context error. Six occurred on the cart problem, four on the derivative problem and one on the simultaneous-shifts problem. The most common issues were contradictions about the student's arithmetic and incorrect identification of which part of the derivative the student had already computed correctly.

- `C01` / `C1-standard` and `C06` / `C2-teaching` cut off mid-explanation.
- `C03` / `C1-teaching` asked the student to compute the net work without supplying the requested result.
- `C08` / `C1-teaching` asked whether a result would be above or below 16 J in a case where it equals 16 J.

The [response-level JSON](blind_scores.json) includes all rationales and flags, factor means for each condition and mode, all 45 condition-pair comparisons across identical case IDs, and all 50 matched mode comparisons.
