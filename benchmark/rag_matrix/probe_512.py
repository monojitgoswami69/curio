#!/usr/bin/env python3
"""Test e5-small-v2 service startup and inference under a 512 MiB cgroup cap."""
from __future__ import annotations
import argparse, json, statistics, time, urllib.error, urllib.request
from pathlib import Path

p = argparse.ArgumentParser()
p.add_argument('--url', required=True)
p.add_argument('--output', type=Path, default=Path(__file__).parent / 'results' / 'probe_512.json')
p.add_argument('--startup-timeout', type=int, default=300)
a = p.parse_args()
base = a.url.rstrip('/')
start = time.perf_counter()
health = None
while time.perf_counter() - start < a.startup_timeout:
    try:
        with urllib.request.urlopen(base + '/health', timeout=2) as r:
            health = json.load(r)
        if health.get('status') == 'ready': break
    except Exception:
        pass
    time.sleep(1)
if not health or health.get('status') != 'ready':
    raise SystemExit(json.dumps({'status':'startup_failed','elapsed_s':round(time.perf_counter()-start,2),'health':health}))
startup_s = time.perf_counter() - start

def post(path, payload):
    body = json.dumps(payload).encode()
    req = urllib.request.Request(base + path, data=body, headers={'Content-Type':'application/json'})
    with urllib.request.urlopen(req, timeout=180) as r: return json.load(r)

# Larger deterministic document payload to exercise model batching and allocation.
docs = [f'passage {i}: The synthetic operating systems lesson explains paging, virtual memory, page tables, and replacement policy. Fact token {i}.' for i in range(256)]
t0 = time.perf_counter(); batch = post('/embed/batch', {'texts':docs,'is_query':False}); batch_wall = (time.perf_counter()-t0)*1000
queries = [f'synthetic question {i}: explain virtual memory page replacement in operating systems, variant {i}?' for i in range(100)]
query_times=[]
for q in queries:
    t0=time.perf_counter(); item=post('/embed', {'text':q,'is_query':True}); query_times.append((time.perf_counter()-t0)*1000)
# Verify cache behavior on a query without exposing its content in the artifact.
cache_check=post('/embed', {'text':queries[0],'is_query':True})
result={'status':'passed','health':health,'startup_s':round(startup_s,3),'document_batch_count':batch.get('count'),'dimension':batch.get('dim'),'batch_model_ms':batch.get('latency_ms'),'batch_wall_ms':round(batch_wall,3),'query_count':len(queries),'query_http_ms':{'mean':round(statistics.mean(query_times),3),'median':round(statistics.median(query_times),3),'max':round(max(query_times),3)},'cache_recheck':cache_check.get('cached'),'service_metrics':json.load(urllib.request.urlopen(base+'/metrics',timeout=5))}
a.output.parent.mkdir(parents=True,exist_ok=True); a.output.write_text(json.dumps(result,indent=2)+'\n'); print(json.dumps(result,indent=2))
