import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { updateMastery } from '@/lib/server/mastery';

/**
 * Grade a flashcard with the SuperMemo-2 algorithm.
 * Body: { quality: 0-5 } (0-2 = forgot, 3 = hard, 4 = good, 5 = easy).
 *
 * SM-2: q >= 3 advances the repetition sequence (1d -> 6d -> interval * EF);
 * q < 3 resets to 1 day. EF adjusts per answer and never drops below 1.3.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students review flashcards.' }, { status: 403 });
    }

    const { id } = await params;
    const body = await req.json();
    const quality = Math.min(5, Math.max(0, Math.floor(Number(body?.quality))));
    if (Number.isNaN(Number(body?.quality))) {
      return NextResponse.json({ detail: 'quality (0-5) is required' }, { status: 400 });
    }

    const cardRes = await query(
      `SELECT id, subject, repetitions, easiness_factor, interval_days FROM flashcards WHERE id = $1 AND user_id = $2;`,
      [id, user.uid]
    );
    if (cardRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Flashcard not found' }, { status: 404 });
    }
    const card = cardRes.rows[0];
    let repetitions: number = card.repetitions || 0;
    let ef: number = card.easiness_factor || 2.5;
    let intervalDays: number = card.interval_days || 0;

    if (quality >= 3) {
      if (repetitions === 0) intervalDays = 1;
      else if (repetitions === 1) intervalDays = 6;
      else intervalDays = Math.max(1, Math.round(intervalDays * ef));
      repetitions += 1;
    } else {
      repetitions = 0;
      intervalDays = 1;
    }
    ef = Math.max(1.3, ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)));

    const res = await query(
      `UPDATE flashcards
       SET repetitions = $1,
           easiness_factor = $2,
           interval_days = $3,
           due_at = NOW() + ($4 || ' days')::interval,
           last_reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $5 AND user_id = $6
       RETURNING id, repetitions, easiness_factor, interval_days, due_at;`,
      [repetitions, ef, intervalDays, String(intervalDays), id, user.uid]
    );

    // Mastery model: a successful recall (q >= 3) behaves like a correct
    // answer; a lapse like an incorrect one.
    try {
      await updateMastery(user.uid, card.subject, quality >= 3 ? 'correct' : 'incorrect');
    } catch {}

    const updated = res.rows[0];
    return NextResponse.json({
      id: updated.id,
      quality,
      repetitions: updated.repetitions,
      easiness_factor: Number(updated.easiness_factor.toFixed(2)),
      interval_days: updated.interval_days,
      due_at: new Date(updated.due_at).toISOString(),
      next_review: updated.interval_days === 1 ? 'tomorrow' : `in ${updated.interval_days} days`,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
