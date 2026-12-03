import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * In-app notifications for students.
 * GET — latest 20 + unread count.
 * POST — mark read ({ ids?: string[], all?: boolean }).
 */
export async function GET(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ notifications: [], unread: 0 });
    }

    const res = await query(
      `SELECT id, type, title, body, link, read, created_at
       FROM notifications
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 20;`,
      [user.uid]
    );
    const unread = await query(
      `SELECT COUNT(*)::int AS unread FROM notifications WHERE user_id = $1 AND read = false;`,
      [user.uid]
    );

    return NextResponse.json({
      notifications: res.rows.map((r: any) => ({
        ...r,
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
      })),
      unread: unread.rows[0]?.unread || 0,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Forbidden' }, { status: 403 });
    }

    const body = await req.json().catch(() => ({}));
    if (body.all) {
      await query(`UPDATE notifications SET read = true WHERE user_id = $1 AND read = false;`, [user.uid]);
      return NextResponse.json({ success: true, all: true });
    }
    const ids: string[] = Array.isArray(body.ids) ? body.ids.slice(0, 100) : [];
    if (ids.length === 0) {
      return NextResponse.json({ detail: 'ids or all is required' }, { status: 400 });
    }
    await query(
      `UPDATE notifications SET read = true WHERE user_id = $1 AND id = ANY($2::uuid[]);`,
      [user.uid, ids]
    );
    return NextResponse.json({ success: true, marked: ids.length });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
