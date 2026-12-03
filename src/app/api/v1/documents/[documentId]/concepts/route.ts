import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { canAccessDocument } from '@/lib/server/analyticsScope';

/**
 * Key concepts extracted during ingestion — a per-document glossary.
 * Students are scope-checked; dashboard users via canAccessDocument.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { documentId } = await params;

    if (user.scope === 'student' || user.role === 'student') {
      const profileRes = await query('SELECT stream, sem, section FROM student_users WHERE id = $1;', [
        user.uid,
      ]);
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
      const p = profileRes.rows[0] as any;
      const docRes = await query('SELECT stream, semester, section FROM documents WHERE id = $1;', [documentId]);
      if (docRes.rowCount === 0) {
        return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
      }
      const d = docRes.rows[0] as any;
      const ok = (chunk: string | null, val: string) =>
        !chunk || chunk === 'General' || chunk === val;
      if (!ok(d.stream, p.stream) || !ok(d.semester, p.sem) || !ok(d.section, p.section)) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    } else if (user.scope === 'dashboard' && user.role !== 'admin') {
      const allowed = await canAccessDocument(user, documentId);
      if (!allowed) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    }

    const res = await query(
      `SELECT term, definition, page FROM document_concepts WHERE document_id = $1 ORDER BY page ASC NULLS LAST, term ASC;`,
      [documentId]
    );

    return NextResponse.json({ concepts: res.rows, total: res.rowCount ?? 0 });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
