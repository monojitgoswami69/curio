import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { validateUploadTarget } from '@/lib/server/analyticsScope';
import { generateQuizBatchQuestions, ProviderEgressDisabledError } from '@/lib/server/llm';
import { checkRateLimit } from '@/lib/server/rateLimit';
import { selectQuizContext } from '@/lib/server/quizContext';

const MAX_CANDIDATES_PER_REQUEST = 10;

/** Generate one teacher-review batch from chapter-balanced class material. */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }
    if (!checkRateLimit(`assign-gen:${user.uid}`, 15, 60 * 60 * 1000).allowed) {
      return NextResponse.json({ detail: 'Too many generations. Please wait.' }, { status: 429 });
    }

    const body = await req.json();
    const { subject, stream, semester, section, document_id, file_name, chapter_id } = body;
    if (!subject || !stream || !semester || !section) {
      return NextResponse.json(
        { detail: 'subject, stream, semester, and section are required' },
        { status: 400 }
      );
    }
    if (chapter_id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(chapter_id))) {
      return NextResponse.json({ detail: 'Invalid chapter selection' }, { status: 400 });
    }

    const verdict = await validateUploadTarget(user, { stream, semester, section, subject });
    if (!verdict.ok) return NextResponse.json({ detail: verdict.detail }, { status: 403 });

    const clauses = [
      `(LOWER(document_chunks.stream) = LOWER($1) OR document_chunks.stream = 'General' OR document_chunks.stream IS NULL)`,
      `(document_chunks.semester = $2 OR document_chunks.semester = 'General' OR document_chunks.semester IS NULL)`,
      `(LOWER(document_chunks.section) = LOWER($3) OR document_chunks.section = 'General' OR document_chunks.section IS NULL)`,
      `(LOWER(document_chunks.subject) = LOWER($4) OR document_chunks.subject = 'General' OR document_chunks.subject IS NULL)`,
    ];
    const params: any[] = [stream, semester, section, subject];
    if (document_id) {
      params.push(document_id);
      clauses.push(`document_chunks.document_id = $${params.length}`);
    }
    if (file_name) {
      params.push(file_name);
      clauses.push(`LOWER(document_chunks.file_name) = LOWER($${params.length})`);
    }
    if (chapter_id) {
      params.push(chapter_id);
      clauses.push(`document_chunks.chapter_id = $${params.length}`);
    }

    const res = await query(
      `SELECT document_chunks.id::text AS id,
              document_chunks.document_id::text AS document_id,
              document_chunks.chapter_id::text AS chapter_id,
              document_chunks.chunk_index, document_chunks.raw_content,
              document_chunks.title, document_chunks.file_name,
              document_chunks.page_start, document_chunks.page_end,
              document_chunks.embedding_local::text AS embedding_local,
              document_chapters.chapter_index,
              document_chapters.title AS chapter_title
       FROM document_chunks
       LEFT JOIN document_chapters ON document_chapters.id = document_chunks.chapter_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY document_chunks.document_id, document_chunks.chapter_id NULLS FIRST,
                document_chunks.chunk_index ASC
       LIMIT 12000;`,
      params
    );
    if (!res.rowCount) {
      return NextResponse.json(
        { detail: `No material indexed for ${stream}/sem ${semester}/section ${section} in "${subject}".` },
        { status: 400 }
      );
    }

    const selection = selectQuizContext(res.rows as any[], { maxChunks: 60 });
    if (!selection.contextParts.length) {
      return NextResponse.json({ detail: 'No usable course excerpts were found for this class.' }, { status: 400 });
    }

    const requested = Number.parseInt(String(body.num_questions), 10) || 10;
    const count = Math.min(MAX_CANDIDATES_PER_REQUEST, Math.max(3, requested));
    const excludeQuestions = Array.isArray(body.exclude_questions)
      ? body.exclude_questions.filter((item: unknown): item is string => typeof item === 'string').slice(0, 40)
      : [];
    const contextText = selection.contextParts.map((part) => part.contextText).join('\n\n');
    const generated = await generateQuizBatchQuestions({
      subject,
      contextText,
      numQuestions: count,
      avoidQuestions: excludeQuestions,
    });
    const allowedChunkIds = new Set(
      selection.chunks.map((row) => String(row.id || `${row.document_id || 'doc'}:${row.chunk_index ?? 'x'}`))
    );
    const questions = generated.map((question) => ({
      ...question,
      source_chunk_ids: (question.source_chunk_ids || []).filter((id) => allowedChunkIds.has(id)),
    }));

    return NextResponse.json({
      questions,
      num_questions: questions.length,
      selected_chunk_count: selection.chunks.length,
    });
  } catch (err: any) {
    console.error('Assignment candidate generation error:', err);
    return NextResponse.json(
      { detail: err.message || 'Failed to generate questions' },
      { status: err instanceof ProviderEgressDisabledError ? err.statusCode : 500 }
    );
  }
}
