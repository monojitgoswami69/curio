/**
 * Simple in-memory sliding-window rate limiter for auth endpoints.
 *
 * Single-process only (fine for the local/docker single-instance deployment);
 * a multi-instance deployment should swap this for a shared store.
 */

const buckets = new Map<string, number[]>();
const MAX_BUCKETS = 10_000;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((ts) => now - ts < windowMs);

  if (hits.length >= limit) {
    buckets.set(key, hits);
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000)),
    };
  }

  hits.push(now);
  buckets.set(key, hits);

  // Prevent unbounded memory growth from key rotation attacks.
  if (buckets.size > MAX_BUCKETS) {
    for (const [k, v] of buckets) {
      if (v.every((ts) => now - ts >= windowMs)) buckets.delete(k);
      if (buckets.size <= MAX_BUCKETS / 2) break;
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function clientIp(req: { headers: { get(name: string): string | null } }): string {
  // X-Forwarded-For is client-spoofable — honor it only behind a trusted proxy.
  // Without TRUST_PROXY every request shares one bucket, so login routes MUST
  // also keep a per-email budget (they do).
  if (process.env.TRUST_PROXY === 'true') {
    return (
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-real-ip') ||
      'local'
    );
  }
  return 'local';
}
