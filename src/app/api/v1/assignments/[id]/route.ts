import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { logAudit } from '@/lib/server/audit';
import { assignmentIsOpen, assignmentResultsReleased, validResultRelease } from '@/lib/server/assignmentSchedule';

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
              a.questions, a.num_questions, a.opens_at, a.due_at, a.result_release,
              a.results_released_at, a.status, a.created_at,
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
        `SELECT answers, score, percentage, submitted_at FROM assignment_submissions WHERE assignment_id = $1 AND user_id = $2 LIMIT 1;`,
        [id, user.uid]
      );
      const isOpen = assignmentIsOpen(a);
      if (!isOpen && !mine.rowCount) {
        return NextResponse.json(
          { detail: a.opens_at && new Date(a.opens_at).getTime() > Date.now() ? 'This assessment has not opened yet.' : 'This assessment is closed.' },
          { status: 409 }
        );
      }
      const resultsReleased = Boolean(mine.rowCount) && assignmentResultsReleased(a);

      const visibleQuestions = resultsReleased
        ? questions
        : questions.map((q: any) => {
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
          opens_at: a.opens_at ? new Date(a.opens_at).toISOString() : null,
          closes_at: a.due_at ? new Date(a.due_at).toISOString() : null,
          due_at: a.due_at ? new Date(a.due_at).toISOString() : null,
          result_release: a.result_release || 'immediate',
          results_released: resultsReleased,
          status: a.status,
          is_open: isOpen,
          creator_name: a.creator_name,
        },
        questions: visibleQuestions,
        my_submission: mine.rows[0]
          ? {
              ...(resultsReleased ? {
                answers: typeof mine.rows[0].answers === 'string' ? JSON.parse(mine.rows[0].answers) : mine.rows[0].answers,
                score: mine.rows[0].score,
                percentage: mine.rows[0].percentage,
              } : {}),
              submitted_at: new Date(mine.rows[0].submitted_at).toISOString(),
              results_released: resultsReleased,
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
        opens_at: a.opens_at ? new Date(a.opens_at).toISOString() : null,
        closes_at: a.due_at ? new Date(a.due_at).toISOString() : null,
        due_at: a.due_at ? new Date(a.due_at).toISOString() : null,
        result_release: a.result_release || 'immediate',
        results_released: assignmentResultsReleased(a),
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
    const aRes = await query('SELECT created_by, opens_at, due_at, result_release FROM assignments WHERE id = $1;', [id]);
    if (aRes.rowCount === 0) return NextResponse.json({ detail: 'Assignment not found' }, { status: 404 });
    if (!canManage(user, aRes.rows[0].created_by)) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const body = await req.json();
    const { title, description, status } = body;
    if (status !== undefined && !['active', 'closed'].includes(status)) {
      return NextResponse.json({ detail: "status must be 'active' or 'closed'" }, { status: 400 });
    }
    if (body.result_release !== undefined && !validResultRelease(body.result_release)) {
      return NextResponse.json({ detail: 'result_release must be immediate, after_close, or manual' }, { status: 400 });
    }
    if (body.release_results !== undefined && typeof body.release_results !== 'boolean') {
      return NextResponse.json({ detail: 'release_results must be boolean' }, { status: 400 });
    }

    const parseDate = (value: unknown, label: string): string | null => {
      if (value == null || value === '') return null;
      const parsed = new Date(String(value));
      if (!Number.isFinite(parsed.getTime())) throw new Error(`Invalid ${label}`);
      return parsed.toISOString();
    };
    let opensIso: string | null | undefined;
    let closesIso: string | null | undefined;
    try {
      if (body.opens_at !== undefined) opensIso = parseDate(body.opens_at, 'opens_at');
      const closeValue = body.closes_at !== undefined ? body.closes_at : body.due_at;
      if (body.closes_at !== undefined || body.due_at !== undefined) closesIso = parseDate(closeValue, 'closes_at');
    } catch (error: any) {
      return NextResponse.json({ detail: error.message }, { status: 400 });
    }
    const current = aRes.rows[0] as any;
    const effectivePolicy = body.result_release ?? current.result_release ?? 'immediate';
    if (body.release_results === true && effectivePolicy !== 'manual') {
      return NextResponse.json({ detail: 'Manual release is available only when result_release is manual.' }, { status: 400 });
    }
    const effectiveOpens = opensIso !== undefined ? opensIso : current.opens_at;
    const effectiveCloses = closesIso !== undefined ? closesIso : current.due_at;
    if (effectiveOpens && effectiveCloses && new Date(effectiveOpens).getTime() >= new Date(effectiveCloses).getTime()) {
      return NextResponse.json({ detail: 'The closing time must be after the opening time.' }, { status: 400 });
    }

    const sets: string[] = [];
    const values: any[] = [];
    const set = (sql: string, value: any) => { values.push(value); sets.push(sql.replace('?', `$${values.length}`)); };
    if (title !== undefined) set('title = ?', String(title).trim());
    if (description !== undefined) set('description = ?', description ? String(description) : null);
    if (opensIso !== undefined) set('opens_at = ?::timestamptz', opensIso);
    if (closesIso !== undefined) set('due_at = ?::timestamptz', closesIso);
    if (status !== undefined) set('status = ?', status);
    if (body.result_release !== undefined) set('result_release = ?', body.result_release);
    if (body.release_results === true) sets.push('results_released_at = NOW()');
    if (body.release_results === false || (body.result_release !== undefined && body.result_release !== 'manual')) {
      sets.push('results_released_at = NULL');
    }
    if (!sets.length) return NextResponse.json({ detail: 'No assignment changes were provided.' }, { status: 400 });
    values.push(id);
    const res = await query(
      `UPDATE assignments SET ${sets.join(', ')} WHERE id = $${values.length}
       RETURNING id, title, status, opens_at, due_at, result_release, results_released_at;`,
      values
    );

    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'assignment.update',
      targetType: 'assignment',
      details: { assignment_id: id, status: res.rows[0]?.status, results_released: Boolean(res.rows[0]?.results_released_at) },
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
