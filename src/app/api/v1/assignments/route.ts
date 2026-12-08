import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { validateUploadTarget } from '@/lib/server/analyticsScope';
import { logAudit } from '@/lib/server/audit';
import { assignmentIsOpen, assignmentResultsReleased, validResultRelease } from '@/lib/server/assignmentSchedule';

const ALLOWED = ['A', 'B', 'C', 'D'];

function sanitizeQuestions(input: any): any[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  const out: any[] = [];
  for (let i = 0; i < input.length; i++) {
    const q = input[i];
    if (!q?.question || !Array.isArray(q.options) || q.options.length !== 4) return null;
    if (!ALLOWED.includes(String(q.correct_option || '').toUpperCase())) return null;
    out.push({
      id: i + 1,
      question: String(q.question),
      options: q.options.map((o: any, j: number) => ({
        label: ['A', 'B', 'C', 'D'][j],
        text: String(o?.text ?? o ?? ''),
      })),
      correct_option: String(q.correct_option).toUpperCase(),
      explanation: String(q.explanation || ''),
      ...(Array.isArray(q.source_chunk_ids) ? { source_chunk_ids: q.source_chunk_ids.map(String) } : {}),
      ...(typeof q.supporting_evidence === 'string' ? { supporting_evidence: q.supporting_evidence.slice(0, 1000) } : {}),
    });
  }
  return out;
}

