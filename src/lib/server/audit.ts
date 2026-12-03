/**
 * Audit Logging and Query Tracking Service
 */

import { query } from './db';

export async function logAudit({
  userId,
  userEmail,
  role,
  action,
  targetType,
  details = {},
}: {
  userId?: string;
  userEmail?: string;
  role?: string;
  action: string;
  targetType?: string;
  details?: Record<string, any>;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO audit_logs (user_id, user_email, role, action, target_type, details)
       VALUES ($1, $2, $3, $4, $5, $6);`,
      [userId || null, userEmail || null, role || null, action, targetType || null, JSON.stringify(details)]
    );
  } catch (err: any) {
    console.error('Audit log error:', err.message);
  }
}

export async function logStudentQuery({
  userId,
  queryText,
  subject,
  stream,
  semester,
  section,
  topChunkId,
  gapReason,
}: {
  userId?: string;
  queryText: string;
  subject?: string;
  stream?: string;
  semester?: string;
  section?: string;
  topChunkId?: string;
  gapReason?: string;
}): Promise<string | null> {
  try {
    // Missing scope dimensions are stored as NULL — 'General' would pollute
    // role-scoped analytics (every hod/faculty sees 'General' rows).
    const res = await query(
      `INSERT INTO query_logs (user_id, query_text, subject, stream, semester, section, top_chunk_id, gap_reason)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id;`,
      [
        userId || null,
        queryText,
        subject || null,
        stream || null,
        semester || null,
        section || null,
        topChunkId || null,
        gapReason || null,
      ]
    );
    return res.rows[0]?.id || null;
  } catch (err: any) {
    console.error('Query log error:', err.message);
    return null;
  }
}
