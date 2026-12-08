import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { canAccessDocument } from '@/lib/server/analyticsScope';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const { documentId } = await params;
    const docRes = await query(
      'SELECT id, stream, semester, section FROM documents WHERE id = $1;',
      [documentId]
    );
    if (!docRes.rowCount) return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
    const doc = docRes.rows[0] as any;

    if (user.scope === 'student' || user.role === 'student') {
      const profileRes = await query(
        'SELECT stream, sem, section FROM student_users WHERE id = $1;',
        [user.uid]
      );
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
      const profile = profileRes.rows[0] as any;
      const matches = (value: string | null, expected: string | null) =>
        !value || value === 'General' || value === expected;
      if (
        !matches(doc.stream, profile.stream) ||
        !matches(doc.semester, profile.sem) ||
        !matches(doc.section, profile.section)
      ) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    } else if (user.scope === 'dashboard' && user.role !== 'admin') {
      if (!(await canAccessDocument(user, documentId))) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    }

    const result = await query(
      `SELECT dc.id, dc.chapter_index, dc.title, dc.start_page, dc.end_page,
              dc.detection_method, COUNT(c.id)::int AS chunk_count
       FROM document_chapters dc
       LEFT JOIN document_chunks c ON c.chapter_id = dc.id
       WHERE dc.document_id = $1
       GROUP BY dc.id
       ORDER BY dc.chapter_index ASC;`,
      [documentId]
    );
    return NextResponse.json({ document_id: documentId, chapters: result.rows, total: result.rowCount ?? 0 });
  } catch (err: any) {
    console.error('[DocumentChapters] Failed to load chapter outline:', err);
    return NextResponse.json({ detail: 'Failed to load chapter outline.' }, { status: 500 });
  }
}
