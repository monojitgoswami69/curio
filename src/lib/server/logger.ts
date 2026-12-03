/**
 * Structured logging with request-scoped IDs — adopt incrementally in the
 * critical request paths (query/stream, ingest) so cross-service failures
 * can be correlated with the worker and embedding-service logs.
 */
import crypto from 'crypto';

export function newRequestId(): string {
  return crypto.randomBytes(6).toString('hex');
}

type Level = 'info' | 'warn' | 'error';

export function log(level: Level, requestId: string, message: string, meta?: Record<string, any>) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    request_id: requestId,
    message,
    ...(meta ? { meta } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
