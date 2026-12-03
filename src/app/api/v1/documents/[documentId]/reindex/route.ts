import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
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

    if (doc.status === 'processing') {
      return NextResponse.json(
        { detail: 'Document is already being processed.' },
        { status: 409 }
      );
    }

    // Reset the existing job, or create one if this document never got one
    // (e.g. legacy rows). attempts reset to 0 so it gets a fresh retry budget.
    const jobRes = await query(
      `UPDATE ingestion_jobs
       SET status = 'pending', attempts = 0, error = NULL, locked_at = NULL, updated_at = NOW()
       WHERE id = (
         SELECT id FROM ingestion_jobs WHERE document_id = $1
         ORDER BY created_at DESC LIMIT 1
       )
       RETURNING id;`,
      [documentId]
    );
    if (jobRes.rowCount === 0) {
      await query(`INSERT INTO ingestion_jobs (document_id, status) VALUES ($1, 'pending');`, [
        documentId,
      ]);
    }

    await query(
      `UPDATE documents SET status = 'processing', processing_progress = 10, error_message = NULL WHERE id = $1;`,
      [documentId]
    );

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
