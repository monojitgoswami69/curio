import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';
import { resolveScope, dashboardScopeClause } from '@/lib/server/analyticsScope';
import { toCsv, csvResponse } from '@/lib/server/csv';

/**
 * CSV export of the student directory. Admin: all; HOD: their streams —
 * same scoping as GET /students (faculty have no student-PII access).
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin', 'hod'])) {
      return NextResponse.json({ detail: 'Access denied' }, { status: 403 });
    }

    let dsc = { sql: '', params: [] as any[], nextIdx: 1 };
    if (user.role !== 'admin') {
      const scope = await resolveScope(user);
      dsc = dashboardScopeClause({ stream: 's.stream', semester: 's.sem', section: 's.section' }, scope, 1);
    }

    const res = await query(
      `SELECT s.email, s.display_name, s.name, s.roll, s.stream, s.sem, s.section, s.created_at
       FROM student_users s
       WHERE 1=1${dsc.sql}
       ORDER BY s.created_at DESC
       LIMIT 5000;`,
      [...dsc.params]
    );

    const csv = toCsv(
      ['email', 'name', 'roll', 'stream', 'semester', 'section', 'enrolled_at'],
      res.rows.map((s: any) => ({
        email: s.email,
        name: s.name || s.display_name || '',
        roll: s.roll || '',
        stream: s.stream || '',
        semester: s.sem || '',
        section: s.section || '',
        enrolled_at: s.created_at ? new Date(s.created_at).toISOString().slice(0, 10) : '',
      }))
    );

    const stamp = new Date().toISOString().slice(0, 10);
    return csvResponse(`students-${stamp}.csv`, csv);
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
