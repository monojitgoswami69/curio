import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Cards currently due for review (due_at <= now), oldest due first.
 * `due_count` is the full due population (ignoring limit) so the UI can
 * show "N cards remaining today".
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

    const { searchParams } = new URL(req.url);
    const subject = searchParams.get('subject');
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '20', 10) || 20, 1), 50);

    let where = ` AND due_at <= NOW()`;
    const params: any[] = [user.uid];
    let p = 2;
    if (subject && subject !== 'All Subjects') {
      where += ` AND (LOWER(subject) = LOWER($${p}) OR subject = 'General')`;
      params.push(subject);
      p++;
    }

    const countRes = await query(`SELECT COUNT(*)::int AS due FROM flashcards WHERE user_id = $1${where};`, params);
    const res = await query(
      `SELECT id, subject, front, back, source_page, repetitions, interval_days, easiness_factor, due_at
       FROM flashcards
       WHERE user_id = $1${where}
       ORDER BY due_at ASC
       LIMIT $${p};`,
      [...params, limit]
    );

    return NextResponse.json({
      cards: res.rows.map((c: any) => ({
        id: c.id,
        subject: c.subject,
        front: c.front,
        back: c.back,
        source_page: c.source_page,
        repetitions: c.repetitions,
        interval_days: c.interval_days,
        easiness_factor: c.easiness_factor,
        due_at: c.due_at ? new Date(c.due_at).toISOString() : null,
      })),
      due_count: countRes.rows[0]?.due || 0,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
