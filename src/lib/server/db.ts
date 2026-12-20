/**
 * PostgreSQL access for the web app.
 *
 * query() chooses a driver from DATABASE_URL: Neon hosts use the
 * @neondatabase/serverless HTTP driver, where each statement is a stateless
 * HTTPS request; every other host, including local Docker, uses a `pg` Pool.
 *
 * getDbPool() provides that Pool. transaction() needs it because a transaction
 * must hold one connection, which the HTTP driver cannot do. Standalone
 * scripts in db-scripts/ use `pg` directly.
 */

import { Pool, PoolClient, PoolConfig } from 'pg';
import { neon } from '@neondatabase/serverless';

let pool: Pool | null = null;

/**
 * Local Compose services do not enable TLS. Every other PostgreSQL host uses
 * certificate-verified TLS by default; do not infer that a database is local
 * merely because it is not hosted by Neon.
 */
export function getPostgresSslConfig(connectionString: string): PoolConfig['ssl'] {
  let hostname = '';
  try {
    hostname = new URL(connectionString).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    // Invalid or absent URLs must not silently downgrade a remote connection.
    return { rejectUnauthorized: true };
  }

  const localHosts = new Set(['localhost', '127.0.0.1', '::1', 'db', 'postgres', 'host.docker.internal']);
  const isLocalHost =
    localHosts.has(hostname) || hostname.endsWith('.localhost') || hostname.endsWith('.local');

  return isLocalHost ? false : { rejectUnauthorized: true };
}

export function getDbPool(): Pool {
  if (!pool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      console.warn('⚠️ DATABASE_URL not set in environment variables');
    }

    const config: PoolConfig = {
      connectionString: connectionString || '',
      // Local Docker needs SSL off; remote PostgreSQL must use verified TLS.
      ssl: getPostgresSslConfig(connectionString || ''),
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 5000,
    };

    pool = new Pool(config);

    pool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL client:', err);
    });
  }

  return pool;
}

let _neonSql: ReturnType<typeof neon> | null = null;

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getDbPool().connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

function getNeonSql() {
  if (!_neonSql) {
    _neonSql = neon(process.env.DATABASE_URL || '');
  }
  return _neonSql;
}

export async function query<T = any>(
  text: string,
  params?: any[]
): Promise<{ rows: T[]; rowCount: number | null }> {
  const connectionString = process.env.DATABASE_URL || '';
  const isNeon = connectionString.includes('neon.tech');
  const isLocal = !isNeon;

  try {
    if (isLocal) {
      const p = getDbPool();
      const res = await p.query(text, params);
      return { rows: res.rows as T[], rowCount: res.rowCount };
    } else {
      const nSql = getNeonSql();
      const rows = await nSql.query(text, params);
      return { rows: rows as T[], rowCount: Array.isArray(rows) ? rows.length : 0 };
    }
  } catch (err: any) {
    console.error(`PostgreSQL Query Error [${text.slice(0, 80)}...]:`, err.message);
    throw err;
  }
}

