import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ quizId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { quizId } = await context.params;
    if (!quizId) {
      return NextResponse.json({ detail: 'Quiz ID is required' }, { status: 400 });
    }

    // 1. Check persistent quizzes table first
    const quizRes = await query(
      `SELECT id as quiz_id, subject, num_questions, questions, selected_answers, review_answers,
              status, score, percentage, created_at, completed_at
       FROM quizzes
       WHERE id = $1 AND user_id = $2
       LIMIT 1;`,
      [quizId, user.uid]
    );

    if (quizRes.rowCount && quizRes.rowCount > 0) {
      const q = quizRes.rows[0];
      const questionsList = typeof q.questions === 'string' ? JSON.parse(q.questions) : q.questions;
      const selectedAnswers = typeof q.selected_answers === 'string' ? JSON.parse(q.selected_answers) : (q.selected_answers || {});
      const reviewAnswers = typeof q.review_answers === 'string' ? JSON.parse(q.review_answers) : (q.review_answers || {});

      // Correct answers are only revealed for completed quizzes (review).
      // In-progress quizzes get sanitized questions so the client can't read
      // correct_option out of the network response mid-exam.
      const isCompleted = q.status === 'completed';
      const publicQuestions = isCompleted
        ? questionsList || []
        : (questionsList || []).map((question: any) => {
            const { correct_option: _co, explanation: _ex, ...rest } = question || {};
            return rest;
          });

      return NextResponse.json({
        quiz_id: q.quiz_id,
        subject: q.subject,
        num_questions: q.num_questions,
        questions: publicQuestions,
        answers: selectedAnswers || {},
        review_answers: reviewAnswers || {},
        status: q.status,
        score: q.score,
        percentage: q.percentage,
        is_review: isCompleted,
        created_at: q.created_at,
        completed_at: q.completed_at,
      });
    }

    // 2. Fallback to quiz_results for legacy submissions
    const res = await query(
      `SELECT id as quiz_id, subject, module, score, total_questions, percentage,
              time_taken_seconds, questions, answers, submitted_at
       FROM quiz_results
       WHERE id = $1 AND user_id = $2
       LIMIT 1;`,
      [quizId, user.uid]
    );

    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Assessment not found' }, { status: 404 });
    }

    const r = res.rows[0];
    const questionsList = typeof r.questions === 'string' ? JSON.parse(r.questions) : r.questions;
    const answersMap = typeof r.answers === 'string' ? JSON.parse(r.answers) : r.answers;

    return NextResponse.json({
      quiz_id: r.quiz_id,
      subject: r.subject,
      module: r.module,
      score: r.score,
      total_questions: r.total_questions,
      percentage: r.percentage,
      time_taken_seconds: r.time_taken_seconds,
      questions: questionsList || [],
      answers: answersMap || {},
      submitted_at: r.submitted_at ? new Date(r.submitted_at).toISOString() : new Date().toISOString(),
      is_review: true,
      status: 'completed',
    });
  } catch (err: any) {
    console.error('Fetch quiz detail error:', err);
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ quizId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { quizId } = await context.params;
    const body = await req.json();
    const { selected_answers = {}, review_answers = {} } = body;

    // Status is server-managed: only /quiz/submit may set 'completed', and
    // completed quizzes are frozen. Accepting client statuses would let a
    // student flip their quiz to 'completed' to read the answer key, then
    // back to 'in_progress' to submit for a perfect score.
    const requestedStatus = body.status === 'in_progress' ? 'in_progress' : 'available';

    await query(
      `UPDATE quizzes
       SET selected_answers = $1,
           review_answers = $2,
           status = $3,
           updated_at = NOW()
       WHERE id = $4 AND user_id = $5 AND status <> 'completed';`,
      [
        JSON.stringify(selected_answers),
        JSON.stringify(review_answers),
        requestedStatus,
        quizId,
        user.uid,
      ]
    );

    const updated = await query(
      `SELECT id, status FROM quizzes WHERE id = $1 AND user_id = $2 LIMIT 1;`,
      [quizId, user.uid]
    );

    return NextResponse.json({ success: true, quiz_id: quizId, status: updated.rows[0]?.status ?? 'available' });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: Promise<{ quizId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { quizId } = await context.params;
    await query(`DELETE FROM quizzes WHERE id = $1 AND user_id = $2;`, [quizId, user.uid]);
    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
