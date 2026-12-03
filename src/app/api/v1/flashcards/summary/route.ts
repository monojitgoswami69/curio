import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Flashcard collection summary: total cards, currently due, and a per-subject
 * breakdown — powers the Flashcards dashboard header.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students have flashcards.' }, { status: 403 });
    }

    const totals = await query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE due_at <= NOW())::int AS due_now,
              COALESCE(AVG(easiness_factor), 0)::float AS avg_ef
       FROM flashcards WHERE user_id = $1;`,
      [user.uid]
    );

    const bySubject = await query(
      `SELECT subject, COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE due_at <= NOW())::int AS due
       FROM flashcards
       WHERE user_id = $1
       GROUP BY subject
       ORDER BY due DESC, total DESC;`,
      [user.uid]
    );

    return NextResponse.json({
      total: totals.rows[0]?.total || 0,
      due_now: totals.rows[0]?.due_now || 0,
      average_easiness: Number((totals.rows[0]?.avg_ef || 2.5).toFixed(2)),
      by_subject: bySubject.rows,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
