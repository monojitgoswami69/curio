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
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, created_at;`,
      [user.uid, document_id, chunk_id || null, page ? Math.max(1, Math.floor(Number(page))) : null, text.trim()]
    );

    return NextResponse.json({
      id: res.rows[0].id,
      created_at: new Date(res.rows[0].created_at).toISOString(),
      message: 'Highlight saved',
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
