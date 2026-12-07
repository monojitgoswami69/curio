#!/usr/bin/env python3
"""Measure wall and service times for a pre-chunked book sent through /embed/batch."""
import argparse
import hashlib
import json
import statistics
import time
from pathlib import Path

import httpx

def summary(vals):
    s=sorted(vals)
    return {'count':len(vals),'mean_ms':round(statistics.mean(vals),3),
            'median_ms':round(statistics.median(vals),3),
            'p95_ms':round(s[max(0,int(.95*len(s))-1)],3),
            'min_ms':round(min(vals),3),'max_ms':round(max(vals),3)}

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--input',type=Path,required=True)
    ap.add_argument('--api-url',default='http://127.0.0.1:8100')
    ap.add_argument('--request-batch-size',type=int,default=32)
    ap.add_argument('--content-tokens',type=int,default=320)
    ap.add_argument('--overlap-tokens',type=int,default=48)
    ap.add_argument('--output',type=Path,required=True)
    args=ap.parse_args()
    rows=[json.loads(line) for line in args.input.open()]
    texts=[r['text'] for r in rows]
    encoded=''.join(texts).encode()
    start=time.perf_counter(); wall=[]; model=[]; failures=[]; vectors=0
    with httpx.Client(timeout=httpx.Timeout(180.0,connect=10.0)) as client:
        health=client.get(args.api_url.rstrip('/')+'/health').json()
        if health.get('status')!='ready': raise RuntimeError(f'worker not ready: {health}')
        for offset in range(0,len(texts),args.request_batch_size):
            batch=texts[offset:offset+args.request_batch_size]
            t=time.perf_counter()
            response=client.post(args.api_url.rstrip('/')+'/embed/batch',
                                 json={'texts':batch,'is_query':False})
            elapsed=(time.perf_counter()-t)*1000
            if response.status_code!=200:
                failures.append({'offset':offset,'status':response.status_code,'body':response.text[:500]})
                raise RuntimeError(json.dumps(failures[-1]))
            body=response.json()
            if body.get('count')!=len(batch) or len(body.get('embeddings',[]))!=len(batch):
                raise RuntimeError(f'response count mismatch at {offset}: {body.get("count")}')
            if any(len(v)!=384 for v in body['embeddings']): raise RuntimeError('embedding dimension mismatch')
            vectors+=body['count']; wall.append(elapsed); model.append(float(body.get('latency_ms',0)))
            if (offset//args.request_batch_size+1)%50==0 or offset+len(batch)==len(texts):
                print(f'embedded {offset+len(batch)}/{len(texts)}',flush=True)
    total=time.perf_counter()-start
    result={'worker':health.get('model'),'worker_uptime_at_start_s':health.get('uptime_s'),
            'chunks':len(texts),'content_tokens_per_chunk':args.content_tokens,
            'overlap_tokens':args.overlap_tokens,
            'chars_per_chunk':{'min':min(map(len,texts)),'mean':round(statistics.mean(map(len,texts)),2),'max':max(map(len,texts))},
            'request_batch_size':args.request_batch_size,
            'sha256_texts':hashlib.sha256(encoded).hexdigest(),'vectors_returned':vectors,
            'total_wall_s':round(total,4),'chunks_per_s':round(len(texts)/total,3),
            'client_request_ms':summary(wall),'worker_reported_batch_ms':summary(model),
            'requests':len(wall),'failures':failures}
    args.output.parent.mkdir(parents=True,exist_ok=True)
    args.output.write_text(json.dumps(result,indent=2)+'\n')
    print(json.dumps(result,indent=2),flush=True)

if __name__=='__main__': main()
