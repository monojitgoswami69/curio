#!/usr/bin/env node

/**
 * Ensures required PostgreSQL extensions exist before schema operations.
 *
 * `drizzle-kit push` hard-depends on the `vector` type (pgvector); without this
 * step it fails with a cryptic `type "vector" does not exist` on any database
 * that wasn't initialized via docker-compose's init-extensions.sql mount.
 *
 * Usage: node db-scripts/ensure-extensions.mjs   (run as a DB superuser)
 */

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadEnv() {
  const envLocal = path.join(rootDir, '.env.local');
  const envDefault = path.join(rootDir, '.env');

  if (typeof process.loadEnvFile === 'function') {
    if (fs.existsSync(envLocal)) {
      process.loadEnvFile(envLocal);
    } else if (fs.existsSync(envDefault)) {
      process.loadEnvFile(envDefault);
    }
  } else {
    const targetFile = fs.existsSync(envLocal) ? envLocal : fs.existsSync(envDefault) ? envDefault : null;
    if (targetFile) {
      const content = fs.readFileSync(targetFile, 'utf8');
      content.split('\n').forEach((line) => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const [key, ...rest] = trimmed.split('=');
          const val = rest.join('=').trim().replace(/^["']|["']$/g, '');
          if (key && !process.env[key.trim()]) {
            process.env[key.trim()] = val;
          }
        }
      });
    }
  }
}

loadEnv();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('❌ ERROR: DATABASE_URL is not set in environment or .env.local');
  process.exit(1);
}

let hostname = '';
try {
  hostname = new URL(connectionString).hostname.toLowerCase().replace(/^\[|\]$/g, '');
} catch {
  // Keep TLS enabled when the connection URL cannot be parsed.
}
const isLocal = ['localhost', '127.0.0.1', '::1', 'postgres'].includes(hostname);
const pool = new pg.Pool({
  connectionString,
  ...(isLocal ? { ssl: false } : { ssl: { rejectUnauthorized: false } }),
  connectionTimeoutMillis: 10000,
});

async function ensureExtensions() {
  console.log('🧩 Ensuring required PostgreSQL extensions...');
  const client = await pool.connect();
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS vector;');
    const res = await client.query("SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';");
    if (res.rowCount > 0) {
      console.log(`   ✅ vector (pgvector v${res.rows[0].extversion}) ready`);
    } else {
      throw new Error('vector extension still missing after CREATE EXTENSION');
    }
  } catch (err) {
    if (String(err.message).includes('must be superuser') || err.code === '42501') {
      console.error(
        '   ❌ Insufficient privileges to CREATE EXTENSION vector. Run it as a superuser:\n' +
          '      psql "$DATABASE_URL" -c \'CREATE EXTENSION IF NOT EXISTS vector;\''
      );
      process.exit(1);
    }
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

ensureExtensions().catch((err) => {
  console.error('❌ Extension check failed:', err.message);
  process.exit(1);
});
