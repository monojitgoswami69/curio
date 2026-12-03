import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/server/db';
import { verifyPassword, createAccessToken, ADMIN_COOKIE_NAME, getCookieOptions } from '@/lib/server/auth';
import { checkRateLimit, clientIp } from '@/lib/server/rateLimit';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { email, password } = body;

    if (!email || !password) {
      return NextResponse.json({ detail: 'Email and password are required' }, { status: 400 });
    }

    // Brute-force protection: per-IP+email, per-IP, and per-email budgets
    // (the per-email counter survives IP rotation/header spoofing).
    const ip = clientIp(req);
    const emailKey = String(email).trim().toLowerCase();
    if (
      !checkRateLimit(`login:admin:${ip}:${emailKey}`, 10, 5 * 60 * 1000).allowed ||
      !checkRateLimit(`login:admin-ip:${ip}`, 30, 5 * 60 * 1000).allowed ||
      !checkRateLimit(`login:admin-email:${emailKey}`, 10, 5 * 60 * 1000).allowed
    ) {
      return NextResponse.json(
        { detail: 'Too many login attempts. Please try again in a few minutes.' },
        { status: 429, headers: { 'Retry-After': '300' } }
      );
    }

    const res = await query(
      'SELECT id, email, password_hash, role, display_name, organization_name, stream, department, token_version FROM dashboard_users WHERE email = $1;',
      [email.trim().toLowerCase()]
    );

    if (res.rowCount === 0) {
      return NextResponse.json({ detail: 'Invalid email or password' }, { status: 401 });
    }

    const user = res.rows[0];
    const isValid = await verifyPassword(password, user.password_hash);
    if (!isValid) {
      return NextResponse.json({ detail: 'Invalid email or password' }, { status: 401 });
    }

    const token = await createAccessToken({
      uid: user.id,
      email: user.email,
      role: user.role,
      scope: 'dashboard',
      displayName: user.display_name,
      stream: user.stream,
      orgId: user.organization_name,
      tokenVersion: user.token_version ?? 0,
    });

    // The httpOnly cookie is the credential — tokens are never returned in
    // the body (would hand the JWT to JavaScript, defeating XSS containment).
    const response = NextResponse.json({
      uid: user.id,
      email: user.email,
      role: user.role,
      display_name: user.display_name || user.email.split('@')[0],
      organization_name: user.organization_name,
      stream: user.stream,
    });

    response.cookies.set(ADMIN_COOKIE_NAME, token, getCookieOptions());
    return response;
  } catch (err: any) {
    console.error('Admin login error:', err);
    return NextResponse.json({ detail: err.message || 'Login error' }, { status: 500 });
  }
}
