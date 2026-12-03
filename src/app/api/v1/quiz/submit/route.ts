import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query, getDbPool } from '@/lib/server/db';
import { updateMastery } from '@/lib/server/mastery';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();
    const { quiz_id, answers = {}, time_taken = 0 } = body;

    // Score integrity: grading uses the questions persisted server-side at
    // generate time — client-supplied questions/scores are never trusted.
    if (!quiz_id || typeof quiz_id !== 'string') {
      return NextResponse.json({ detail: 'quiz_id is required' }, { status: 400 });
    }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      return NextResponse.json({ detail: 'answers object is required' }, { status: 400 });
    }

    const quizRes = await query(
      `SELECT id, user_id, subject, questions, status
       FROM quizzes
       WHERE id = $1 AND user_id = $2
       LIMIT 1;`,
      [quiz_id, user.uid]
    );

    if (quizRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Quiz not found' }, { status: 404 });
    }

    const quiz = quizRes.rows[0];
    if (quiz.status === 'completed') {
      return NextResponse.json({ detail: 'Quiz already submitted' }, { status: 409 });
    }

    const questions: any[] =
      typeof quiz.questions === 'string' ? JSON.parse(quiz.questions) : quiz.questions || [];
    if (!Array.isArray(questions) || questions.length === 0) {
      return NextResponse.json({ detail: 'Quiz has no questions to grade' }, { status: 400 });
    }

    let score = 0;
    questions.forEach((q: any) => {
      if (answers[q.id] && answers[q.id] === q.correct_option) {
        score += 1;
      }
    });
    const totalQuestions = questions.length;
    const percentage = totalQuestions > 0 ? Math.round((score / totalQuestions) * 100) : 0;

    // Completion guard + history insert run in ONE transaction: a crash
    // between them must never leave a graded quiz with no history row (or
    // vice versa). Only the first submit wins.
    const pool = getDbPool();
    const client = await pool.connect();
    let row: { id: string; submitted_at: any };
    try {
      await client.query('BEGIN');

      const updateRes = await client.query(
        `UPDATE quizzes
         SET status = 'completed',
             score = $1,
             percentage = $2,
             selected_answers = $3,
             completed_at = NOW(),
             updated_at = NOW()
         WHERE id = $4 AND user_id = $5 AND status <> 'completed'
         RETURNING id;`,
        [score, percentage, JSON.stringify(answers), quiz_id, user.uid]
      );

      if (updateRes.rowCount === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ detail: 'Quiz already submitted' }, { status: 409 });
      }

      const insertRes = await client.query(
        `INSERT INTO quiz_results (user_id, subject, module, score, total_questions, percentage, time_taken_seconds, questions, answers)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id, submitted_at;`,
        [
          user.uid,
          quiz.subject,
          null,
          score,
          totalQuestions,
          percentage,
          Number(time_taken) || 0,
          JSON.stringify(questions),
          JSON.stringify(answers),
        ]
      );
      row = insertRes.rows[0];

      await client.query('COMMIT');

      // Mastery model: apply BKT per question outcome (best-effort — never
      // break the submission flow over a mastery update).
      try {
        for (const q of questions) {
          const outcome = answers[q.id] && answers[q.id] === q.correct_option ? 'correct' : 'incorrect';
          if (answers[q.id]) {
            await updateMastery(user.uid, quiz.subject, outcome);
          }
        }
      } catch {}
    } catch (txErr) {
      await client.query('ROLLBACK').catch(() => {});
      throw txErr;
    } finally {
      client.release();
    }

    return NextResponse.json({
      result_id: row.id,
      quiz_id,
      subject: quiz.subject,
      score,
      total_questions: totalQuestions,
      percentage,
      time_taken_seconds: Number(time_taken) || 0,
      submitted_at: new Date(row.submitted_at).toISOString(),
      message: `Scored ${score}/${totalQuestions} (${percentage}%)`,
    });
  } catch (err: any) {
    console.error('Quiz submit error:', err);
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
