#!/usr/bin/env python3
"""Evaluate the project's configured cross-encoder on fixed E5+RRF candidates."""
import argparse, json, os, statistics, time
from pathlib import Path
import numpy as np
from sentence_transformers import CrossEncoder

HERE=Path(__file__).resolve().parent
def read_jsonl(p): return [json.loads(x) for x in p.read_text(encoding='utf-8').splitlines() if x.strip()]
def split(c): return 'holdout' if int(''.join(ch for ch in c['id'] if ch.isdigit()))%5==0 else 'development'
def metrics(entries, rankings):
    entries=[x for x in entries if x['answerable']]
    if not entries:return {'n':0}
    hits={k:0 for k in (1,5,10,12,25,50)}; recalls={k:[] for k in hits}; rr=[]
    for c in entries:
        ids=[x['id'] for x in rankings[c['id']]]; gold=set(map(str,c['gold_chunk_ids']))
        first=next((i for i,x in enumerate(ids,1) if x in gold),None);rr.append(1/first if first else 0)
        for k in hits:
            pred=ids[:k];hits[k]+=int(bool(set(pred)&gold));recalls[k].append(len(set(pred)&gold)/len(gold))
    return {'n':len(entries),'hit_at_k':{str(k):hits[k]/len(entries) for k in hits},'mrr_at_12':statistics.mean(rr),
            'qrel_recall_at_k':{str(k):statistics.mean(recalls[k]) for k in recalls}}

def main():
    ap=argparse.ArgumentParser();ap.add_argument('--hybrid',required=True);ap.add_argument('--model',default='cross-encoder/ms-marco-MiniLM-L-6-v2');ap.add_argument('--name',default=None);ap.add_argument('--batch-size',type=int,default=32);args=ap.parse_args()
    os.environ.setdefault('HF_HUB_OFFLINE','1');os.environ.setdefault('TRANSFORMERS_OFFLINE','1');os.environ.setdefault('TOKENIZERS_PARALLELISM','false')
    cases=read_jsonl(HERE/'cases.jsonl'); corpus=read_jsonl(HERE/'corpus_chunks.jsonl'); text={str(x['id']):x['text'] for x in corpus}
    hybrid=json.loads(Path(args.hybrid).read_text()); per=hybrid['per_case']
    model=CrossEncoder(args.model,local_files_only=True,model_kwargs={'torch_dtype':'float32'})
    pairs=[]; spans={};
    for c in cases:
        ids=per[c['id']]['rrf_candidate_ids'];start=len(pairs)
        pairs.extend((c['query'],text[str(cid)]) for cid in ids)
        spans[c['id']]=(start,len(pairs),ids)
    t=time.perf_counter(); scores=model.predict(pairs,batch_size=args.batch_size,show_progress_bar=True); elapsed=time.perf_counter()-t
    rankings={}; per_case={}
    for c in cases:
        a,b,ids=spans[c['id']]; local=np.asarray(scores[a:b]).reshape(-1)
        order=np.argsort(-local,kind='stable');rankings[c['id']]=[{'id':str(ids[i]),'score':float(local[i])} for i in order]
        per_case[c['id']]={'answerable':c['answerable'],'split':split(c),'gold_chunk_ids':c['gold_chunk_ids'],
                           'rrf_before':per[c['id']]['rrf_top12'],'reranked_top12':rankings[c['id']][:12],
                           'candidate_count':len(ids)}
    groups={'all':cases,'development':[c for c in cases if split(c)=='development'],'holdout':[c for c in cases if split(c)=='holdout']}
    output={'benchmark':'OpenStax University Physics Volume 1 exact-chunk retrieval v1','model':args.model,
            'candidate_source':hybrid['methods']['rrf']+'; candidate IDs deduplicated',
            'reranker_input_pairs':len(pairs),'scoring_seconds':elapsed,'mean_seconds_per_query':elapsed/max(1,len(cases)),
            'metrics':{g:metrics(cs,rankings) for g,cs in groups.items()},'per_case':per_case}
    name=args.name or Path(args.hybrid).stem.removeprefix('hybrid_')
    dest=HERE/'results'/f'rerank_{name}.json';dest.write_text(json.dumps(output,indent=2)+'\n');print(json.dumps({'out':str(dest),'metrics':output['metrics'],'seconds':elapsed},indent=2))
if __name__=='__main__':main()
