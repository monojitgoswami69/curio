import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { toCsv, csvResponse } from '@/lib/server/csv';

/**
 * CSV export of the signed-in student's own quiz history (both legacy
 * submissions and persistent-quiz completions).
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students can export their quiz history.' }, { status: 403 });
    }

    const res = await query(
      `SELECT qr.subject, qr.module, qr.score, qr.total_questions, qr.percentage,
              qr.time_taken_seconds, qr.submitted_at
       FROM quiz_results qr
       WHERE qr.user_id = $1
       ORDER BY qr.submitted_at DESC
       LIMIT 1000;`,
      [user.uid]
    );

    const csv = toCsv(
      ['subject', 'module', 'score', 'total_questions', 'percentage', 'time_taken_seconds', 'submitted_at'],
      res.rows.map((r: any) => ({
        subject: r.subject,
        module: r.module || '',
        score: r.score,
        total_questions: r.total_questions,
        percentage: r.percentage,
        time_taken_seconds: r.time_taken_seconds ?? 0,
        submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : '',
      }))
    );

    const stamp = new Date().toISOString().slice(0, 10);
    return csvResponse(`quiz-history-${stamp}.csv`, csv);
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
