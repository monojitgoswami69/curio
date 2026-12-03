import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { canAccessDocument } from '@/lib/server/analyticsScope';

/**
 * Reading view: the cited chunk plus its neighboring chunks in document
 * order, so a student sees the passage IN CONTEXT with the cited one marked.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string; chunkId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { documentId, chunkId } = await params;

    const chunkRes = await query(
      `SELECT c.id, c.document_id, c.chunk_index, c.page_start, c.file_name, d.stream, d.uploaded_by
       FROM document_chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.id = $1 AND c.document_id = $2;`,
      [chunkId, documentId]
    );
    if (chunkRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Chunk not found' }, { status: 404 });
    }
    const chunk = chunkRes.rows[0] as any;

    if (user.scope === 'student' || user.role === 'student') {
      const profileRes = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [
        user.uid,
      ]);
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
      const p = profileRes.rows[0] as any;
      const ok = (v: string | null, val: string) => !v || v === 'General' || v === val;
      if (!ok(chunk.stream, p.stream)) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    } else if (user.scope === 'dashboard' && user.role !== 'admin') {
      const allowed = await canAccessDocument(user, documentId);
      if (!allowed) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    }

    // ±2 chunks around the cited one, in reading order
    const res = await query(
      `SELECT id, chunk_index, raw_content, page_start, paragraph_id, chunk_type
       FROM document_chunks
       WHERE document_id = $1
         AND chunk_index BETWEEN GREATEST(0, $2::int - 2) AND $2::int + 2
       ORDER BY chunk_index ASC;`,
      [documentId, chunk.chunk_index]
    );

    return NextResponse.json({
      focus_chunk_id: chunkId,
      page: chunk.page_start,
      file_name: chunk.file_name,
      chunks: res.rows.map((c: any) => ({
        id: c.id,
        chunk_index: c.chunk_index,
        raw_content: c.raw_content,
        page_start: c.page_start,
        paragraph_id: c.paragraph_id,
        chunk_type: c.chunk_type,
        is_focus: c.id === chunkId,
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
