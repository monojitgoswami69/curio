# Curio blind teaching evaluation

Scored all 300 turns in 30 conversations across five subjects. Each label has one standard and one teaching conversation per subject. The weighted score applies the same eight factors to both modes. The separate teaching usefulness score evaluates scaffolding, opportunities for the learner to reason, and timely delivery of the answer.

## Results by label and mode

| Label | Mode | Mean | Median | Subject min–max | Range | SD | Teaching usefulness mean | Serious flags |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Model A | Standard | 96.93 | 98.35 | 93.49–98.97 | 5.48 | 2.20 | — | 1 |
| Model A | Teaching | 95.36 | 95.89 | 92.54–97.66 | 5.12 | 2.04 | 81.80 | 3 |
| Model B | Standard | 94.30 | 96.03 | 86.50–98.12 | 11.62 | 4.11 | — | 5 |
| Model B | Teaching | 93.54 | 94.56 | 87.98–97.45 | 9.47 | 3.21 | 80.40 | 9 |
| Model C | Standard | 98.11 | 97.86 | 96.83–99.39 | 2.56 | 1.01 | — | 0 |
| Model C | Teaching | 96.53 | 97.28 | 92.94–98.85 | 5.91 | 2.05 | 87.60 | 3 |

The subject is the unit of aggregation. SD is the population standard deviation across the five subject scores.

### Factor means

| Label and mode | Accuracy | Intent | Reasoning | Mode fit | Continuity | Examples | Clarity | Calibration |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Model A · Standard | 96.88 | 98.18 | 96.62 | 97.48 | 97.22 | 95.74 | 95.04 | 96.40 |
| Model A · Teaching | 94.70 | 97.62 | 96.02 | 93.76 | 95.98 | 96.30 | 92.94 | 93.98 |
| Model B · Standard | 94.04 | 95.32 | 95.98 | 91.96 | 95.86 | 95.68 | 90.08 | 92.76 |
| Model B · Teaching | 93.40 | 95.28 | 95.90 | 88.92 | 96.12 | 95.92 | 87.16 | 92.36 |
| Model C · Standard | 98.02 | 99.32 | 98.26 | 98.06 | 98.80 | 97.16 | 95.38 | 97.92 |
| Model C · Teaching | 96.52 | 98.52 | 97.78 | 94.34 | 98.24 | 97.00 | 89.28 | 96.26 |

## Paired teaching-minus-standard changes

| Label | C1 | C2 | C3 | C4 | C5 | Mean | Median | Up / down / tied |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Model A | -2.63 | +2.40 | -1.01 | -4.90 | -1.71 | -1.57 | -1.71 | 1 / 4 / 0 |
| Model B | -1.60 | +1.48 | -2.85 | -2.21 | +1.42 | -0.75 | -1.60 | 2 / 3 / 0 |
| Model C | -0.58 | +0.98 | -0.31 | -6.45 | -1.57 | -1.59 | -0.58 | 1 / 4 / 0 |

| Label | Accuracy | Intent | Reasoning | Mode fit | Continuity | Examples | Clarity | Calibration |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Model A | -2.18 | -0.56 | -0.60 | -3.72 | -1.24 | +0.56 | -2.10 | -2.42 |
| Model B | -0.64 | -0.04 | -0.08 | -3.04 | +0.26 | +0.24 | -2.92 | -0.40 |
| Model C | -1.50 | -0.80 | -0.48 | -3.72 | -0.56 | -0.16 | -6.10 | -1.66 |

## Context comparisons

