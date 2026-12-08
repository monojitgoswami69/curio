import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { generateFlashcards, ProviderEgressDisabledError } from '@/lib/server/llm';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { checkRateLimit } from '@/lib/server/rateLimit';

/**
 * Generate SM-2 flashcards from the student's course material (scoped like
 * quiz generation). Cards are persisted with default SM-2 scheduling and are
 * due immediately.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students can generate flashcards.' }, { status: 403 });
    }

    if (!checkRateLimit(`flashcards-gen:${user.uid}`, 10, 10 * 60 * 1000).allowed) {
      return NextResponse.json(
        { detail: 'Too many flashcard generations in a short period. Please wait a bit.' },
        { status: 429, headers: { 'Retry-After': '300' } }
      );
    }

    const body = await req.json();
    const {
      subject = 'General',
      num_cards = 10,
      document_id,
      chapter_id,
      file_name,
      module,
    } = body;
    if (chapter_id && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(chapter_id)) {
      return NextResponse.json({ detail: 'Invalid chapter selection.' }, { status: 400 });
    }

    // Students are pinned to their enrollment profile (no override possible).
    const profileRes = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [
      user.uid,
    ]);
    if (!profileRes.rowCount) {
      return NextResponse.json({ detail: 'Student profile not found' }, { status: 404 });
    }
    const profile = profileRes.rows[0] as any;

    let sql = `SELECT raw_content, title, file_name, subject, page_start, document_id FROM document_chunks WHERE 1=1`;
    const params: any[] = [];
    let pIdx = 1;

    sql += ` AND (LOWER(stream) = LOWER($${pIdx}) OR stream = 'General' OR stream IS NULL)`;
    params.push(profile.stream);
    pIdx++;
    sql += ` AND (semester = $${pIdx} OR semester = 'General' OR semester IS NULL)`;
    params.push(profile.sem);
    pIdx++;
    if (profile.section) {
      sql += ` AND (LOWER(section) = LOWER($${pIdx}) OR section = 'General' OR section IS NULL)`;
      params.push(profile.section);
      pIdx++;
    }
    if (subject && subject !== 'All Subjects') {
      sql += ` AND (LOWER(subject) = LOWER($${pIdx}) OR subject = 'General' OR subject IS NULL)`;
      params.push(subject);
      pIdx++;
    }
    if (file_name) {
      sql += ` AND LOWER(file_name) = LOWER($${pIdx})`;
      params.push(file_name);
      pIdx++;
    }
    if (module && module !== 'All') {
      sql += ` AND (LOWER(module) = LOWER($${pIdx}) OR module = 'General' OR module IS NULL)`;
      params.push(module);
      pIdx++;
    }
    if (document_id) {
      sql += ` AND document_id = $${pIdx}`;
      params.push(document_id);
      pIdx++;
    }
    if (chapter_id) {
      sql += ` AND chapter_id = $${pIdx}`;
      params.push(chapter_id);
      pIdx++;
    }

    sql += ` ORDER BY chunk_index ASC LIMIT 30;`;
    const res = await query(sql, params);

    if (!res.rowCount || res.rowCount === 0) {
      return NextResponse.json(
        {
          detail:
            'No course material found for this scope/subject yet. Upload or select material first — flashcards are generated strictly from your course materials.',
        },
        { status: 400 }
      );
    }

    // Sections carry page numbers so the model can tag each card's source page.
    const contextText = res.rows
      .map(
        (r: any, i: number) =>
          `--- Section ${i + 1} (${r.title || r.file_name}, page ${r.page_start || 1}) ---\n${r.raw_content}`
      )
      .join('\n\n');
    const pageToDoc = new Map<number, string>();
    for (const r of res.rows as any[]) {
      if (r.page_start && r.document_id && !pageToDoc.has(r.page_start)) {
        pageToDoc.set(r.page_start, r.document_id);
      }
    }

    const numCards = Math.min(Math.max(Number(num_cards) || 10, 3), 30);
    const cards = await generateFlashcards({ subject, contextText, numCards });

    // Persist with default SM-2 scheduling, due immediately.
    const inserted: any[] = [];
    for (const card of cards) {
      const docId = card.page ? pageToDoc.get(card.page) || null : null;
      const r = await query(
        `INSERT INTO flashcards (user_id, subject, front, back, source_doc_id, source_page)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, front, back, subject, source_page, due_at;`,
        [user.uid, subject || 'General', card.front, card.back, docId, card.page ?? null]
      );
      if (r.rows[0]) inserted.push(r.rows[0]);
    }

    return NextResponse.json({
      generated: inserted.length,
      cards: inserted,
    });
  } catch (err: any) {
    console.error('Flashcard generation error:', err);
    return NextResponse.json({ detail: err.message || 'Failed to generate flashcards' }, { status: err instanceof ProviderEgressDisabledError ? err.statusCode : 500 });
  }
}
