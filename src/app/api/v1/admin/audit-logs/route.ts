import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, requireRole } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Admin audit-log viewer: paged, filterable (action substring, actor email
 * substring, date range). Ordered newest first.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (!requireRole(user, ['admin'])) {
      return NextResponse.json({ detail: 'Admin permissions required' }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action')?.trim();
    const actor = searchParams.get('actor')?.trim();
    const from = searchParams.get('from');
    const to = searchParams.get('to');
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get('pageSize') || '50', 10) || 50));

    let where = '';
    const params: any[] = [];
    let p = 1;
    if (action) {
      where += ` AND action ILIKE $${p}`;
      params.push(`%${action}%`);
      p++;
    }
    if (actor) {
      where += ` AND user_email ILIKE $${p}`;
      params.push(`%${actor}%`);
      p++;
    }
    if (from) {
      const d = new Date(from);
      if (!isNaN(d.getTime())) {
        where += ` AND created_at >= $${p}`;
        params.push(d.toISOString());
        p++;
      }
    }
    if (to) {
      const d = new Date(to);
      if (!isNaN(d.getTime())) {
        // inclusive end-of-day
        d.setDate(d.getDate() + 1);
        where += ` AND created_at < $${p}`;
        params.push(d.toISOString());
        p++;
      }
    }

    const countRes = await query(`SELECT COUNT(*)::int AS total FROM audit_logs WHERE 1=1${where};`, params);
    const total = countRes.rows[0]?.total || 0;

    const rows = await query(
      `SELECT id, user_id, user_email, role, action, target_type, details, created_at
       FROM audit_logs
       WHERE 1=1${where}
       ORDER BY created_at DESC
       LIMIT $${p} OFFSET $${p + 1};`,
      [...params, pageSize, (page - 1) * pageSize]
    );

    return NextResponse.json({
      logs: rows.rows.map((r: any) => ({
        id: r.id,
        user_id: r.user_id,
        actor: r.user_email || 'System',
        role: r.role,
        action: r.action,
        target_type: r.target_type,
        details: r.details,
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
      })),
      total,
      page,
      pageSize,
      hasMore: page * pageSize < total,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