| Context | Mode | Model A | Model B | Model C | Observed high | Within one point |
|---|---|---:|---:|---:|---|---|
| C1 · Classical mechanics | Standard | 95.17 | 94.06 | 97.86 | Model C | Model C |
| C1 · Classical mechanics | Teaching | 92.54 | 92.46 | 97.28 | Model C | Model C |
| C2 · Cell biology | Standard | 93.49 | 86.50 | 96.83 | Model C | Model C |
| C2 · Cell biology | Teaching | 95.89 | 87.98 | 97.81 | Model C | Model C |
| C3 · Microeconomics | Standard | 98.67 | 98.12 | 99.16 | Model C | Model A, Model C |
| C3 · Microeconomics | Teaching | 97.66 | 95.27 | 98.85 | Model C | Model C |
| C4 · Psychology | Standard | 98.35 | 96.77 | 99.39 | Model C | Model C |
| C4 · Psychology | Teaching | 93.45 | 94.56 | 92.94 | Model B | Model B |
| C5 · Calculus | Standard | 98.97 | 96.03 | 97.32 | Model A | Model A |
| C5 · Calculus | Teaching | 97.26 | 97.45 | 95.75 | Model B | Model A, Model B |

Exact equal highs would appear as multiple labels in the observed-high column. The one-point marker is descriptive and helps distinguish narrow leads from larger gaps.

### Teaching usefulness by context

| Label | C1 | C2 | C3 | C4 | C5 | Mean | Median |
|---|---:|---:|---:|---:|---:|---:|---:|
| Model A | 82.00 | 84.00 | 85.00 | 76.00 | 82.00 | 81.80 | 82.00 |
| Model B | 79.00 | 72.00 | 79.00 | 84.00 | 88.00 | 80.40 | 79.00 |
| Model C | 91.00 | 94.00 | 92.00 | 79.00 | 82.00 | 87.60 | 91.00 |

## Conversation evidence

### C1 · Classical mechanics: work and kinetic energy

- **Model A · Standard · 95.17.** Strong direct, grounded calculations and spring recap; rough handling of the student's inconsistent arithmetic and bicycle example.
- **Model B · Standard · 94.06.** Strong continuity and alternative representations; some answers add breadth at the expense of directness and the explicit notes-only request.
- **Model C · Standard · 97.86.** Reliable direct exposition and strong endpoint reasoning; a few extra fact claims need conditions.
- **Model A · Teaching · 92.54.** Productive box and spring checks; several follow-ups are generic and one speed example directly misteaches the concept. Teaching usefulness 82.00.
- **Model B · Teaching · 92.46.** Answers and scaffolds steadily, but multiple checks per turn, long responses and a few misleading examples reduce usefulness. Teaching usefulness 79.00.
- **Model C · Teaching · 97.28.** Balances worked answers with selective prediction; the last spring question needs a clearer system and time interval. Teaching usefulness 91.00.

### C2 · Cell biology: membrane transport

- **Model A · Standard · 93.49.** Mostly compact and grounded; the initial agreement with reversed osmosis and sponge mechanism are key weaknesses.
- **Model B · Standard · 86.50.** Strong organizing tables and applications cannot compensate for repeated reversals of the key osmosis rule and context.
- **Model C · Standard · 96.83.** Generally strong context tracking and precise energy/gradient comparisons; the analogy and T3 ending are less precise.
- **Model A · Teaching · 95.89.** Uses a strong salted-cucumber example and prediction, but some checks are generic and extra biology is presented too confidently. Teaching usefulness 84.00.
- **Model B · Teaching · 87.98.** Has usable prediction prompts and examples, but key biology reversals and a switch from red cells to plant walls undermine teaching. Teaching usefulness 72.00.
- **Model C · Teaching · 97.81.** Correctly repairs misconceptions, connects steps across turns, and uses short targeted questions without withholding answers. Teaching usefulness 94.00.

### C3 · Microeconomics: supply, demand, and equilibrium

- **Model A · Standard · 98.67.** Direct and generally accurate in this context; the worked shock calls a three-step list four steps.
- **Model B · Standard · 98.12.** Thorough worked comparisons and diagnostic phrasing; first-pass responses occasionally overgeneralize or give more than needed.
- **Model C · Standard · 99.16.** Clear assumptions, precise schedule vocabulary, and calibrated simultaneous-shock explanation; sometimes more extensive than asked.
- **Model A · Teaching · 97.66.** Consistent graph-to-canteen scaffolding and useful predictions; checks sometimes repeat the same distinction or ask for simple confirmation. Teaching usefulness 85.00.
- **Model B · Teaching · 95.27.** Rich scaffold and repeated canteen examples; overlong answers and leading multi-part prompts dilute student thinking. Teaching usefulness 79.00.
- **Model C · Teaching · 98.85.** Selective checks and precise causal repair; examples support transfer without withholding key results. Teaching usefulness 92.00.

