/**
 * Concept mastery — Bayesian Knowledge Tracing-style per (student, subject)
 * knowledge state, updated on every quiz answer and flashcard review.
 *
 * Standard BKT parameters:
 *   P(correct | knows)   = 1 - slip  = 0.80
 *   P(correct | unknown) = guess     = 0.25
 *   learn (transition)   = 0.15 per practice opportunity
 */
import { query } from './db';

const SLIP = 0.2;
const GUESS = 0.25;
const LEARN = 0.15;

export type MasteryOutcome = 'correct' | 'incorrect';

function clamp01(p: number): number {
  return Math.min(0.99, Math.max(0.01, p));
}

/**
 * Apply one practice outcome to the student's mastery of `subject`.
 * Bayesian posterior on the observed outcome, then the learning transition.
 * Best-effort: callers invoke this after their primary work is committed and
 * swallow failures — a mastery update must never break the user flow.
 */
export async function updateMastery(
  userId: string,
  subject: string,
  outcome: MasteryOutcome
): Promise<void> {
  try {
    const cleanSubject = (subject || 'General').trim();
    if (!cleanSubject) return;

    const existing = await query<{ p_known: number; attempts: number; correct_count: number }>(
      `SELECT p_known, attempts, correct_count FROM concept_mastery WHERE user_id = $1 AND subject = $2;`,
      [userId, cleanSubject]
    );

    let pKnown = existing.rows[0]?.p_known ?? 0.15;
    const attempts = (existing.rows[0]?.attempts ?? 0) + 1;
    const correctCount = (existing.rows[0]?.correct_count ?? 0) + (outcome === 'correct' ? 1 : 0);

    // Bayesian update on the observed outcome
    const pCorrectIfKnows = 1 - SLIP;
    const pCorrectIfUnknown = GUESS;
    if (outcome === 'correct') {
      const denom = pKnown * pCorrectIfKnows + (1 - pKnown) * pCorrectIfUnknown;
      pKnown = denom > 0 ? (pKnown * pCorrectIfKnows) / denom : pKnown;
    } else {
      const denom = 1 - (pKnown * pCorrectIfKnows + (1 - pKnown) * pCorrectIfUnknown);
      pKnown = denom > 0 ? (pKnown * SLIP) / denom : pKnown;
    }

    // Learning transition: practice always helps a little
    pKnown = clamp01(pKnown + (1 - pKnown) * LEARN);

    if (existing.rows.length > 0) {
      await query(
        `UPDATE concept_mastery
         SET p_known = $1, attempts = $2, correct_count = $3, last_outcome = $4, updated_at = NOW()
         WHERE user_id = $5 AND subject = $6;`,
        [pKnown, attempts, correctCount, outcome, userId, cleanSubject]
      );
    } else {
      await query(
        `INSERT INTO concept_mastery (user_id, subject, p_known, attempts, correct_count, last_outcome)
         VALUES ($1, $2, $3, $4, $5, $6);`,
        [userId, cleanSubject, pKnown, attempts, correctCount, outcome]
      );
    }
  } catch (err: any) {
    console.error('Mastery update error:', err.message);
  }
}
