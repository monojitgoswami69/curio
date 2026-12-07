import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { generateQuizStructured, ProviderEgressDisabledError } from '@/lib/server/llm';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { checkRateLimit } from '@/lib/server/rateLimit';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    // Cost guard: each generation spends a Gemini call.
    if (!checkRateLimit(`quiz-gen-daily:${user.uid}`, 40, 24 * 60 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Daily quiz generation budget reached. Please come back tomorrow.' },
        { status: 429, headers: { 'Retry-After': '3600' } }
      );
    }
    if (!checkRateLimit(`quiz-gen:${user.uid}`, 10, 10 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Too many quiz generations in a short period. Please wait a bit.' },
        { status: 429, headers: { 'Retry-After': '300' } }
      );
    }

    const body = await req.json();
    const {
      subject = 'General',
      num_questions = 5,
      document_id,
      file_name,
      module,
      stream: reqStream,
      semester: reqSem,
      section: reqSection,
    } = body;

    // Scope pinning: students are ALWAYS scoped by their enrollment profile —
    // request-supplied stream/semester/section are ignored for them.
    let studentStream: string | undefined;
    let studentSem: string | undefined;
    let studentSection: string | undefined;

    if (user.role === 'student') {
      const profileRes = await query(
        'SELECT stream, sem, section FROM student_users WHERE id = $1;',
        [user.uid]
      );
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
      }
      const profile = profileRes.rows[0] as any;
      studentStream = profile.stream;
      studentSem = profile.sem;
      studentSection = profile.section;
    } else {
      studentStream = reqStream;
      studentSem = reqSem;
      studentSection = reqSection;
    }

    // Collect chunks — scoped by the student's enrollment. document_id is
    // AND-ed with scope (never bypasses it), same as the chat/search routes.
    let sql = `SELECT raw_content, title, file_name, subject FROM document_chunks WHERE 1=1`;
    const params: any[] = [];
    let pIdx = 1;

    // Mandatory stream/semester/section segregation (always applied)
    if (studentStream && studentStream !== 'All') {
      sql += ` AND (LOWER(stream) = LOWER($${pIdx}) OR stream = 'General' OR stream IS NULL)`;
      params.push(studentStream);
      pIdx++;
    }
    if (studentSem && studentSem !== 'All') {
      sql += ` AND (semester = $${pIdx} OR semester = 'General' OR semester IS NULL)`;
      params.push(studentSem);
      pIdx++;
    }
    if (studentSection && studentSection !== 'All') {
      sql += ` AND (LOWER(section) = LOWER($${pIdx}) OR section = 'General' OR section IS NULL)`;
      params.push(studentSection);
      pIdx++;
    }

    // Subject filter (per-dimension General wildcard)
    if (subject && subject !== 'All Subjects') {
      sql += ` AND (LOWER(subject) = LOWER($${pIdx}) OR subject = 'General' OR subject IS NULL)`;
      params.push(subject);
      pIdx++;
    }

    // File filter (exact, case-insensitive)
    if (file_name) {
      sql += ` AND LOWER(file_name) = LOWER($${pIdx})`;
      params.push(file_name);
      pIdx++;
    }

    // `module` is a unit-name TEXT column, NOT a document_id. Filter as text.
    if (module && module !== 'All') {
      sql += ` AND (LOWER(module) = LOWER($${pIdx}) OR module = 'General' OR module IS NULL)`;
      params.push(module);
      pIdx++;
    }

    // Specific document (still scope-checked — no bypass)
    if (document_id) {
      sql += ` AND document_id = $${pIdx}`;
      params.push(document_id);
      pIdx++;
    }

    // Hod/faculty chunk access is constrained to their assignments, mirroring
    // the listing routes — request filters can only narrow within it.
    if (user.scope === 'dashboard' && user.role !== 'admin') {
      const scope = await resolveScope(user);
      const dsc = dashboardScopeClause(
        { stream: 'stream', semester: 'semester', section: 'section', subject: 'subject' },
        scope,
        pIdx
      );
      sql += dsc.sql;
      params.push(...dsc.params);
      pIdx = dsc.nextIdx;
    }

    sql += ` ORDER BY chunk_index ASC LIMIT 25;`;
    const res = await query(sql, params);

    // No material in scope -> refuse rather than generating generic,
    // un-grounded questions from a fabricated fallback context.
    if (!res.rowCount || res.rowCount === 0) {
      return NextResponse.json(
        {
          detail:
            'No course material found for this scope/subject yet. Upload or select material first — quizzes are generated strictly from your course materials.',
        },
        { status: 400 }
      );
    }

    const contextText = res.rows
      .map((r, i) => `--- Section ${i + 1} (${r.title || r.file_name}) ---\n${r.raw_content}`)
      .join('\n\n');

    const quizQuestions = await generateQuizStructured({
      subject,
      contextText,
      numQuestions: Math.min(Math.max(num_questions, 3), 20),
    });

    const questionsList = Array.isArray(quizQuestions)
      ? quizQuestions
      : (quizQuestions as any)?.questions || [];

    const quizId = `quiz_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    // Persist quiz (FULL questions incl. correct_option) so students can
    // track, pause, and resume anytime. Grading happens server-side later.
    try {
      await query(
        `INSERT INTO quizzes (id, user_id, subject, num_questions, document_id, file_name, questions, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'available')
         ON CONFLICT (id) DO NOTHING;`,
        [
          quizId,
          user.uid,
          subject || 'General',
          questionsList.length,
          document_id || null,
          file_name || null,
          JSON.stringify(questionsList),
        ]
      );
    } catch (dbErr: any) {
      // Fail the request — returning a quiz_id with no persisted record would
      // let the student answer the whole quiz and then lose it on submit.
      console.error('Failed to persist quiz record:', dbErr);
      return NextResponse.json(
        { detail: 'Failed to create the quiz record. Please try again.' },
        { status: 500 }
      );
    }

    // The client must never receive correct answers during the exam — they
    // live server-side and are returned only via the review endpoint after
    // the quiz is completed.
    const publicQuestions = questionsList.map((q: any) => ({
      id: q.id,
      question: q.question,
      options: Array.isArray(q.options) ? q.options : [],
    }));

    const quizResponse = {
      quiz_id: quizId,
      subject: subject || 'General',
      num_questions: questionsList.length,
      questions: publicQuestions,
      status: 'available',
    };

    return NextResponse.json(quizResponse);
  } catch (err: any) {
    console.error('Quiz generation error:', err);
    return NextResponse.json({ detail: err.message || 'Failed to generate quiz' }, { status: err instanceof ProviderEgressDisabledError ? err.statusCode : 500 });
  }
}
