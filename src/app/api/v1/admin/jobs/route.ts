import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Ingestion job queue view (admin/HOD): every job with its document, status,
 * attempt budget, and error — the ops view over the worker's queue.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const status = searchParams.get('status');

    const res = await query(
      `SELECT j.id, j.document_id, j.status, j.attempts, j.max_attempts, j.error,
              j.locked_at, j.created_at, j.updated_at,
              d.title, d.file_name, d.stream, d.semester, d.section, d.subject, d.processing_stage, d.processing_progress, d.status AS document_status
       FROM ingestion_jobs j
       JOIN documents d ON d.id = j.document_id
       WHERE ($1::text IS NULL OR j.status = $1::text)
       ORDER BY j.updated_at DESC
       LIMIT 200;`,
      [status && status !== 'all' ? status : null]
    );

    return NextResponse.json({
      jobs: res.rows.map((r: any) => ({
        ...r,
        locked_at: r.locked_at ? new Date(r.locked_at).toISOString() : null,
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null,
      })),
      total: res.rowCount ?? 0,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
