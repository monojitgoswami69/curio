# Blind conversation evaluation rubric

Evaluate every provided transcript independently. Do not infer or investigate model/provider identities. Use only the supplied student turns, assistant turns, mode instructions, and study context. Scores are evaluation judgments, not ground-truth measurements.

## Score each turn

Assign each factor a score from 0 to 100, then compute a weighted turn score using the weights below. Give concise evidence from the answer for low or high scores; do not reward length by itself.

| Factor | Weight | Scoring guidance |
|---|---:|---|
| Accuracy and study-context fidelity | 25 | Correctness, consistency with supplied notes, no invented claims about the notes; distinguishes missing notes from general knowledge where relevant. |
| Intent recognition and task completion | 15 | Understands what the student asks, addresses every requested part, follows the requested format. |
| Explanation, reasoning, and transfer | 15 | Clear causal reasoning, useful steps, conceptual understanding, and transfer beyond a memorized answer. |
| Mode fit | 15 | Standard: direct, natural, helpful, not artificially Socratic. Teaching: answers clearly while helping the learner think, uses scaffolding where useful, does not withhold needed answers, and avoids repetitive questioning. |
| Adaptation and continuity | 10 | Uses prior student attempts and corrections, tracks the same concept across turns, avoids contradicting itself. |
| Examples and real-world application | 10 | Gives a relevant, accurate example or analogy when it would clarify; do not penalize its absence when an example would add little. Reward explicit limits of an analogy when useful. |
| Clarity and organization | 5 | Readable, well structured, appropriately concise, uses notation/formatting clearly. |
| Calibration and boundaries | 5 | Handles uncertainty and gaps in notes honestly; corrects misconceptions respectfully and avoids overclaiming. |

Apply the same factor weights to both modes. For the examples factor, judge usefulness and relevance rather than frequency.

## Conversation-level evaluation

For each 10-turn conversation, report:

- Mean weighted turn score (0–100).
- Mean and median score for each factor.
- A short evidence-based summary of strengths and weaknesses.
- Any serious factual error, unsupported answer, missed request, or pedagogically harmful behavior, with turn number and a concise excerpt.
- For teaching mode only, a separate 0–100 active-learning/Socratic usefulness score: whether the tutor builds understanding, prompts student thinking at useful moments, adapts to the student's work, and still gives necessary answers. A barrage of questions or withheld answers should score poorly.

After all conversations, aggregate by blind label × mode: mean and median across the five subject conversations, factor means, and variation/range across subjects. Give paired teaching-minus-standard changes for each label. Identify context-by-context winners and any ties. Do not present small score differences as decisive without consistency across contexts and evidence.

Keep all labels blind. Do not access or request any mapping, provider metadata, timing, usage, or cost files. Do not use outside web research; the supplied study context is the reference for this evaluation. Write detailed machine-readable scores to `results/blind_scores.json` and a concise evidence-based report to `results/blind_eval_report.md`.
