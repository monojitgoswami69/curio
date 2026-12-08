import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { generateQuizBatchQuestions, ProviderEgressDisabledError } from '@/lib/server/llm';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { checkRateLimit } from '@/lib/server/rateLimit';
import {
  generateQuizInSingleCall,
  quizSourceChunkBudget,
  resolveQuizScope,
  selectQuizContext,
} from '@/lib/server/quizContext';

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    // Cost guard: each generation spends a DeepSeek call through Sarvam.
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
      all_subjects = false,
      document_id,
      chapter_id,
      file_name,
      module,
      stream: reqStream,
      semester: reqSem,
      section: reqSection,
    } = body;
    if (chapter_id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chapter_id)) {
      return NextResponse.json({ detail: 'Invalid chapter selection.' }, { status: 400 });
    }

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
    const { allSubjects, displaySubject } = resolveQuizScope(subject, all_subjects === true);
    let sql = `SELECT c.id::text AS id, c.document_id::text AS document_id, c.chapter_id::text AS chapter_id,
      c.chunk_index, c.total_chunks, c.raw_content, c.title, c.file_name, c.subject,
      c.page_start, c.page_end, c.paragraph_id, c.char_start, c.char_end, c.chunk_type,
      c.embedding_local::text AS embedding_local, dc.chapter_index, dc.title AS chapter_title
      FROM document_chunks c LEFT JOIN document_chapters dc ON dc.id = c.chapter_id WHERE 1=1`;
    const params: any[] = [];
    let pIdx = 1;

    // Mandatory stream/semester/section segregation (always applied)
    if (studentStream && studentStream !== 'All') {
      sql += ` AND (LOWER(c.stream) = LOWER($${pIdx}) OR c.stream = 'General' OR c.stream IS NULL)`;
      params.push(studentStream);
      pIdx++;
    }
    if (studentSem && studentSem !== 'All') {
      sql += ` AND (c.semester = $${pIdx} OR c.semester = 'General' OR c.semester IS NULL)`;
      params.push(studentSem);
      pIdx++;
    }
    if (studentSection && studentSection !== 'All') {
      sql += ` AND (LOWER(c.section) = LOWER($${pIdx}) OR c.section = 'General' OR c.section IS NULL)`;
      params.push(studentSection);
      pIdx++;
    }

    // Subject filter (per-dimension General wildcard)
    if (!allSubjects && displaySubject !== 'All Subjects') {
      sql += ` AND (LOWER(c.subject) = LOWER($${pIdx}) OR c.subject = 'General' OR c.subject IS NULL)`;
      params.push(displaySubject);
      pIdx++;
    }

    // File filter (exact, case-insensitive)
    if (file_name) {
      sql += ` AND LOWER(c.file_name) = LOWER($${pIdx})`;
      params.push(file_name);
      pIdx++;
    }

    // `module` is a unit-name TEXT column, NOT a document_id. Filter as text.
    if (module && module !== 'All') {
      sql += ` AND (LOWER(c.module) = LOWER($${pIdx}) OR c.module = 'General' OR c.module IS NULL)`;
      params.push(module);
      pIdx++;
    }

    // Specific document (still scope-checked — no bypass)
    if (document_id) {
      sql += ` AND c.document_id = $${pIdx}`;
      params.push(document_id);
      pIdx++;
    }
    if (chapter_id) {
      sql += ` AND c.chapter_id = $${pIdx}`;
      params.push(chapter_id);
      pIdx++;
    }

    // Hod/faculty chunk access is constrained to their assignments, mirroring
    // the listing routes — request filters can only narrow within it.
    if (user.scope === 'dashboard' && user.role !== 'admin') {
      const scope = await resolveScope(user);
      const dsc = dashboardScopeClause(
        { stream: 'c.stream', semester: 'c.semester', section: 'c.section', subject: 'c.subject' },
        scope,
        pIdx
      );
      sql += dsc.sql;
      params.push(...dsc.params);
      pIdx = dsc.nextIdx;
    }

    sql += ` ORDER BY c.document_id, c.chapter_id NULLS FIRST, c.chunk_index ASC;`;
    const res = await query(sql, params);

    // No material in scope -> refuse rather than generating generic,
    // un-grounded questions from a fabricated fallback context.
    if (!res.rows.length) {
      return NextResponse.json(
        {
          detail:
            'No course material found for this scope/subject yet. Upload or select material first — quizzes are generated strictly from your course materials.',
        },
        { status: 400 }
      );
    }

    const requestedQuestions = Math.min(20, Math.max(3, Number.parseInt(String(num_questions), 10) || 5));
    const selection = selectQuizContext(res.rows, { maxChunks: quizSourceChunkBudget(requestedQuestions) });
    if (!selection.contextParts.length) {
      return NextResponse.json({ detail: 'No usable course excerpts were found in the selected scope.' }, { status: 400 });
    }

    // Send the complete, chapter-balanced context in one provider request. Ask for
    // a small candidate surplus so local deduplication can still return the exact count.
    const questionsList = await generateQuizInSingleCall(selection, requestedQuestions, async (contextText, candidateCount) => {
      return generateQuizBatchQuestions({
        subject: displaySubject,
        contextText,
        numQuestions: candidateCount,
      });
    });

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
          displaySubject,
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
      subject: displaySubject,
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
