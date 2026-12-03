import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { toCsv, csvResponse } from '@/lib/server/csv';

/**
 * CSV export of the subject engagement table (per-subject queries, chunks,
 * students, density) — same scoping as GET /analytics/stream.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const scope = await resolveScope(user);
    const csc = dashboardScopeClause(
      { stream: 'qc.stream', semester: 'qc.semester', section: 'qc.section', subject: 'qc.subject' },
      scope,
      1
    );
    const chc = dashboardScopeClause(
      { stream: 'c.stream', semester: 'c.semester', section: 'c.section', subject: 'c.subject' },
      scope,
      1
    );

    const [queryRes, chunkRes] = await Promise.all([
      query(
        `SELECT qc.subject,
                COUNT(DISTINCT qc.query_log_id)::int AS query_count,
                COUNT(DISTINCT q.user_id)::int AS student_count
         FROM query_citations qc
         LEFT JOIN query_logs q ON q.id = qc.query_log_id
         WHERE qc.subject IS NOT NULL AND qc.subject != '' AND qc.subject != 'General'${csc.sql}
         GROUP BY qc.subject;`,
        csc.params
      ),
      query(
        `SELECT c.subject, COUNT(*)::int AS chunk_count
         FROM document_chunks c
         WHERE c.subject IS NOT NULL AND c.subject != ''${chc.sql}
         GROUP BY c.subject;`,
        chc.params
      ),
    ]);

    const chunkMap = new Map<string, number>(
      chunkRes.rows.map((r: any) => [String(r.subject).toLowerCase(), r.chunk_count])
    );
    const subjects = new Set<string>([
      ...queryRes.rows.map((r: any) => r.subject),
      ...chunkRes.rows.map((r: any) => r.subject),
    ]);

    const rows = [...subjects].sort().map((s) => {
      const q = queryRes.rows.find((r: any) => String(r.subject).toLowerCase() === s.toLowerCase());
      const queryCount = q?.query_count || 0;
      const chunkCount = chunkMap.get(s.toLowerCase()) || 0;
      return {
        subject: s,
        total_queries: queryCount,
        student_count: q?.student_count || 0,
        chunk_count: chunkCount,
        query_density: chunkCount > 0 ? Number((queryCount / chunkCount).toFixed(2)) : 0,
      };
    });

    const csv = toCsv(
      ['subject', 'total_queries', 'student_count', 'chunk_count', 'query_density'],
      rows
    );
    const stamp = new Date().toISOString().slice(0, 10);
    return csvResponse(`subject-analytics-${stamp}.csv`, csv);
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
