import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * The signed-in student's mastery map: per-subject knowledge probability,
 * attempts, and the weakest subjects to focus on.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students have mastery data.' }, { status: 403 });
    }

    const res = await query(
      `SELECT subject, p_known, attempts, correct_count, last_outcome, updated_at
       FROM concept_mastery
       WHERE user_id = $1
       ORDER BY p_known ASC;`,
      [user.uid]
    );

    const subjects = res.rows.map((r: any) => ({
      subject: r.subject,
      mastery: Math.round(Number(r.p_known) * 100),
      attempts: r.attempts,
      correct_count: r.correct_count,
      last_outcome: r.last_outcome,
      updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null,
    }));

    // Weakest practised subjects first (only ones with enough signal)
    const focusAreas = subjects.filter((s) => s.attempts >= 2).slice(0, 3);

    return NextResponse.json({
      subjects,
      focus_areas: focusAreas,
      overall: subjects.length
        ? Math.round(subjects.reduce((a, s) => a + s.mastery, 0) / subjects.length)
        : null,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
