import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { logAudit } from '@/lib/server/audit';

/**
 * Assignment detail.
 * Faculty (creator or admin): full questions + roster of submissions.
 * Student (in scope): sanitized questions + their own submission.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { id } = await params;
    const res = await query(
      `SELECT a.id, a.created_by, a.title, a.description, a.subject, a.stream, a.semester, a.section,
              a.questions, a.num_questions, a.due_at, a.status, a.created_at,
              u.display_name AS creator_name
       FROM assignments a JOIN dashboard_users u ON u.id = a.created_by
       WHERE a.id = $1;`,
      [id]
    );
    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    }
    const a = res.rows[0] as any;
    const questions = typeof a.questions === 'string' ? JSON.parse(a.questions) : a.questions;

    if (user.scope === 'student' || user.role === 'student') {
      const profile = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [user.uid]);
      if (!profile.rowCount) {
        return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
      }
      const p = profile.rows[0] as any;
      const ok = (v: string | null, val: string) => !v || v === 'General' || String(v).toLowerCase() === String(val || '').toLowerCase();
      if (!ok(a.stream, p.stream) || !ok(a.semester, p.sem) || !ok(a.section, p.section)) {
        return NextResponse.json({ detail: 'This assignment is not for your class.' }, { status: 403 });
      }

      const mine = await query(
        `SELECT answers, score, percentage, submitted_at FROM assignment_submissions WHERE assignment_id = $1 AND user_id = $2;`,
        [id, user.uid]
      );

      const sanitized = questions.map((q: any) => {
        const { correct_option: _c, explanation: _e, ...rest } = q;
        return rest;
      });

      return NextResponse.json({
        assignment: {
          id: a.id,
          title: a.title,
          description: a.description,
          subject: a.subject,
          num_questions: a.num_questions,
          due_at: a.due_at ? new Date(a.due_at).toISOString() : null,
          creator_name: a.creator_name,
        },
        questions: sanitized,
        my_submission: mine.rows[0]
          ? {
              answers: mine.rows[0].answers,
              score: mine.rows[0].score,
              percentage: mine.rows[0].percentage,
              submitted_at: new Date(mine.rows[0].submitted_at).toISOString(),
            }
          : null,
      });
    }

    if (!canManage(user, a.created_by)) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    return NextResponse.json({
      assignment: {
        id: a.id,
        title: a.title,
        description: a.description,
        subject: a.subject,
        stream: a.stream,
        semester: a.semester,
        section: a.section,
        num_questions: a.num_questions,
        due_at: a.due_at ? new Date(a.due_at).toISOString() : null,
        status: a.status,
        created_at: a.created_at ? new Date(a.created_at).toISOString() : null,
        creator_name: a.creator_name,
      },
      questions,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

/** Creator or admin can manage an assignment. */
function canManage(user: any, createdBy: string): boolean {
  if (user.role === 'admin') return true;
  return user.uid === createdBy;
}

/**
 * PATCH — creator/admin: update title/description/due date, or flip status
 * ('active' | 'closed'). Closing stops submissions without deleting history.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { id } = await params;
    const aRes = await query('SELECT created_by FROM assignments WHERE id = $1;', [id]);
    if (aRes.rowCount === 0) return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    if (!canManage(user, aRes.rows[0].created_by)) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const body = await req.json();
    const { title, description, due_at, status } = body;
    if (status !== undefined && !['active', 'closed'].includes(status)) {
      return NextResponse.json({ detail: "status must be 'active' or 'closed'" }, { status: 400 });
    }

    let dueIso: string | null | undefined = undefined;
    if (due_at !== undefined) {
      if (due_at === null) dueIso = null;
      else {
        const d = new Date(due_at);
        if (isNaN(d.getTime())) return NextResponse.json({ detail: 'Invalid due_at' }, { status: 400 });
        dueIso = d.toISOString();
      }
    }

    const res = await query(
      `UPDATE assignments
       SET title = COALESCE($1, title),
           description = COALESCE($2, description),
           due_at = CASE WHEN $3::text = 'CLEAR' THEN NULL ELSE COALESCE($4::timestamptz, due_at) END,
           status = COALESCE($5, status)
       WHERE id = $6
       RETURNING id, title, status, due_at;`,
      [
        title ? String(title).trim() : null,
        description !== undefined ? (description ? String(description) : null) : null,
        dueIso === null ? 'CLEAR' : null,
        dueIso ?? null,
        status ?? null,
        id,
      ]
    );

    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'assignment.update',
      targetType: 'assignment',
      details: { assignment_id: id, status: res.rows[0]?.status },
    });

    return NextResponse.json({ assignment: res.rows[0] });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

/** DELETE — creator/admin. Cascades to submissions. */
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { id } = await params;
    const aRes = await query('SELECT created_by, title FROM assignments WHERE id = $1;', [id]);
    if (aRes.rowCount === 0) return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    if (!canManage(user, aRes.rows[0].created_by)) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    await query('DELETE FROM assignments WHERE id = $1;', [id]);
    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'assignment.delete',
      targetType: 'assignment',
      details: { assignment_id: id, title: aRes.rows[0].title },
    });

    return NextResponse.json({ message: 'Assignment deleted' });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
