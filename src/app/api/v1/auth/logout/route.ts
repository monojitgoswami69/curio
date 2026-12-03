import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, STUDENT_COOKIE_NAME, ADMIN_COOKIE_NAME, getCookieOptions, bumpTokenVersion } from '@/lib/server/auth';

export async function POST(req: NextRequest) {
  // Revoking server-side: bump the user's token_version so every issued JWT
  // (this device and any other) stops working immediately.
  try {
    const user = await getAuthUser(req);
    if (user) {
      await bumpTokenVersion(user.uid, user.scope === 'dashboard' ? 'dashboard' : 'student');
    }
  } catch {}

  const { searchParams } = new URL(req.url);
  const scope = searchParams.get('scope');

  const res = NextResponse.json({ success: true, message: 'Logged out successfully' });
  const clearOpts = { ...getCookieOptions(0), maxAge: 0 };

  if (scope === 'admin') {
    res.cookies.set(ADMIN_COOKIE_NAME, '', clearOpts);
  } else if (scope === 'student') {
    res.cookies.set(STUDENT_COOKIE_NAME, '', clearOpts);
  } else {
    // Clear both
    res.cookies.set(ADMIN_COOKIE_NAME, '', clearOpts);
    res.cookies.set(STUDENT_COOKIE_NAME, '', clearOpts);
  }

  return res;
}
