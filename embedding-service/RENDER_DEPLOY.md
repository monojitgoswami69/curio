# Deploy only Curio’s embedding service to Render

The repository includes a root-level `render.yaml` Blueprint that creates only the `curio-embedding` web service. It uses the Dockerfile in this directory, the Free plan (512 MB RAM), `intfloat/e5-small-v2`, a model batch size of 4, a 64-entry query cache, and no reranker. Each HTTP batch request accepts at most 32 texts; excess inference load receives a retryable `503` rather than blocking health checks.

## Deploy

1. Push the latest `main` branch to GitHub.
2. In the [Render Dashboard](https://dashboard.render.com/), choose **New → Blueprint** and connect `monojitgoswami69/curio`. Select `main`, then apply the repository’s `render.yaml`. It defines only the embedding service; it does not deploy the Next.js app, worker, or database.
3. Let Render build and deploy. The Blueprint generates `EMBEDDING_API_KEY` in Render; keep it private. Wait until the service is **Live** and its `/health` check passes.
4. Copy the service URL from Render (for example, `https://curio-embedding.onrender.com`). Do not add `/embed` or a trailing slash.
5. In the Curio Next.js app’s environment, set `LOCAL_EMBEDDING_URL` to that URL and set `EMBEDDING_API_KEY` to the same secret shown in the Render service’s environment settings. Do the same for the ingestion worker’s environment. Never put the key in browser/client-side variables or commit it.
6. Restart/redeploy the app and worker, then check `GET <service-url>/health`. It should report `status: ready`, `model: intfloat/e5-small-v2`, `dim: 384`, and `reranker_ready: false`. `GET /health` is public; `/embed` and `/embed/batch` require the `X-Embedding-API-Key` header.

The ingestion worker splits document embeddings into 32-text requests. Keep callers within this limit and retry `503` responses after the provided `Retry-After` interval.

## Existing data warning

`e5-small-v2` and `multilingual-e5-small` both produce 384-dimensional vectors, but their vector spaces are different. Re-embed all existing document chunks with the new service before using vector retrieval; do not mix old and new vectors. No SQL dimension migration is needed. For an empty/demo database, upload and ingest the study materials after the new service is ready.

## Free-instance behavior

Render Free services use 512 MB RAM, spin down after 15 minutes without inbound traffic, and can take about a minute to wake. Their filesystem is ephemeral, so the downloaded Hugging Face model cache is lost on spin-down/restart and may need to download again at startup. The first request after a cold start is therefore not representative of warm inference.
