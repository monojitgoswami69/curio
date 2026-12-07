#!/usr/bin/env node
// Isolated PostgreSQL reproduction of src/lib/server/hybridRetrieval.ts for the fixed textbook corpus.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Client } = require('pg');
const ROOT = __dirname;
const RESULTS = path.join(ROOT, 'results');
const readJsonl = f => fs.readFileSync(path.join(ROOT, f), 'utf8').trim().split(/\r?\n/).map(x => JSON.parse(x));
const corpus = readJsonl('corpus_chunks.jsonl');
const cases = readJsonl('cases.jsonl');
const simFile = process.argv[2];
if (!simFile) throw new Error('usage: node evaluate_hybrid.js results/<model>_vectors.json.gz');
const sim = JSON.parse(zlib.gunzipSync(fs.readFileSync(simFile)).toString('utf8'));
const VECTOR_LIMIT = Number.parseInt(process.argv[3] || '25',10);
const OUTPUT_NAME = process.argv[4] || sim.model_name;
if (!Number.isInteger(VECTOR_LIMIT) || VECTOR_LIMIT < 1) throw new Error('vector limit must be a positive integer');
const client = new Client({host:'127.0.0.1', port:55432, database:'ragbench', user:'bench', password:'bench-only'});
const STOP = new Set('a an and are as at be by can did do does for from how in is it its of on or that the their them these this to was what when where which who why with using using'.split(' '));
function keywordOrQuery(text) {
  const terms = [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]).filter(t=>t.length>1&&!STOP.has(t)))];
  return terms.join(' | ');
}

function calc(entries, rankingName) {
  const ans = entries.filter(c => c.answerable);
  const rrs = [], hits = Object.fromEntries([1,5,10,12,25,50].map(k => [k, 0]));
  const recalls = Object.fromEntries([1,5,10,12,25,50].map(k => [k, []]));
  for (const c of ans) {
    const ranked = sim.rankings[c.id][rankingName];
    const gold = new Set(c.gold_chunk_ids.map(String));
    const rank = ranked.findIndex(x => gold.has(x.id)) + 1;
    rrs.push(rank ? 1/rank : 0);
    for (const k of [1,5,10,12,25,50]) {
      const ids = ranked.slice(0,k).map(x => x.id);
      if (ids.some(id => gold.has(id))) hits[k]++;
      recalls[k].push(ids.filter(id => gold.has(id)).length / gold.size);
    }
  }
  const mean = xs => xs.length ? xs.reduce((a,b)=>a+b,0)/xs.length : null;
  return {n:ans.length, hit_at_k:Object.fromEntries(Object.entries(hits).map(([k,v])=>[k,v/ans.length])),
    mrr_at_12:mean(rrs), qrel_recall_at_k:Object.fromEntries(Object.entries(recalls).map(([k,v])=>[k,mean(v)]))};
}
function split(c) { return parseInt(c.id.replace(/\D/g,''),10) % 5 === 0 ? 'holdout' : 'development'; }

