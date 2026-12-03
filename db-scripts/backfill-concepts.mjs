#!/usr/bin/env node

/**
 * Concepts backfill — extracts key concepts for documents that were ingested
 * before the concept-extraction feature existed (or whose extraction failed).
 *
 * Uses each document's existing chunks as the source text — no re-download.
 * One Gemini call per document, sequential with a small delay to stay well
 * within rate limits.
 *
 * Usage: npm run db:backfill-concepts [-- --limit=20]
 */

import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function loadEnv() {
  for (const f of ['.env.local', '.env']) {
    const p = path.join(rootDir, f);
    if (fs.existsSync(p)) {
      const content = fs.readFileSync(p, 'utf8');
      content.split('\n').forEach((line) => {
        const t = line.trim();
        if (t && !t.startsWith('#') && t.includes('=')) {
          const [k, ...rest] = t.split('=');
          const v = rest.join('=').trim().replace(/^["']|["']$/g, '');
          if (k && !process.env[k.trim()]) process.env[k.trim()] = v;
        }
      });
      break;
    }
  }
}

loadEnv();

const apiKey = (process.env.GEMINI_API_KEY || '').trim();
const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const limit = limitArg ? parseInt(limitArg.split('=')[1], 10) || 20 : 20;

if (!apiKey || apiKey.startsWith('dummy') || apiKey.startsWith('your_')) {
  console.error('❌ GEMINI_API_KEY is not configured — cannot extract concepts.');
  process.exit(1);
}

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes('localhost') || process.env.DATABASE_URL?.includes('127.0.0.1')
    ? false
    : { rejectUnauthorized: false },
});

async function extractConcepts(text, fileName) {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 12000);
  const prompt = `Extract the 15 most important key concepts/terms from this academic document ("${fileName}").
Return strict JSON: {"concepts": [{"term": "...", "definition": "...", "page": integer_or_null}]}
- term: the concept name as written in the document.
- definition: 1-2 sentence definition grounded in the document.
- page: null (pages unavailable in backfill).

Document text:
${clean}`;

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 2048, responseMimeType: 'application/json' },
      }),
    }
  );
  if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
  const raw = (await resp.json())?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
  if (!raw) return [];
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const data = JSON.parse(cleaned);
  const items = Array.isArray(data) ? data : data.concepts || [];
  const out = [];
  const seen = new Set();
  for (const item of items) {
    const term = String(item.term || '').trim();
    if (!term || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push({ term: term.slice(0, 200), definition: String(item.definition || '').trim() || null });
    if (out.length >= 15) break;
  }
  return out;
}

async function main() {
  const docs = await pool.query(
    `SELECT d.id, d.title, d.file_name,
            (SELECT COUNT(*)::int FROM document_concepts c WHERE c.document_id = d.id) AS concept_count,
            string_agg(c.raw_content, E'\\n\\n' ORDER BY c.chunk_index) AS text
     FROM documents d
     JOIN document_chunks c ON c.document_id = d.id
     WHERE d.status = 'ready'
     GROUP BY d.id
     HAVING (SELECT COUNT(*) FROM document_concepts c WHERE c.document_id = d.id) = 0
     ORDER BY d.created_at DESC
     LIMIT $1;`,
    [limit]
  );

  if (docs.rowCount === 0) {
    console.log('✅ Every ready document already has concepts. Nothing to do.');
    await pool.end();
    return;
  }

  console.log(`📚 Backfilling concepts for ${docs.rowCount} document(s)...\n`);
  let ok = 0;
  let failed = 0;

  for (const doc of docs.rows) {
    process.stdout.write(`→ ${doc.title} … `);
    try {
      const concepts = await extractConcepts(doc.text, doc.file_name);
      if (concepts.length === 0) {
        console.log('no concepts extracted');
        failed++;
        continue;
      }
      for (const c of concepts) {
        await pool.query(
          `INSERT INTO document_concepts (document_id, term, definition) VALUES ($1, $2, $3);`,
          [doc.id, c.term, c.definition]
        );
      }
      console.log(`${concepts.length} concepts`);
      ok++;
    } catch (err) {
      console.log(`failed: ${err.message}`);
      failed++;
    }
    await new Promise((r) => setTimeout(r, 1500)); // rate-limit friendly
  }

  console.log(`\n🎉 Done. ${ok} document(s) processed, ${failed} failed/skipped.`);
  await pool.end();
}

main().catch((err) => {
  console.error('❌ Backfill failed:', err.message);
  process.exit(1);
});
