/**
 * Authentication Service (JWT, Password Hashing, Google OAuth 2.0 & Secure Cookies)
 */

import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { OAuth2Client } from 'google-auth-library';
import { NextRequest } from 'next/server';
import { query } from './db';

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  // No fallback secret in ANY environment — a publicly-known signing key lets
  // anyone mint admin JWTs. Set JWT_SECRET in .env.local (see .env.example).
  throw new Error('CRITICAL SECURITY ERROR: JWT_SECRET environment variable is missing. Copy .env.example to .env.local and set a long random secret.');
}
const secretKey = new TextEncoder().encode(JWT_SECRET);
const googleClient = new OAuth2Client(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID);
const BCRYPT_ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || '10', 10);

// Preserve existing session cookies across the product rebrand.
export const STUDENT_COOKIE_NAME = 'siksha_student_session';
export const ADMIN_COOKIE_NAME = 'siksha_admin_session';

/**
 * Returns standard secure cookie options
 */
export function getCookieOptions(maxAgeSeconds = 7 * 24 * 60 * 60) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: maxAgeSeconds,
  };
}

export interface TokenPayload {
  uid: string;
  email: string;
  role: string;
  scope: 'student' | 'dashboard';
  displayName?: string;
  tokenVersion?: number;
  [key: string]: any;
}

/**
 * Token revocation: reject tokens whose version no longer matches the user's
 * current token_version (bumped on logout / password change). Missing payload
 * version is treated as 0 so pre-existing tokens survive the migration.
 */
export async function checkTokenVersion(user: TokenPayload): Promise<boolean> {
  try {
    const table = user.scope === 'dashboard' ? 'dashboard_users' : 'student_users';
    const res = await query(`SELECT token_version FROM ${table} WHERE id = $1;`, [user.uid]);
    if (res.rowCount === 0) return false;
    const current = res.rows[0].token_version ?? 0;
    return (user.tokenVersion ?? 0) === current;
  } catch {
    // DB problems fail closed — the routes need the DB anyway.
    return false;
  }
}

/** Invalidate every token issued so far for this user. */
export async function bumpTokenVersion(userId: string, scope: 'student' | 'dashboard'): Promise<void> {
  const table = scope === 'dashboard' ? 'dashboard_users' : 'student_users';
  await query(`UPDATE ${table} SET token_version = COALESCE(token_version, 0) + 1, updated_at = NOW() WHERE id = $1;`, [
    userId,
  ]);
}

/**
 * Hash plain text password using bcryptjs
 */
export async function hashPassword(plainText: string): Promise<string> {
  const salt = await bcrypt.genSalt(BCRYPT_ROUNDS);
  return bcrypt.hash(plainText, salt);
}

/**
 * Verify password against hashed string
 */
export async function verifyPassword(plainText: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plainText, hash);
}

/**
 * Create a signed JWT access token
 */
export async function createAccessToken(payload: TokenPayload, expiresIn = '7d'): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(secretKey);
}

/**
 * Decode and verify JWT token
 */
export async function verifyAccessToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey, {
      algorithms: ['HS256'],
    });
    return payload as unknown as TokenPayload;
  } catch (err) {
    return null;
  }
}

/**
 * Verify Google ID token from GCP Google Sign-In
 */
export async function verifyGoogleIdToken(idToken: string): Promise<{
  googleId: string;
  email: string;
  name: string;
  picture?: string;
} | null> {
  const clientId = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  // Fail closed: without an audience, the library would accept ID tokens
  // minted for ANY Google OAuth client.
  if (!clientId || clientId.includes('dummy')) {
    console.error('Google ID token verification failed: NEXT_PUBLIC_GOOGLE_CLIENT_ID is not configured.');
    return null;
  }
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken,
      audience: clientId,
    });
    const payload = ticket.getPayload();
    if (!payload || !payload.email) return null;

    return {
      googleId: payload.sub,
      email: payload.email,
      name: payload.name || payload.email.split('@')[0],
      picture: payload.picture,
    };
  } catch (err) {
    console.error('Google ID token verification failed:', err);
    return null;
  }
}

/**
 * Extract and verify current user from Request Cookies (preferred) or Authorization Header (fallback).
 * Scope-aware: on admin routes, prefers the admin cookie; on student routes, prefers
 * the student cookie. Falls back to the other cookie ONLY if the preferred one is
 * absent — but the caller must verify `user.scope` matches expectations.
 */
export async function getAuthUser(req: NextRequest): Promise<TokenPayload | null> {
  const path = req.nextUrl?.pathname || '';
  const searchScope = req.nextUrl?.searchParams?.get('scope');
  const isAdminRoute = searchScope === 'admin' || searchScope === 'dashboard' || path.includes('/admin') || path.includes('/dashboard');
  const isStudentExplicit = searchScope === 'student';

  // Token revocation: verify the payload's version against the DB before
  // trusting any candidate token.
  const valid = async (user: TokenPayload | null): Promise<TokenPayload | null> => {
    if (!user) return null;
    return (await checkTokenVersion(user)) ? user : null;
  };

  // 1. If explicitly requesting student scope, only check student cookie
  if (isStudentExplicit) {
    const studentToken = req.cookies.get(STUDENT_COOKIE_NAME)?.value;
    if (studentToken) {
      const user = await valid(await verifyAccessToken(studentToken));
      if (user && user.scope !== 'dashboard') return user;
    }
  } else if (isAdminRoute) {
    // 2. Admin routes or explicitly admin scope: check admin cookie
    const adminToken = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
    if (adminToken) {
      const user = await valid(await verifyAccessToken(adminToken));
      if (user && user.scope === 'dashboard') return user;
    }
    // Fall back to student cookie on admin routes only if not explicitly admin/dashboard scope
    if (!searchScope) {
      const studentToken = req.cookies.get(STUDENT_COOKIE_NAME)?.value;
      if (studentToken) {
        const user = await valid(await verifyAccessToken(studentToken));
        if (user) return user;
      }
    }
  } else {
    // 3. Student routes: check student cookie first, then fallback to admin
    const studentToken = req.cookies.get(STUDENT_COOKIE_NAME)?.value;
    if (studentToken) {
      const user = await valid(await verifyAccessToken(studentToken));
      if (user) return user;
    }
    const adminToken = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
    if (adminToken) {
      const user = await valid(await verifyAccessToken(adminToken));
      if (user) return user;
    }
  }

  // 4. Fallback to Authorization Bearer header
  const authHeader = req.headers.get('authorization') || req.headers.get('Authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return valid(await verifyAccessToken(authHeader.split(' ')[1]));
  }

  return null;
}

/**
 * Enforce role-based access control
 */
export function requireRole(user: TokenPayload | null, allowedRoles: string[]): boolean {
  if (!user) return false;
  return allowedRoles.includes(user.role) || user.role === 'admin';
}

// NOTE: dashboard scope resolution (multi-stream HOD + faculty assignments)
// lives in `analyticsScope.ts` — `resolveScope` / `dashboardScopeClause` /
// `getAllowedStreams`. The legacy single-stream helpers were removed in favor
// of the multi-assignment model.

