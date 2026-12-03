import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Faculty view of assignment results: per-student scores plus per-question
 * correct rates — the "40% of the class missed the derivation step" signal.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { id } = await params;

    const aRes = await query(
      `SELECT id, created_by, title, num_questions, questions FROM assignments WHERE id = $1;`,
      [id]
    );
    if (aRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    }
    const a = aRes.rows[0] as any;
    // Only the creator or an admin can view class stats
    if (user.role !== 'admin' && a.created_by !== user.uid) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }
    const questions = typeof a.questions === 'string' ? JSON.parse(a.questions) : a.questions;

    const subs = await query(
      `SELECT s.user_id, s.answers, s.score, s.percentage, s.submitted_at,
              su.display_name, su.name, su.roll, su.section
       FROM assignment_submissions s
       JOIN student_users su ON su.id = s.user_id
       WHERE s.assignment_id = $1
       ORDER BY s.percentage DESC;`,
      [id]
    );

    // Per-question correct rate
    const perQuestion: Array<{ id: number; question: string; correct_option: string; correct_count: number; attempted_count: number }> = questions.map((q: any) => ({
      id: q.id,
      question: q.question,
      correct_option: q.correct_option,
      correct_count: 0,
      attempted_count: 0,
    }));
    const byId = new Map(perQuestion.map((q: any) => [q.id, q]));
    for (const s of subs.rows as any[]) {
      const answers = typeof s.answers === 'string' ? JSON.parse(s.answers) : s.answers || {};
      for (const q of questions) {
        const entry: any = byId.get(q.id);
        if (!entry || !answers[q.id]) continue;
        entry.attempted_count += 1;
        if (answers[q.id] === q.correct_option) entry.correct_count += 1;
      }
    }

    return NextResponse.json({
      assignment: { id: a.id, title: a.title, num_questions: a.num_questions },
      total_submissions: subs.rowCount ?? 0,
      submissions: (subs.rows as any[]).map((s) => ({
        user_id: s.user_id,
        name: s.name || s.display_name,
        roll: s.roll,
        section: s.section,
        score: s.score,
        percentage: s.percentage,
        submitted_at: new Date(s.submitted_at).toISOString(),
      })),
      per_question: perQuestion.map((q) => ({
        ...q,
        correct_rate: q.attempted_count > 0 ? Math.round((q.correct_count / q.attempted_count) * 100) : null,
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
