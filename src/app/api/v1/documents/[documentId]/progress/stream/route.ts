import { NextRequest } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { canAccessDocument } from '@/lib/server/analyticsScope';

const TICK_MS = 1500;
const MAX_LIFETIME_MS = 10 * 60 * 1000;

/**
 * SSE stream of live ingestion progress for one document.
 * Emits `data: {status, processing_progress, total_chunks, job_status, error}`
 * every 1.5s and closes with `data: {"final": true}` when the document
 * reaches 'ready' or 'failed' (or after 10 minutes).
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ documentId: string }> }
) {
  const user = await getAuthUser(req);
  if (!user) {
    return new Response(JSON.stringify({ detail: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (user.scope === 'student' || user.role === 'student') {
    return new Response(JSON.stringify({ detail: 'Forbidden' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const { documentId } = await params;

  if (user.scope === 'dashboard' && user.role !== 'admin') {
    const allowed = await canAccessDocument(user, documentId);
    if (!allowed) {
      return new Response(JSON.stringify({ detail: 'Access denied for this material.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lifetime: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const close = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        if (lifetime) clearTimeout(lifetime);
        try {
          controller.close();
        } catch {}
      };
      req.signal.addEventListener('abort', close);

      const tick = async () => {
        if (closed) return;
        try {
          const res = await query(
            `SELECT d.status, d.processing_progress, d.processing_stage, d.total_chunks, d.error_message,
                    j.status AS job_status
             FROM documents d
             LEFT JOIN LATERAL (
               SELECT status FROM ingestion_jobs
               WHERE document_id = d.id ORDER BY created_at DESC LIMIT 1
             ) j ON TRUE
             WHERE d.id = $1;`,
            [documentId]
          );
          if (closed) return;
          if (res.rowCount === 0) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ final: true, status: 'deleted', error: 'Document not found' })}\n\n`));
            close();
            return;
          }
          const row = res.rows[0];
          const final = row.status === 'ready' || row.status === 'failed';
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ ...row, final })}\n\n`));
          if (final) close();
          else timer = setTimeout(tick, TICK_MS);
        } catch (err: any) {
          if (closed) return;
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: err.message })}\n\n`));
          close();
        }
      };

      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ open: true })}\n\n`));
      lifetime = setTimeout(close, MAX_LIFETIME_MS);
      await tick();
    },
    cancel() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (lifetime) clearTimeout(lifetime);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
