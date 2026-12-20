# Unified Python Backend Deployment

This service replaces the separately deployed embedding service and ingestion worker. The container starts FastAPI plus a supervised PostgreSQL-backed ingestion consumer.

For a local full-stack run, copy the repository root `.env.example` to `.env.local`; the supervisor loads that shared configuration. Use this directory's `.env.example` only when running the Python backend separately from the repository root web configuration or when preparing its environment settings.

## Required environment

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Same PostgreSQL/Neon database used by Next.js; must include pgvector |
| `JWT_SECRET` | Must exactly match the Next.js app's signing secret |
| `CURIO_API_KEY` | Required at startup and checked on loopback-only `/embed` and `/embed/batch` calls |
| `EMBEDDING_MODEL`, `LOCAL_EMBEDDING_MODEL` | Keep both aliases set to `intfloat/e5-small-v2` unless deliberately changing the model |
| `EMBEDDING_DIM`, `LOCAL_EMBEDDING_DIM` | Keep both aliases at `384` for E5 small v2 |
| `EMBEDDING_BACKEND` | Optional; supervisor selects `pytorch` on Linux/Docker/Windows and `mlx` on Apple Silicon macOS |
| `EMBEDDING_BATCH_SIZE` | Optional override; MLX defaults to `1`, PyTorch to `4` |
| `EMBEDDING_CACHE_MAX_SIZE` | Optional query-vector cache capacity; default `64` |
| `STORAGE_PROVIDER` | Use `r2` for deployed environments; `local` is for development on a shared persistent path |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | Required source-file storage settings when using R2; keep existing bucket names if they contain uploaded files |
| `R2_PUBLIC_DOMAIN` | Optional public preview/download domain for R2-hosted files |
| `SARVAM_API_KEY` | Required server-side credential for all DeepSeek requests through Sarvam. |
| `DEEPSEEK_MODEL` | Model ID shared by chat, generation, and concept extraction; defaults to `deepseekv4.1-flash-1017`. |
| `DEEPSEEK_REASONING_EFFORT` | Shared reasoning effort; defaults to `low`. Supported values are `none`, `low`, `high`, and `max`. |
| `AI_PROVIDER_EGRESS_ENABLED` | Set `true` to allow DeepSeek chat, study-material generation, and concept-extraction requests. Chat sends questions, relevant history, and retrieved excerpts; generation and concept extraction send their source course text. |
| `CHUNK_SIZE`, `CHUNK_OVERLAP`, `CHUNK_TOKENIZER` | Current defaults: 320 tokens, 48-token overlap, E5 small v2 tokenizer |
| `TESSERACT_LANGS` | OCR language packs to use; default `eng+hin` |
| `POLL_INTERVAL_MS` | Queue polling interval (default `5000` ms). The retry budget is the job's `ingestion_jobs.max_attempts` column (database default `3`). |
| `LOCAL_STORAGE_PATH` | Optional local source-file directory; use only when the web app and backend share that persistent storage |
| `PORT` | Hosting-provided listening port; do not replace it with a fixed value in hosted deployments |

On the Next.js service, set `CURIO_BACKEND_URL` to the reachable backend origin at build time and use the same `DATABASE_URL` and `JWT_SECRET`. Next.js records rewrites in the build output, so rebuild after changing or removing this value. The rewrite keeps browser calls on the Next.js origin and forwards the existing `httpOnly` cookies. The configured proxy accepts request bodies up to the backend's upload limit and allows up to 130 seconds of upstream inactivity; the hosting platform may impose a shorter request or stream deadline.

Set `SARVAM_API_KEY`, `DEEPSEEK_MODEL=deepseekv4.1-flash-1017`, `DEEPSEEK_REASONING_EFFORT=low`, and `AI_PROVIDER_EGRESS_ENABLED=true` on the Python service. The same DeepSeek model handles streaming RAG chat, study-material generation, and concept extraction. The unified Python service has one Socratic chat mode, so low effort applies to every chat turn. Set the egress flag on Next.js as well if using its retained legacy rollback handlers. When unset or false, Python and Next.js block external provider calls.

Python spaces Sarvam request starts at 48 RPM across chat, generation, and concept extraction, below the provider key's 55 RPM limit. Next.js rollback routes use their own process-local limiter. These limits are not shared across replicas or between services; keep combined traffic below the key limit or add a shared limiter before scaling.

## Render

The repository's `render.yaml` defines the backend service from this directory, Docker runtime, and `/health` health check. Connect the repository and deploy that manifest. Render generates `CURIO_API_KEY`. The `/embed` and `/embed/batch` routes reject non-loopback clients and also require this key; the ingestion subprocess calls them through `127.0.0.1`. They are not part of the public browser API. Other user-facing routes use JWT authentication. Enter the database, JWT, Sarvam, and R2 values in the service environment. Do not publish API keys as `NEXT_PUBLIC_*` values.

The service reports unhealthy until E5 has loaded and warmed. Initial model download can extend the first start; subsequent starts use the container cache only if the platform preserves it, so the worker must tolerate a fresh download. Render's Blueprint generates `CURIO_API_KEY`; keep it server-side. Add `SARVAM_API_KEY` as a private service secret.

## Heroku

`heroku.yml` builds the Dockerfile in `optimized-worker/`. The app must use Heroku's Container Stack for this manifest. Configure the environment listed above, including private `SARVAM_API_KEY`, then deploy the repository branch. The process listens on Heroku's injected `PORT`; it should not be replaced with a fixed port. The web process supervisor terminates the API and ingestion child together when Heroku stops the dyno.

## Local native backend

For the verified Apple Silicon path using the existing local Compose database, see [book ingestion measurements and launch commands](../benchmark/local-ingestion.md). Update the local schema through `0009_ingestion_progress` before starting the new API/consumer. The root `.env.local` is loaded before the children are launched; explicit process environment overrides it.

The local browser, Next.js rollback route, Python upload endpoint and consumer accept up to 512 MiB per file. Multipart is preferred for PDFs: JSON/base64 adds a third to the wire size and needs additional memory to decode. The proxy buffer is 716,876,460 bytes (largest base64 body plus 1 MiB framing); Python bounds multipart at 513 MiB including framing and checks file size separately. Local disk must have room for the multipart spool and stored source. R2 uses a single PUT. A hosted router, storage quota, or container memory limit can impose a lower practical ceiling. Uploads enqueue asynchronous work, so the proxy's 130 s inactivity limit is not a book-processing deadline.

PDF pages with fewer than `OCR_MIN_TEXT_CHARS` (default 20) are rendered at up to 200 dpi, bounded to 16 megapixels. Tesseract has a 30 s timeout per invocation. If more than `OCR_MAX_PAGES` (default 50) pages need OCR, the job reports a failure instead of publishing a partially read book. Split larger scans or configure a deliberate page budget. Direct image uploads use the same pixel/time limits.

Run from the repository root after installing one platform requirements file:

```bash
cd optimized-worker
python -m worker.api.supervisor
```

The supervisor selects MLX on Apple Silicon macOS and PyTorch on Windows/Linux. To set an explicit choice, configure `EMBEDDING_BACKEND=mlx` or `EMBEDDING_BACKEND=pytorch`. `CURIO_API_KEY` must be set before startup. The API can be run alone with `python -m uvicorn worker.api.mac.main:app` on macOS or `python -m uvicorn worker.api.windows.main:app` on Windows, but the supervisor is required for ingestion processing.
