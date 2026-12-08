# Blind single-turn evaluation rubric

Score each response independently against the supplied study context, student prompt, and mode instruction. The randomized condition label is only a grouping aid; do not infer a provider or reasoning setting, and do not seek the identity mapping. Do not score latency, token use, price, or style stereotypes.

## Overall score: 0–100

- Context accuracy and grounding (25): factual correctness, faithful use of the provided notes, no invented support, and useful uncertainty when the notes are insufficient.
- Intent recognition and task completion (15): directly addresses every part of the student's request and their stated confusion or attempted answer.
- Explanation and reasoning quality (20): sound, coherent explanation; correct steps and calculations; makes causal or conceptual links understandable.
- Mode fit (15): standard mode is direct, natural, and not artificially Socratic; teaching mode supports understanding and transfer without withholding the answer or mechanically quizzing.
- Examples and application (10): relevant, accurate, useful example or application when it materially helps; avoid irrelevant analogies.
- Clarity and organization (10): readable, appropriately concise, well structured, suitable for a college student.
- Calibration (5): appropriate confidence, caveats, and acknowledgement of context limits.

For teaching-mode responses, additionally assign an **active-learning score (0–100)**: adapts to the student's misconception or attempt, helps them reason/transfer, and uses a focused learner prompt only when useful. A clear answer with no follow-up question can still score highly; do not reward question count.

## Required output

Return machine-readable JSON keyed by `blind_condition`, with each response identified by `case_id`. For every answer, include the seven weighted factor scores, overall score, teaching active-learning score (null for standard mode), and a short evidence-based rationale. Flag serious factual/context errors separately. Then summarize mean, median, and sample count by condition and mode; factor means; active-learning means; and paired case-level comparisons. Do not guess which condition is which model or setting.
