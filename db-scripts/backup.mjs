#!/usr/bin/env node

/**
 * Database backup — pg_dump | gzip into ./backups with retention pruning.
 *
 * Usage: npm run db:backup
 * Requires pg_dump on PATH (present in the postgres container and with a
 * local PostgreSQL install). Configure retention via BACKUP_RETENTION_DAYS.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadEnv() {
  const envLocal = path.join(rootDir, '.env.local');
  const envDefault = path.join(rootDir, '.env');
  const target = fs.existsSync(envLocal) ? envLocal : fs.existsSync(envDefault) ? envDefault : null;
  if (target) {
    const content = fs.readFileSync(target, 'utf8');
    content.split('\n').forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const [key, ...rest] = trimmed.split('=');
        const val = rest.join('=').trim().replace(/^["']|["']$/g, '');
        if (key && !process.env[key.trim()]) process.env[key.trim()] = val;
      }
    });
  }
}

loadEnv();

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('❌ DATABASE_URL is not set');
  process.exit(1);
}

const backupDir = path.join(rootDir, 'backups');
const retentionDays = parseInt(process.env.BACKUP_RETENTION_DAYS || '14', 10);
if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const rawPath = path.join(backupDir, `curio-${stamp}.sql`);
const gzPath = `${rawPath}.gz`;

console.log('🗄️  Backing up database...');
try {
  // Connection params come from the URL; pg_dump also accepts the URL directly.
  execFileSync('pg_dump', ['--no-owner', '--no-privileges', '--dbname', connectionString, '--file', rawPath], {
    stdio: 'inherit',
  });

  const raw = fs.readFileSync(rawPath);
  fs.writeFileSync(gzPath, zlib.gzipSync(raw, { level: 9 }));
  fs.unlinkSync(rawPath);

  const size = (fs.statSync(gzPath).size / 1024 / 1024).toFixed(2);
  console.log(`✅ Backup written: ${gzPath} (${size} MB)`);
} catch (err) {
  if (err.code === 'ENOENT') {
    console.error('❌ pg_dump not found on PATH. Install PostgreSQL client tools, or run inside the postgres container:');
    console.error('   docker compose exec postgres pg_dump --no-owner --no-privileges siksha_saathi | gzip > backup.sql.gz');
    process.exit(1);
  }
  throw err;
}

// Retention pruning
const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
const removed = [];
for (const f of fs.readdirSync(backupDir)) {
  const full = path.join(backupDir, f);
  if (/^(?:curio|siksha)-/.test(f) && f.endsWith('.sql.gz') && fs.statSync(full).mtimeMs < cutoff) {
    fs.unlinkSync(full);
    removed.push(f);
  }
}
if (removed.length) {
  console.log(`🧹 Pruned ${removed.length} backup(s) older than ${retentionDays} days`);
}
console.log('Done.');
