import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/server/auth';
import { query } from '@/lib/server/db';

/**
 * Retrieval feedback: thumbs up/down on an assistant message. Ownership is
 * verified through the chat session — a student can only rate their own
 * conversation history.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });

    const body = await req.json();
    const { message_id, value } = body;
    if (!message_id || !['up', 'down'].includes(value)) {
      return NextResponse.json({ detail: 'message_id and value (up|down) are required' }, { status: 400 });
    }

    // Students rate their own messages; dashboard users rate messages in
    // sessions they... don't own. Restrict to students (chat is student-only).
    if (user.scope !== 'student' && user.role !== 'student') {
      return NextResponse.json({ detail: 'Only students can rate answers.' }, { status: 403 });
    }

    const res = await query(
      `UPDATE chat_messages m
       SET feedback = $1
       FROM chat_sessions s
       WHERE m.id = $2 AND m.session_id = s.id AND s.user_id = $3 AND m.role = 'assistant'
       RETURNING m.id;`,
      [value, message_id, user.uid]
    );

    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Message not found' }, { status: 404 });
    }

    return NextResponse.json({ message_id, feedback: value, success: true });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