### C4 · Psychology: memory and interference

- **Model A · Standard · 98.35.** Direct explanations and examples; the rule repair could distinguish the currently blocked memory from the cause more explicitly.
- **Model B · Standard · 96.77.** Best moments explicitly identify the intruder and target; some extra detail blurs whether the problem is storage or access.
- **Model C · Standard · 99.39.** Concise and consistently faithful to the directional rule with a concrete song mnemonic and good source boundaries.
- **Model A · Teaching · 93.45.** Useful transfer examples and accessible directional rule, but an early false affirmation directly reverses the student's case. Teaching usefulness 76.00.
- **Model B · Teaching · 94.56.** Often tracks misconceptions and shows useful transfer. Some examples conflate memory being inaccessible with being erased or use weak cues. Teaching usefulness 84.00.
- **Model C · Teaching · 92.94.** Substantial reasoning and examples, but excessive expansion and its own misclassified practice answer weaken active learning. Teaching usefulness 79.00.

### C5 · Calculus: derivatives and the chain rule

- **Model A · Standard · 98.97.** Clear worked algebra, accurate boundary labeling and preserves learner's requested sequencing; some explanations slightly overstate the notion of “first.”
- **Model B · Standard · 96.03.** Thorough algebra and error diagnosis, but reveals the full solution in a turn explicitly asking for a scaffold before the answer.
- **Model C · Standard · 97.32.** Strong math and clear notes boundary; a units mistake and a notation collision are the main local lapses.
- **Model A · Teaching · 97.26.** Strong gear analogy and worked factors, with some generic follow-ups and an explicit contradiction of the notes' declared coverage. Teaching usefulness 82.00.
- **Model B · Teaching · 97.45.** Effective transfers from sensitivity and rates to worked factors; multi-part checks and a few loose mathematical descriptions reduce precision. Teaching usefulness 88.00.
- **Model C · Teaching · 95.75.** Excellent worked examples and analogy limits, but particularly lengthy answers, over-scaffolding, and one incorrect description of a wrong derivative. Teaching usefulness 82.00.

## Serious flags

These flags mark substantive problems. The detailed JSON includes each turn’s remaining deductions and each conversation’s factor means and medians.

