import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query, transaction } from '@/lib/server/db';
import { canManageDocument } from '@/lib/server/analyticsScope';
import { logAudit } from '@/lib/server/audit';

/**
 * Re-queue a failed (or stuck) document for ingestion: resets its job and
 * flips the document back to 'processing' so the worker picks it up again.
 * The worker's chunk-replacement transaction makes reprocessing idempotent.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Permission denied' }, { status: 403 });
    }

    const { documentId } = await params;

    const docRes = await query(
      'SELECT id, title, status, uploaded_by, stream FROM documents WHERE id = $1;',
      [documentId]
    );
    if (docRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
    }
    const doc = docRes.rows[0];

    const allowed = await canManageDocument(user, {
      uploaded_by: doc.uploaded_by,
      stream: doc.stream,
    });
    if (!allowed) {
      return NextResponse.json(
        { detail: 'You can only re-index documents you uploaded or manage.' },
        { status: 403 }
      );
    }

    const conflict = await transaction(async client => {
      const locked = await client.query('SELECT stream FROM documents WHERE id=$1 FOR UPDATE', [documentId]);
      if (!locked.rowCount) return NextResponse.json({ detail: 'Document not found' }, { status: 404 });
      if (locked.rows[0].stream !== doc.stream) return NextResponse.json({ detail: 'Document scope changed' }, { status: 409 });
      const active = await client.query("SELECT id FROM ingestion_jobs WHERE document_id=$1 AND status IN ('pending','running')", [documentId]);
      if (active.rowCount) return NextResponse.json({ detail: 'Document is already being processed.' }, { status: 409 });
      const job = await client.query(`UPDATE ingestion_jobs SET status='pending', attempts=0, error=NULL, locked_at=NULL, updated_at=now()
        WHERE id=(SELECT id FROM ingestion_jobs WHERE document_id=$1 ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 1)`, [documentId]);
      if (!job.rowCount) await client.query('INSERT INTO ingestion_jobs (document_id) VALUES ($1)', [documentId]);
      await client.query("UPDATE documents SET status='processing', processing_stage='queued', processing_progress=10, error_message=NULL WHERE id=$1", [documentId]);
    });
    if (conflict) return conflict;

    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'document.reindex',
      targetType: 'document',
      details: { document_id: documentId, title: doc.title, previous_status: doc.status },
    });

    return NextResponse.json({
      message: `Re-indexing queued for "${doc.title}". The worker will pick it up shortly.`,
      document_id: documentId,
      status: 'processing',
    });
  } catch (err: any) {
    console.error('Reindex endpoint error:', err);
    return NextResponse.json({ detail: err.message || 'Reindex failed' }, { status: 500 });
  }
}