/**
 * Faculty-authored assignments.
 * GET  — faculty/admin: assignments they created (+submission counts).
 *        students: active assignments targeted at their enrolled scope,
 *        without answers, with their own submission status.
 * POST — create an assignment (scope validated like an upload).
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    if (user.scope === 'student' || user.role === 'student') {
      const profile = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [user.uid]);
      if (!profile.rowCount) {
        return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
      }
      const p = profile.rows[0] as any;
      const res = await query(
        `SELECT a.id, a.title, a.description, a.subject, a.num_questions, a.opens_at, a.due_at,
                a.result_release, a.results_released_at, a.status, a.created_at,
                u.display_name AS creator_name,
                (SELECT COUNT(*)::int FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.user_id = $1) AS my_submissions,
                (SELECT percentage FROM assignment_submissions s WHERE s.assignment_id = a.id AND s.user_id = $1) AS my_percentage
         FROM assignments a
         JOIN dashboard_users u ON u.id = a.created_by
         WHERE a.status IN ('active', 'closed')
           AND (LOWER(a.stream) = LOWER($2) OR a.stream = 'General')
           AND (a.semester = $3 OR a.semester = 'General')
           AND (LOWER(a.section) = LOWER($4) OR a.section = 'General')
         ORDER BY a.created_at DESC
         LIMIT 50;`,
        [user.uid, p.stream, p.sem, p.section || '']
      );
      return NextResponse.json({
        assignments: res.rows.map((r: any) => ({
          ...r,
          taken: r.my_submissions > 0,
          results_released: r.my_submissions > 0 && assignmentResultsReleased(r),
          my_percentage: r.my_submissions > 0 && assignmentResultsReleased(r) ? r.my_percentage : null,
          closes_at: r.due_at ? new Date(r.due_at).toISOString() : null,
          is_open: assignmentIsOpen(r),
          is_upcoming: r.status === 'active' && r.opens_at && new Date(r.opens_at).getTime() > Date.now(),
          due_at: r.due_at ? new Date(r.due_at).toISOString() : null,
          opens_at: r.opens_at ? new Date(r.opens_at).toISOString() : null,
          created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        })),
      });
    }

    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    // Faculty/HOD/admin: their own created assignments
    const where = user.role === 'admin' ? '' : 'WHERE a.created_by = $1';
    const params = user.role === 'admin' ? [] : [user.uid];
    const res = await query(
      `SELECT a.id, a.title, a.description, a.subject, a.stream, a.semester, a.section,
              a.num_questions, a.opens_at, a.due_at, a.result_release, a.results_released_at, a.status, a.created_at,
              (SELECT COUNT(*)::int FROM assignment_submissions s WHERE s.assignment_id = a.id) AS submission_count,
              (SELECT COALESCE(ROUND(AVG(s.percentage)), 0)::int FROM assignment_submissions s WHERE s.assignment_id = a.id) AS avg_percentage
       FROM assignments a
       ${where}
       ORDER BY a.created_at DESC
       LIMIT 100;`,
      params
    );

    return NextResponse.json({
      assignments: res.rows.map((r: any) => ({
        ...r,
        due_at: r.due_at ? new Date(r.due_at).toISOString() : null,
        closes_at: r.due_at ? new Date(r.due_at).toISOString() : null,
        opens_at: r.opens_at ? new Date(r.opens_at).toISOString() : null,
        results_released: assignmentResultsReleased(r),
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }

    const body = await req.json();
    const { title, description, subject, stream, semester, section, questions } = body;
    const opens_at = body.opens_at ?? null;
    const closes_at = body.closes_at ?? body.due_at ?? null;
    const result_release = body.result_release ?? 'immediate';
    if (!title || !subject || !stream || !semester || !section) {
      return NextResponse.json(
        { detail: 'title, subject, stream, semester, and section are required' },
        { status: 400 }
      );
    }
    if (!validResultRelease(result_release)) {
      return NextResponse.json({ detail: 'result_release must be immediate, after_close, or manual' }, { status: 400 });
    }

    // Targeting a class is upload-equivalent: same scope validation
    const verdict = await validateUploadTarget(user, { stream, semester, section, subject });
    if (!verdict.ok) {
      return NextResponse.json({ detail: verdict.detail }, { status: 403 });
    }

    const clean = sanitizeQuestions(questions);
    if (!clean) {
      return NextResponse.json(
        { detail: 'questions must be a non-empty array of {question, options[4], correct_option(A-D)}' },
        { status: 400 }
      );
    }

    const parseScheduleDate = (value: unknown, label: string): string | null => {
      if (value == null || value === '') return null;
      const d = new Date(String(value));
      if (isNaN(d.getTime())) throw new Error(`Invalid ${label}`);
      return d.toISOString();
    };
    let opens: string | null;
    let closes: string | null;
    try {
      opens = parseScheduleDate(opens_at, 'opens_at');
      closes = parseScheduleDate(closes_at, 'closes_at');
    } catch (error: any) {
      return NextResponse.json({ detail: error.message }, { status: 400 });
    }
    if (opens && closes && new Date(opens).getTime() >= new Date(closes).getTime()) {
      return NextResponse.json({ detail: 'The closing time must be after the opening time.' }, { status: 400 });
    }

    const res = await query(
      `INSERT INTO assignments (created_by, title, description, subject, stream, semester, section, questions, num_questions, opens_at, due_at, result_release)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING id, title, num_questions;`,
      [
        user.uid,
        String(title).trim(),
        description ? String(description) : null,
        subject,
        stream,
        semester,
        section,
        JSON.stringify(clean),
        clean.length,
        opens,
        closes,
        result_release,
      ]
    );

    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'assignment.create',
      targetType: 'assignment',
      details: {
        assignment_id: res.rows[0].id,
        title: res.rows[0].title,
        stream,
        semester,
        section,
        subject,
        num_questions: clean.length,
      },
    });

    // Notify every enrolled student in the targeted class
    try {
      await query(
        `INSERT INTO notifications (user_id, type, title, body, link)
         SELECT id, 'assignment_published', $1, $2, '/exam'
         FROM student_users
         WHERE (stream = $3 OR stream = 'General')
           AND (sem = $4 OR sem = 'General')
           AND (section = $5 OR section = 'General');`,
        [
          `New assignment: ${res.rows[0].title}`,
          `${subject} · ${clean.length} questions${closes ? ` · closes ${new Date(closes).toLocaleDateString()}` : ''}`,
          stream,
          semester,
          section,
        ]
      );
    } catch (nErr: any) {
      console.warn('Assignment notification error:', nErr.message);
    }

    return NextResponse.json(
      { assignment_id: res.rows[0].id, title: res.rows[0].title, num_questions: res.rows[0].num_questions },
      { status: 201 }
    );
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
