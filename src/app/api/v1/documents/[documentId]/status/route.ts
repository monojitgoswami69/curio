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
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { documentId } = await params;

    const res = await query(
      `SELECT id, title, file_name, mime_type, status, processing_progress, processing_stage, total_chunks, error_message, created_at, stream, semester, section
       FROM documents
       WHERE id = $1;`,
      [documentId]
    );

    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
    }

    // Scope check: students can only access documents in their scope (fail
    // closed when the profile row is gone); hod/faculty within their scope.
    if (user.scope === 'student' || user.role === 'student') {
      const profileRes = await query(
        'SELECT stream, sem, section FROM student_users WHERE id = $1;',
        [user.uid]
      ).catch(() => ({ rows: [], rowCount: 0 }));
      if (!profileRes.rowCount) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
      const p = profileRes.rows[0] as any;
      const doc = res.rows[0] as any;
      const streamOk =
        !doc.stream || doc.stream === 'General' || doc.stream.toLowerCase() === (p.stream || '').toLowerCase();
      const semOk =
        !doc.semester || doc.semester === 'General' || String(doc.semester) === String(p.sem);
      const secOk =
        !doc.section || doc.section === 'General' || doc.section.toLowerCase() === (p.section || '').toLowerCase();
      if (!streamOk || !semOk || !secOk) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    } else if (user.scope === 'dashboard' && user.role !== 'admin') {
      const allowed = await canAccessDocument(user, documentId);
      if (!allowed) {
        return NextResponse.json({ detail: 'Access denied for this material.' }, { status: 403 });
      }
    }

    const doc = res.rows[0];
    return NextResponse.json({
      document_id: doc.id,
      title: doc.title,
      file_name: doc.file_name,
      mime_type: doc.mime_type,
      status: doc.status || 'ready',
      processing_progress: doc.processing_progress || 0,
      processing_stage: doc.processing_stage,
      total_chunks: doc.total_chunks || 0,
      error_message: doc.error_message || null,
      created_at: doc.created_at,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message || 'Status check failed' }, { status: 500 });
  }
}
