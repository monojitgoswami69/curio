import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Student highlights: saved passages from the reading view.
 * GET — my highlights (optionally for one document).
 * POST — save a highlight { document_id, chunk_id?, page?, text }.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students have highlights.' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const documentId = searchParams.get('document_id');

    const res = documentId
      ? await query(
          `SELECT h.id, h.document_id, h.chunk_id, h.page, h.text, h.created_at, d.title AS document_title
           FROM highlights h JOIN documents d ON d.id = h.document_id
           WHERE h.user_id = $1 AND h.document_id = $2
           ORDER BY h.created_at DESC LIMIT 200;`,
          [user.uid, documentId]
        )
      : await query(
          `SELECT h.id, h.document_id, h.chunk_id, h.page, h.text, h.created_at, d.title AS document_title
           FROM highlights h JOIN documents d ON d.id = h.document_id
           WHERE h.user_id = $1
           ORDER BY h.created_at DESC LIMIT 200;`,
          [user.uid]
        );

    return NextResponse.json({
      highlights: res.rows.map((r: any) => ({
        ...r,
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
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students can save highlights.' }, { status: 403 });
    }

    const body = await req.json();
    const { document_id, chunk_id, page, text } = body;
    if (!document_id || !text || typeof text !== 'string' || !text.trim()) {
      return NextResponse.json({ detail: 'document_id and text are required' }, { status: 400 });
    }
    if (text.length > 2000) {
      return NextResponse.json({ detail: 'Highlight too long (max 2000 characters).' }, { status: 400 });
    }

    const res = await query(
      `INSERT INTO highlights (user_id, document_id, chunk_id, page, text)
       SELECT su.id, d.id, c.id, $4, $5
       FROM student_users su
       JOIN documents d ON d.id = $2
       LEFT JOIN document_chunks c ON c.id = $3 AND c.document_id = d.id
       WHERE su.id = $1
         AND (LOWER(d.stream) = LOWER(su.stream) OR d.stream = 'General' OR d.stream IS NULL)
         AND (d.semester = su.sem OR d.semester = 'General' OR d.semester IS NULL)
         AND (
           (su.section IS NOT NULL AND (LOWER(d.section) = LOWER(su.section) OR d.section = 'General' OR d.section IS NULL))
           OR (su.section IS NULL AND (d.section = 'General' OR d.section IS NULL))
         )
         AND ($3::uuid IS NULL OR c.id IS NOT NULL)
       RETURNING id, created_at;`,
      [user.uid, document_id, chunk_id || null, page ? Math.max(1, Math.floor(Number(page))) : null, text.trim()]
    );

    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Document or chunk not found in your scope' }, { status: 404 });
    }

    return NextResponse.json({
      id: res.rows[0].id,
      created_at: new Date(res.rows[0].created_at).toISOString(),
      message: 'Highlight saved',
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
