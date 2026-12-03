import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';

/**
 * Page-level confusion heatmap: per (document, page) query counts built from
 * query_citations → chunks. Role-scoped like every analytics route. Optional
 * `documentId` param focuses on one document.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const documentId = searchParams.get('documentId') || undefined;
    const scope = await resolveScope(user);

    const csc = dashboardScopeClause(
      { stream: 'qc.stream', semester: 'qc.semester', section: 'qc.section', subject: 'qc.subject' },
      scope,
      1
    );

    let extra = '';
    const extraParams: any[] = [];
    let pIdx = csc.nextIdx;
    if (documentId) {
      extra = ` AND qc.document_id = $${pIdx}`;
      extraParams.push(documentId);
      pIdx++;
    }

    const res = await query(
      `SELECT d.id AS document_id, d.title, d.file_name, d.subject,
              c.page_start AS page,
              COUNT(DISTINCT qc.query_log_id)::int AS query_count
       FROM query_citations qc
       JOIN document_chunks c ON c.id = qc.chunk_id
       JOIN documents d ON d.id = qc.document_id
       WHERE qc.chunk_id IS NOT NULL${csc.sql}${extra}
       GROUP BY d.id, d.title, d.file_name, d.subject, c.page_start
       ORDER BY query_count DESC
       LIMIT 200;`,
      [...csc.params, ...extraParams]
    );

    // Document averages so the UI can express "page N is Nx hotter than the
    // document's average page".
    const perDoc = new Map<string, { count: number; pages: number }>();
    for (const r of res.rows as any[]) {
      const agg = perDoc.get(r.document_id) || { count: 0, pages: 0 };
      agg.count += r.query_count;
      agg.pages += 1;
      perDoc.set(r.document_id, agg);
    }

    const hotspots = (res.rows as any[]).map((r) => {
      const agg = perDoc.get(r.document_id)!;
      const avg = agg.pages > 0 ? agg.count / agg.pages : 0;
      return {
        document_id: r.document_id,
        title: r.title,
        file_name: r.file_name,
        subject: r.subject,
        page: r.page,
        query_count: r.query_count,
        density_vs_avg: avg > 0 ? Number((r.query_count / avg).toFixed(1)) : 1,
      };
    });

    return NextResponse.json({
      hotspots,
      total_documents: perDoc.size,
      scope_mode: scope.mode,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
