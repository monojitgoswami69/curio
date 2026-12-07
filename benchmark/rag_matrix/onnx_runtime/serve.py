"""Minimal Sentence-Transformers-compatible E5 ONNX benchmark endpoint."""
import os, time
import numpy as np
import onnxruntime as ort
from fastapi import FastAPI
from pydantic import BaseModel, Field
from tokenizers import Tokenizer
import uvicorn

MODEL_DIR = os.environ.get("MODEL_DIR", "/models")
MODEL_FILE = os.environ.get("MODEL_FILE", "model_O4.onnx")
THREADS = int(os.environ.get("ORT_INTRA_OP_THREADS", "1"))
BATCH_SIZE = int(os.environ.get("EMBEDDING_BATCH_SIZE", "4"))
app = FastAPI()
tokenizer = Tokenizer.from_file(os.path.join(MODEL_DIR, "tokenizer.json"))
tokenizer.enable_truncation(max_length=512)
opts = ort.SessionOptions()
opts.intra_op_num_threads = THREADS
opts.inter_op_num_threads = 1
session = ort.InferenceSession(os.path.join(MODEL_DIR, "onnx", MODEL_FILE),
    providers=["CPUExecutionProvider"], sess_options=opts)
info = session.get_inputs()
input_names = {x.name for x in info}
started = time.time()

def encode(texts, is_query):
    texts = [("query: " if is_query else "passage: ") + t for t in texts]
    all_vecs = []
    for start in range(0, len(texts), BATCH_SIZE):
        rows = [tokenizer.encode(t) for t in texts[start:start + BATCH_SIZE]]
        width = max(len(r.ids) for r in rows)
        ids = np.zeros((len(rows), width), dtype=np.int64)
        mask = np.zeros_like(ids)
        type_ids = np.zeros_like(ids)
        for i, row in enumerate(rows):
            ids[i, :len(row.ids)] = row.ids
            mask[i, :len(row.ids)] = row.attention_mask
            type_ids[i, :len(row.ids)] = row.type_ids
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in input_names: feed["token_type_ids"] = type_ids
        out = session.run(None, feed)[0]
        # E5's Sentence-Transformers pooling is attention-mask mean pooling + L2 normalize.
        vec = (out * mask[..., None]).sum(axis=1) / np.maximum(mask.sum(axis=1, keepdims=True), 1)
        vec /= np.maximum(np.linalg.norm(vec, axis=1, keepdims=True), 1e-12)
        all_vecs.extend(vec.astype(np.float32))
    return np.asarray(all_vecs, dtype=np.float32)

class EmbedBody(BaseModel):
    text: str
    is_query: bool = True
class BatchBody(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=32)
    is_query: bool = False

@app.get("/health")
def health(): return {"status":"ready","model":"intfloat/e5-small-v2-onnx","dim":384,"uptime_s":time.time()-started}

@app.post("/embed")
def embed(body: EmbedBody):
    t=time.perf_counter(); v=encode([body.text],body.is_query)[0]
    return {"embedding":v.tolist(),"dim":384,"latency_ms":(time.perf_counter()-t)*1000}

@app.post("/embed/batch")
def batch(body: BatchBody):
    t=time.perf_counter(); v=encode(body.texts,body.is_query)
    return {"embeddings":v.tolist(),"dim":384,"count":len(body.texts),"latency_ms":(time.perf_counter()-t)*1000}

if __name__ == "__main__":
    uvicorn.run(app,host="0.0.0.0",port=int(os.getenv("PORT","8100")),access_log=False)