async function main() {
  await client.connect();
  await client.query('CREATE EXTENSION IF NOT EXISTS vector');
  await client.query('DROP TABLE IF EXISTS textbook_eval_chunks');
  const dimension=Object.values(sim.vectors)[0].length;
  await client.query(`CREATE TABLE textbook_eval_chunks (
    id text PRIMARY KEY, content text NOT NULL, embedding vector(${dimension}) NOT NULL,
    search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED)`);
  // The same cosine operator, PostgreSQL simple-config full-text matching/ranking, and limits as the app.
  for (let i=0; i<corpus.length; i+=50) {
    const batch = corpus.slice(i,i+50), vals=[], args=[];
    for (const row of batch) {
      const v = sim.vectors[row.id];
      if (!v) throw new Error(`Missing vector for ${row.id}`);
      const n=args.length; args.push(row.id,row.text,`[${v.join(',')}]`);
      vals.push(`($${n+1},$${n+2},$${n+3}::vector)`);
    }
    await client.query(`INSERT INTO textbook_eval_chunks(id,content,embedding) VALUES ${vals.join(',')}`,args);
  }
  await client.query('CREATE INDEX textbook_eval_chunks_fts ON textbook_eval_chunks USING gin(search_vector)');
  sim.rankings = {};
  for (const c of cases) {
    const qvec = `[${sim.queries[c.id].join(',')}]`;
    const orQuery = keywordOrQuery(c.query);
    const dense=await client.query(`SELECT id, 1-(embedding <=> $1::vector) AS score FROM textbook_eval_chunks ORDER BY embedding <=> $1::vector LIMIT ${VECTOR_LIMIT}`,[qvec]);
    const keyword=await client.query(`SELECT id, ts_rank_cd(search_vector, plainto_tsquery('simple',$1)) AS score FROM textbook_eval_chunks WHERE search_vector @@ plainto_tsquery('simple',$1) ORDER BY ts_rank_cd(search_vector, plainto_tsquery('simple',$1)) DESC LIMIT 15`,[c.query]);
    const keywordOr=await client.query(`SELECT id, ts_rank_cd(search_vector, to_tsquery('simple',$1)) AS score FROM textbook_eval_chunks WHERE search_vector @@ to_tsquery('simple',$1) ORDER BY ts_rank_cd(search_vector, to_tsquery('simple',$1)) DESC LIMIT 15`,[orQuery]);
    const dr=dense.rows.map(x=>({id:x.id,score:Number(x.score)}));
    const kr=keyword.rows.map(x=>({id:x.id,score:Number(x.score)}));
    const okr=keywordOr.rows.map(x=>({id:x.id,score:Number(x.score)}));
    const dmap=new Map(dr.map((x,i)=>[x.id,i+1])), kmap=new Map(kr.map((x,i)=>[x.id,i+1]));
    const omap=new Map(okr.map((x,i)=>[x.id,i+1]));
    const all=new Map();
    for(const x of [...dr,...kr]) {
      if(!all.has(x.id)) all.set(x.id,{id:x.id,dense_rank:dmap.get(x.id)||null,keyword_rank:kmap.get(x.id)||null,keyword_or_rank:omap.get(x.id)||null,dense_score:dmap.has(x.id)?dr[dmap.get(x.id)-1].score:0,keyword_score:kmap.has(x.id)?kr[kmap.get(x.id)-1].score:0,keyword_or_score:omap.has(x.id)?okr[omap.get(x.id)-1].score:0});
    }
    const fused=[...all.values()].map(x=>({...x,rrf_score:(x.dense_rank?1/(60+x.dense_rank):0)+(x.keyword_rank?1/(60+x.keyword_rank):0)}))
      .sort((a,b)=>b.rrf_score-a.rrf_score || b.dense_score-a.dense_score);
    const fusedOr=[...new Map([...dr,...okr].map(x=>[x.id,{id:x.id,dense_rank:dmap.get(x.id)||null,keyword_or_rank:omap.get(x.id)||null,dense_score:dmap.has(x.id)?dr[dmap.get(x.id)-1].score:0}])).values()]
      .map(x=>({...x,rrf_score:(x.dense_rank?1/(60+x.dense_rank):0)+(x.keyword_or_rank?1/(60+x.keyword_or_rank):0)}))
      .sort((a,b)=>b.rrf_score-a.rrf_score || b.dense_score-a.dense_score);
    sim.rankings[c.id]={dense:dr,keyword:kr,keyword_or:okr,rrf:fused,rrf_or:fusedOr};
  }
  const groups={all:cases,development:cases.filter(c=>split(c)==='development'),holdout:cases.filter(c=>split(c)==='holdout')};
  const output={benchmark:'OpenStax University Physics Volume 1 exact-chunk retrieval v1',
    corpus_chunks:corpus.length, answerable_cases:cases.filter(c=>c.answerable).length,
    methods:{dense:`PostgreSQL pgvector cosine, top ${VECTOR_LIMIT} candidates`,keyword:"Application baseline: plainto_tsquery('simple') AND-all-terms, ts_rank_cd, top 15 candidates",keyword_or:"Exploratory variant: lowercase Unicode alphanumeric terms, remove common English stopwords, join remaining terms with OR, PostgreSQL to_tsquery('simple'), top 15 candidates",rrf:`Application RRF: k=60, vector top ${VECTOR_LIMIT}+keyword top 15 candidate union, score tie-break by cosine, reranking disabled, evaluated final top 12`,rrf_or:`Same fixed RRF k=60 using dense top ${VECTOR_LIMIT} plus exploratory OR lexical top 15`},
    split_rule:'Deterministic case ID numeric suffix modulo 5: 0 is holdout, others development. Fixed settings were chosen from the application; no tuning used the holdout.',
    metrics:Object.fromEntries(Object.entries(groups).map(([g,cs])=>[g,Object.fromEntries(['dense','keyword','keyword_or','rrf','rrf_or'].map(m=>[m,calc(cs,m)]))])),
    per_case:Object.fromEntries(cases.map(c=>[c.id,{answerable:c.answerable,split:split(c),gold_chunk_ids:c.gold_chunk_ids,
      dense_candidate_ids:sim.rankings[c.id].dense.map(x=>x.id),keyword_candidate_ids:sim.rankings[c.id].keyword.map(x=>x.id),
      dense_top12:sim.rankings[c.id].dense.slice(0,12),keyword_top12:sim.rankings[c.id].keyword.slice(0,12),keyword_or_top12:sim.rankings[c.id].keyword_or.slice(0,12),
      rrf_candidate_ids:sim.rankings[c.id].rrf.map(x=>x.id),rrf_top12:sim.rankings[c.id].rrf.slice(0,12),rrf_or_top12:sim.rankings[c.id].rrf_or.slice(0,12)}]))};
  const out=path.join(RESULTS, `hybrid_${OUTPUT_NAME}.json`);
  fs.writeFileSync(out,JSON.stringify(output,null,2)+'\n');
  console.log(JSON.stringify({out,metrics:output.metrics},null,2));
  await client.end();
}
main().catch(async e=>{console.error(e.stack||e);try{await client.end()}catch{};process.exit(1)});
