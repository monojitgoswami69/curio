import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    const user = await getAuthUser(req);
    if (!user) {
      return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
    }

    const { sessionId } = await params;

    // Verify session belongs to user
    const sessionRes = await query('SELECT id FROM chat_sessions WHERE id = $1 AND user_id = $2;', [
      sessionId,
      user.uid,
    ]);

    if (sessionRes.rowCount === 0) {
      return NextResponse.json({ detail: 'Session not found' }, { status: 404 });
    }

    // Cursor pagination: ?before=<iso> fetches older messages; default
    // returns the most recent `limit` in ascending order.
    const { searchParams } = new URL(req.url);
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '100', 10) || 100, 10), 200);
    const before = searchParams.get('before');

    const queryParams: any[] = [sessionId];
    let where = '';
    if (before) {
      const d = new Date(before);
      if (!isNaN(d.getTime())) {
        where = ' AND created_at < $2';
        queryParams.push(d.toISOString());
      }
    }

    const res = await query(
      `SELECT id, role, content, sources, created_at
       FROM chat_messages
       WHERE session_id = $1${where}
       ORDER BY created_at DESC
       LIMIT $${queryParams.length + 1};`,
      [...queryParams, limit]
    );

    const messages = (res.rows as any[]).reverse(); // ascending for the client
    const hasMore = res.rowCount === limit;

    return NextResponse.json({
      session_id: sessionId,
      messages: messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        sources: m.sources,
        created_at: m.created_at.toISOString(),
      })),
      has_more: hasMore,
      oldest_created_at: messages.length ? messages[0].created_at : null,
    });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
