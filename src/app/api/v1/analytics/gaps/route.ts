import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';

/**
 * Content Gap Radar: aggregated queries the tutor could NOT answer from the
 * student's materials (no retrieval results, or out-of-scope reranker gate).
 * These are the institution's material blind spots — faculty/HOD actionable.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod', 'faculty'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const minCount = Math.min(Math.max(parseInt(searchParams.get('min_count') || '2', 10) || 2, 1), 50);
    const scope = await resolveScope(user);

    const csc = dashboardScopeClause(
      { stream: 'q.stream', semester: 'q.semester', section: 'q.section', subject: 'q.subject' },
      scope,
      1
    );

    const res = await query(
      `SELECT LOWER(TRIM(q.query_text)) AS norm_query,
              MAX(q.query_text) AS query_text,
              COUNT(*)::int AS asked_count,
              MAX(q.created_at) AS last_asked_at,
              MAX(q.gap_reason) AS gap_reason,
              ARRAY_AGG(DISTINCT COALESCE(q.stream, 'General')) AS streams
       FROM query_logs q
       WHERE q.gap_reason IS NOT NULL${csc.sql}
       GROUP BY LOWER(TRIM(q.query_text))
       HAVING COUNT(*) >= $${csc.nextIdx}
       ORDER BY asked_count DESC, last_asked_at DESC
       LIMIT 50;`,
      [...csc.params, minCount]
    );

    return NextResponse.json({
      gaps: res.rows.map((r: any) => ({
        query: r.query_text,
        asked_count: r.asked_count,
        last_asked_at: r.last_asked_at ? new Date(r.last_asked_at).toISOString() : null,
        gap_reason: r.gap_reason,
        streams: (r.streams || []).filter(Boolean),
      })),
      scope_mode: scope.mode,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
