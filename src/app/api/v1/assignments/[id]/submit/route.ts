import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query, getDbPool } from '@/lib/server/db';
import { updateMastery } from '@/lib/server/mastery';

/**
 * Student submits an assignment attempt. Server-side grading against the
 * stored questions, one attempt per student (unique constraint + guard),
 * inside a transaction so grading and history can't diverge.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students submit assignments.' }, { status: 403 });
    }

    const { id } = await params;
    const body = await req.json();
    const answers = body?.answers;
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      return NextResponse.json({ detail: 'answers object is required' }, { status: 400 });
    }

    const aRes = await query(
      `SELECT a.id, a.questions, a.subject, a.status, a.stream, a.semester, a.section, a.due_at
       FROM assignments a WHERE a.id = $1;`,
      [id]
    );
    if (aRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    }
    const assignment = aRes.rows[0] as any;
    if (assignment.status !== 'active') {
      return NextResponse.json({ detail: 'This assignment is closed.' }, { status: 409 });
    }
    // Deadline enforcement: late submissions are rejected outright.
    if (assignment.due_at && new Date(assignment.due_at).getTime() < Date.now()) {
      return NextResponse.json(
        { detail: `The deadline for this assignment passed on ${new Date(assignment.due_at).toLocaleString()}.` },
        { status: 403 }
      );
    }

    // Scope check against the student's enrollment
    const profile = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [user.uid]);
    if (!profile.rowCount) {
      return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
    }
    const p = profile.rows[0] as any;
    const ok = (v: string | null, val: string) =>
      !v || v === 'General' || String(v).toLowerCase() === String(val || '').toLowerCase();
    if (!ok(assignment.stream, p.stream) || !ok(assignment.semester, p.sem) || !ok(assignment.section, p.section)) {
      return NextResponse.json({ detail: 'This assignment is not for your class.' }, { status: 403 });
    }

    const questions = typeof assignment.questions === 'string' ? JSON.parse(assignment.questions) : assignment.questions;
    if (!Array.isArray(questions) || questions.length === 0) {
      return NextResponse.json({ detail: 'Assignment has no questions' }, { status: 400 });
    }

    let score = 0;
    const outcomes: Array<{ subject: string; outcome: 'correct' | 'incorrect' }> = [];
    for (const q of questions) {
      if (!answers[q.id]) continue;
      const correct = answers[q.id] === q.correct_option;
      if (correct) score += 1;
      outcomes.push({ subject: assignment.subject, outcome: correct ? 'correct' : 'incorrect' });
    }
    const total = questions.length;
    const percentage = total > 0 ? Math.round((score / total) * 100) : 0;

    // One attempt per student, atomically
    const pool = getDbPool();
    const client = await pool.connect();
    let submittedAt: Date;
    try {
      await client.query('BEGIN');
      const ins = await client.query(
        `INSERT INTO assignment_submissions (assignment_id, user_id, answers, score, percentage)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (assignment_id, user_id) DO NOTHING
         RETURNING submitted_at;`,
        [id, user.uid, JSON.stringify(answers), score, percentage]
      );
      if (ins.rowCount === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ detail: 'You have already submitted this assignment.' }, { status: 409 });
      }
      submittedAt = ins.rows[0].submitted_at;
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    // Mastery updates (best-effort)
    try {
      for (const o of outcomes) await updateMastery(user.uid, o.subject, o.outcome);
    } catch {}

    return NextResponse.json({
      assignment_id: id,
      score,
      total_questions: total,
      percentage,
      submitted_at: new Date(submittedAt).toISOString(),
      message: `Scored ${score}/${total} (${percentage}%)`,
    });
  } catch (err: any) {
    console.error('Assignment submit error:', err);
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