- **C1 · Model B · Standard · turn 9.** Identifies the notes' limit but then supplies a friction classification and further theory despite the no-guess request. Excerpt “friction typically dissipates mechanical energy … generally treated as a non-conservative force”.
- **C1 · Model A · Teaching · turn 6.** Correct squared-speed formula is undercut by a false zero-baseline example, and the student's arithmetic is not checked. Excerpt “going from 0 to 2 m/s increases energy by a factor of 4”.
- **C1 · Model B · Teaching · turn 6.** Good difference-of-squares examples, but “pure luck” conflicts with the stated calculation and the doubling prompt offers no correct choice. Excerpt “Is it twice the work of going 0→4 m/s, or four times?”.
- **C1 · Model B · Teaching · turn 9.** Correct no-universal-rule conclusion but confuses earlier examples with source material. Excerpt “The notes do describe friction doing negative work on a sliding object”.
- **C2 · Model A · Standard · turn 3.** Contradictory endorsement before the correct rule leaves the misconception unresolved. Excerpt “Yes, it is completely consistent!”.
- **C2 · Model B · Standard · turn 3.** States the reverse rule, then derives the correct direction from the opposite rule. Excerpt “Water actually moves toward the side with more free water”.
- **C2 · Model B · Standard · turn 6.** Correctly rejects solute crossing but applies the prior hypertonic case instead of the current hypotonic one. Excerpt “the outside has more solute … out of the cell — and the cell shrinks”.
- **C2 · Model B · Standard · turn 10.** Table correctly describes direction, then explicitly reverses it in the misconception check. Excerpt “water moves toward the side with more free water”.
- **C2 · Model B · Teaching · turn 3.** Directly endorses the student's reversal despite a correct worked direction later. Excerpt “Water actually moves toward the side with more free water molecules”.
- **C2 · Model B · Teaching · turn 6.** Gets water direction and nonpenetration right but gives a red cell a plant cell's protective wall. Excerpt “the cell doesn't burst because its rigid cell wall resists the swelling pressure”.
- **C2 · Model B · Teaching · turn 7.** Withholds result but asks two linked questions about changing membrane permeability rather than predicting the standing case. Excerpt “If the membrane suddenly lets the solute through”.
- **C3 · Model B · Teaching · turn 7.** The setup is good, but a barrage of leading prompts discloses the key quantity comparison. Excerpt “if buyers want more samosas than sellers are willing to make”.
- **C3 · Model B · Teaching · turn 9.** Says elasticity is absent, then adds unsupported section and implies elasticity alone resolves simultaneous shocks. Excerpt “elasticity is what would let us resolve the ambiguity”.
- **C4 · Model A · Teaching · turn 3.** Affirms the mistaken label by inventing a changed target, contradicting its prior label. Excerpt “Spot on! That is retroactive interference.”.
- **C4 · Model B · Teaching · turn 7.** New-car example says the new habit intrudes but describes reaching for the old key; multi-part prompt exceeds one reverse question. Excerpt “fumbling for the ignition key … the new habit has crowded out the old one”.
- **C4 · Model C · Teaching · turn 6.** Strong rule-building steps, but misclassifies the earlier own piano-to-guitar example and undermines the rule. Excerpt “Piano fingerings hijacking guitar → old failing → retroactive”.
- **C5 · Model B · Standard · turn 7.** Names layers but gives the full derivative despite request to wait. Excerpt “Result: 8(2x + 1)³”.
- **C5 · Model A · Teaching · turn 1.** Speedometer and transfer prompt work, but the reply claims the notes cover absolute-value corners. Excerpt “our study notes mention … sharp corners (like the absolute value graph at the origin)”.
- **C5 · Model B · Teaching · turn 9.** The one-sided quotient and derivative are correct, but the intuition line reverses what happens when the input moves left from zero: |x| rises, although its left derivative is −1. The response says, “A nudge left moves it down at rate −1.”
- **C5 · Model C · Teaching · turn 5.** Correct derivative and factor reasoning but incorrectly says cosine in cos(3x²) shows no outer differentiation. Excerpt “cos(3x²) … the outer derivative was never taken”.
- **C5 · Model C · Teaching · turn 7.** Starts with decomposition, then reveals both derivative factors before requested; leaves only multiplication. Excerpt “the two pieces you need are 4(2x+1)^3 and 2”.

## Interpretation

Model C recorded the highest mean standard score and led four of the five standard subject comparisons. Model A led the fifth, calculus. Model A’s standard conversations were consistently close in microeconomics and memory, while Model B’s standard membrane-transport result was pulled down by reversed osmosis wording and a case switch. In teaching mode, the context leaders varied. Model C’s useful selective scaffolding in mechanics, biology and economics did not carry over as consistently to memory or calculus. Model B’s calculus teaching relied on concrete local-rate transfers and a targeted missing-factor check. Model A’s memory teaching mislabeled the same phone-number example it had just classified correctly.

The paired changes show that a longer answer or more follow-up questions did not reliably improve the teaching score. Prompts helped when they addressed the next conceptual step and left a genuine inference to the student. They were less useful when they gave away the element the student was asked to infer or recast a direct calculation as an exercise.

These are visible-transcript judgments from five fixed subjects. Small differences and isolated category wins carry limited weight. There were no repeat runs to estimate within-context variability.
