import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { generateFlashcardFromSelection, ProviderEgressDisabledError } from '@/lib/server/llm';
import { checkRateLimit } from '@/lib/server/rateLimit';

/**
 * Convert a student's highlighted passage into a flashcard: the surrounding
 * chunk grounds the LLM, the generated card is persisted with default SM-2
 * scheduling and returned for immediate review.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students can create flashcards.' }, { status: 403 });
    }

    if (!checkRateLimit(`fc-select:${user.uid}`, 30, 60 * 60 * 1000).allowed) {
      return NextResponse.json({ detail: 'Too many flashcards created recently.' }, { status: 429 });
    }

    const body = await req.json();
    const { chunk_id, selection, page } = body;
    if (!chunk_id || !selection || typeof selection !== 'string' || selection.trim().length < 10) {
      return NextResponse.json(
        { detail: 'chunk_id and a selection of at least 10 characters are required' },
        { status: 400 }
      );
    }

    const chunkRes = await query(
      `SELECT c.raw_content, c.page_start, c.subject, c.stream
       FROM document_chunks c
       JOIN student_users su ON su.id = $1
       WHERE c.id = $2
         AND (LOWER(c.stream) = LOWER(su.stream) OR c.stream = 'General' OR c.stream IS NULL)
         AND (c.semester = su.sem OR c.semester = 'General' OR c.semester IS NULL)
         AND (
           (su.section IS NOT NULL AND (LOWER(c.section) = LOWER(su.section) OR c.section = 'General' OR c.section IS NULL))
           OR (su.section IS NULL AND (c.section = 'General' OR c.section IS NULL))
         );`,
      [user.uid, chunk_id]
    );
    if (chunkRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Chunk not found in your scope' }, { status: 404 });
    }
    const chunk = chunkRes.rows[0] as any;

    const card = await generateFlashcardFromSelection(selection.trim(), chunk.raw_content, chunk.subject || 'General');

    const ins = await query(
      `INSERT INTO flashcards (user_id, subject, front, back, source_page)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, front, back, subject, due_at;`,
      [user.uid, chunk.subject || 'General', card.front, card.back, page ? Math.floor(Number(page)) : chunk.page_start]
    );

    return NextResponse.json({ card: ins.rows[0], message: 'Flashcard created — it is due now' });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message || 'Failed to create flashcard' }, { status: err instanceof ProviderEgressDisabledError ? err.statusCode : 500 });
  }
}
