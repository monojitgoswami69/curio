import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { query } from '@/lib/server/db';
import { getAuthUser, requireRole, hashPassword, bumpTokenVersion } from '@/lib/server/auth';
import { logAudit } from '@/lib/server/audit';

/**
 * Admin-generated password reset links — no email infrastructure needed.
 *
 * POST /api/v1/auth/reset-link  { uid, scope: 'student' | 'dashboard' }
 *   (admin only) → stores a hashed one-time token (1h expiry) and returns the
 *   plain link the admin copies to the user over any channel.
 *
 * POST /api/v1/auth/reset-link  { token, new_password }   (public)
 *   → redeems the token: sets the password, bumps token_version (all old
 *   sessions die), clears the token.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));

    // ---- Mode 1: admin generates a reset link ----
    if (body.uid) {
      const user = await getAuthUser(req);
      if (!user) return NextResponse.json({ detail: 'Unauthorized' }, { status: 401 });
      if (!requireRole(user, ['admin'])) {
        return NextResponse.json({ detail: 'Admin permissions required' }, { status: 403 });
      }

      const scope: 'student' | 'dashboard' = body.scope === 'dashboard' ? 'dashboard' : 'student';
      const table = scope === 'dashboard' ? 'dashboard_users' : 'student_users';

      const target = await query(`SELECT email FROM ${table} WHERE id = $1;`, [body.uid]);
      if (target.rowCount === 0) {
        return NextResponse.json({ detail: 'User not found.' }, { status: 404 });
      }

      const token = crypto.randomBytes(24).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

      await query(
        `UPDATE ${table} SET reset_token_hash = $1, reset_token_expires = $2 WHERE id = $3;`,
        [tokenHash, expires.toISOString(), body.uid]
      );

      await logAudit({
        userId: user.uid,
        userEmail: user.email,
        role: user.role,
        action: 'password_reset_link.issued',
        targetType: scope === 'dashboard' ? 'dashboard_user' : 'student',
        details: { uid: body.uid, email: target.rows[0].email, expires: expires.toISOString() },
      });

      return NextResponse.json({
        reset_path: `/login?reset=${token}&scope=${scope}`,
        expires_at: expires.toISOString(),
        message: 'One-time reset link generated (valid 1 hour). Copy it to the user now — it is not stored in plaintext.',
      });
    }

    // ---- Mode 2: public redemption ----
    const { token, new_password } = body;
    if (!token || !new_password) {
      return NextResponse.json({ detail: 'token and new_password are required' }, { status: 400 });
    }
    if (String(new_password).length < 8) {
      return NextResponse.json({ detail: 'Password must be at least 8 characters.' }, { status: 400 });
    }

    const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');

    for (const table of ['student_users', 'dashboard_users'] as const) {
      const res = await query(
        `SELECT id, email, reset_token_expires FROM ${table}
         WHERE reset_token_hash = $1 AND reset_token_expires > NOW();`,
        [tokenHash]
      );
      if ((res.rowCount ?? 0) > 0) {
        const row = res.rows[0];
        const passwordHash = await hashPassword(new_password);
        await query(
          `UPDATE ${table}
           SET password_hash = $1,
               token_version = COALESCE(token_version, 0) + 1,
               reset_token_hash = NULL,
               reset_token_expires = NULL,
               updated_at = NOW()
           WHERE id = $2;`,
          [passwordHash, row.id]
        );
        const isDashboard = table === 'dashboard_users';
        await bumpTokenVersion(row.id, isDashboard ? 'dashboard' : 'student');
        await logAudit({
          userEmail: row.email,
          role: isDashboard ? 'dashboard' : 'student',
          action: 'password_reset_link.redeemed',
          targetType: isDashboard ? 'dashboard_user' : 'student',
          details: { email: row.email },
        });
        return NextResponse.json({ message: 'Password updated. You can now sign in with the new password.' });
      }
    }

    return NextResponse.json({ detail: 'Invalid or expired reset link.' }, { status: 400 });
  } catch (err: any) {
    return NextResponse.json({ detail: err.message }, { status: 500 });
  }
}
