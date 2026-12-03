import { NextRequest, NextResponse } from 'next/server';
import { query } from '@/lib/server/db';
import { verifyPassword, createAccessToken, STUDENT_COOKIE_NAME, getCookieOptions } from '@/lib/server/auth';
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
      !checkRateLimit(`login:student:${ip}:${emailKey}`, 10, 5 * 60 * 1000).allowed ||
      !checkRateLimit(`login:student-ip:${ip}`, 30, 5 * 60 * 1000).allowed ||
      !checkRateLimit(`login:student-email:${emailKey}`, 10, 5 * 60 * 1000).allowed
    ) {
      return NextResponse.json(
        { detail: 'Too many login attempts. Please try again in a few minutes.' },
        { status: 429, headers: { 'Retry-After': '300' } }
      );
    }

    const res = await query(
      'SELECT id, email, password_hash, display_name, name, roll, stream, sem, section, avatar_url, token_version FROM student_users WHERE email = $1;',
      [email.trim().toLowerCase()]
    );

    if (res.rowCount === 0) {
      return NextResponse.json(
        { detail: 'Your email is not enrolled. Please contact your administrator to get access.' },
        { status: 403 }
      );
    }

    const student = res.rows[0];
    if (!student.password_hash) {
      return NextResponse.json(
        { detail: 'Account created with Google Sign-In. Please log in using Google.' },
        { status: 400 }
      );
    }

    const isValid = await verifyPassword(password, student.password_hash);
    if (!isValid) {
      return NextResponse.json({ detail: 'Invalid email or password' }, { status: 401 });
    }

    const token = await createAccessToken({
      uid: student.id,
      email: student.email,
      role: 'student',
      scope: 'student',
      displayName: student.display_name,
      tokenVersion: student.token_version ?? 0,
    });

    const response = NextResponse.json({
      uid: student.id,
      email: student.email,
      role: 'student',
      display_name: student.display_name,
      profile: {
        name: student.name,
        roll: student.roll,
        stream: student.stream,
        sem: student.sem,
        section: student.section,
        avatar_url: student.avatar_url,
      },
    });

    response.cookies.set(STUDENT_COOKIE_NAME, token, getCookieOptions());
    return response;
  } catch (err: any) {
    console.error('Student login error:', err);
    return NextResponse.json({ detail: err.message || 'Authentication error' }, { status: 500 });
  }
}
