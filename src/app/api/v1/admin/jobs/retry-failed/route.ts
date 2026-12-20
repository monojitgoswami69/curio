import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { logAudit } from '@/lib/server/audit';

/**
 * Bulk recovery: requeue every failed/stuck ingestion job in one shot.
 * Each job's document is flipped back to 'processing' so the KB reflects it.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const jobs = await query(
      `WITH candidates AS (
         SELECT d.id,j.id AS job_id FROM documents d
         JOIN LATERAL (SELECT id,status,updated_at FROM ingestion_jobs WHERE document_id=d.id
             ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 1) j ON true
         WHERE (j.status='failed' AND NOT EXISTS (SELECT 1 FROM ingestion_jobs a WHERE a.document_id=d.id AND a.status IN ('pending','running')))
            OR (j.status='running' AND j.updated_at < now()-interval '30 minutes')
         ORDER BY d.id FOR UPDATE OF d SKIP LOCKED
       ), requeued AS (
         UPDATE ingestion_jobs j SET status='pending', attempts=0, error=NULL, locked_at=NULL, updated_at=now()
         FROM candidates c WHERE j.id=c.job_id AND (j.status='failed' OR
             (j.status='running' AND j.updated_at < now()-interval '30 minutes')) RETURNING j.document_id
       ) UPDATE documents d SET status='processing', processing_stage='queued', processing_progress=10, error_message=NULL
         FROM requeued r WHERE d.id=r.document_id RETURNING d.id;`,
      []
    );

    await logAudit({
      userId: user.uid,
      userEmail: user.email,
      role: user.role,
      action: 'jobs.retry_failed',
      targetType: 'ingestion_job',
      details: { requeued: jobs.rowCount ?? 0 },
    });

    return NextResponse.json({
      requeued: jobs.rowCount ?? 0,
      message: `Requeued ${jobs.rowCount ?? 0} ingestion job(s).`,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
