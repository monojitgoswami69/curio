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
      `UPDATE ingestion_jobs
       SET status = 'pending', attempts = 0, error = NULL, locked_at = NULL, updated_at = NOW()
       WHERE status IN ('failed')
          OR (status = 'running' AND locked_at < NOW() - INTERVAL '30 minutes')
       RETURNING id, document_id;`,
      []
    );

    for (const job of jobs.rows as any[]) {
      await query(
        `UPDATE documents SET status = 'processing', processing_progress = 10, error_message = NULL WHERE id = $1;`,
        [job.document_id]
      );
    }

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
