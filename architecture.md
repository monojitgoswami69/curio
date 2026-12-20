# Curio Architecture

## Runtime boundary

Curio has two application services and PostgreSQL. The Python backend is one deployment that supervises an HTTP API process and a background ingestion consumer. It is not a separate embedding deployment plus a separate ingestion deployment.

```mermaid
flowchart LR
  Browser -->|same-origin /api/v1 routes| Next[Next.js app]
  Next -->|external rewrites for AI routes| API[Unified Python FastAPI]
  API -->|query embedding in process| E5[E5-small-v2]
  API -->|scoped vector + text retrieval| DB[(PostgreSQL + pgvector)]
  API -->|approved chat, generation, concept requests| DeepSeek[DeepSeek via Sarvam]
  Next -->|auth, CRUD, analytics| DB
  API -->|create document + job| DB
  Consumer[Ingestion consumer in same deployment] -->|claim jobs| DB
  API -->|store source| R2[Local storage or Cloudflare R2]
  Consumer -->|read source| R2
  Consumer -->|local batch embedding HTTP| API
  Consumer -->|extract, OCR, chunk, persist vectors| DB
```

`CURIO_BACKEND_URL` enables a `beforeFiles` rewrite in `next.config.mjs`. Configure it when building Next.js and rebuild if it changes; Next.js writes the rewrites into the build output. Browser routes remain same-origin, so the existing `httpOnly` JWT cookies travel with the request. If the variable is unset, Next.js keeps serving its existing route handlers as a rollback path; those LLM handlers still honor `AI_PROVIDER_EGRESS_ENABLED`.

## Python backend responsibilities

The FastAPI app in `optimized-worker/worker/api/` owns the stateful AI path:

| Routes / work | Responsibility |
|---|---|
| `/api/v1/query/stream`, `/search` | Authenticate; load database-owned student history and academic scope; create query vectors; hybrid retrieval; DeepSeek streaming; persist turns, citations, and query telemetry |
| `/api/v1/sessions/*`, `/feedback` | Create, list, update, delete owned study sessions and rate assistant answers |
| `/api/v1/ingest`, `/documents/*`, `/admin/jobs/*` | Validate uploads and access; persist source; enqueue/retry jobs; expose processing status and chunk context |
| `/api/v1/quiz/generate`, `/assignments/generate`, `/flashcards/*/generate` | Retrieve scoped material and create AI study content |
| `/embed`, `/embed/batch` | Loopback-only E5 inference for the ingestion consumer and local internal callers; also requires `CURIO_API_KEY` |
| Background consumer | Poll ingestion jobs; extract PDF/DOCX/PPTX/text and images; OCR pages; chunk; embed; store chunks and concepts |

The unified backend uses the existing `documents`, `ingestion_jobs`, `document_chunks`, `document_chapters`, session, quiz, flashcard, and citation tables. Existing database, storage bucket, and auth-cookie identifiers stay unchanged.

The API process owns one model instance. Chat/query embeddings call it directly in process. The ingestion consumer runs as a supervised sibling process and sends bounded batches to the API over loopback, so the model is not loaded twice. Its queue remains durable in PostgreSQL; a process restart does not discard queued work.

## Next.js responsibilities

Next.js continues to serve the user interface and ordinary product operations: login/OAuth/profile, enrollment and user administration, curriculum and filters, document listing and file download/preview, assignment lifecycle and submissions, quiz attempts/results, flashcard review, analytics, and other non-generation CRUD. AI and document-processing routes are routed to the Python backend when `CURIO_BACKEND_URL` is configured.

## Request flows

### Chat and RAG

1. The browser posts to `/api/v1/query/stream`; Next.js proxies the request to Python.
2. Python verifies the shared HS256 JWT and current database `token_version`. Student scope comes from `student_users`; faculty/HOD scope comes from assignments and HOD streams. Client-supplied history is ignored.
3. Python embeds the question with `query:` and searches `document_chunks.embedding_local` plus PostgreSQL full-text search. The current policy is vector Top 25 + keyword Top 15, RRF with `k=60`, then Top 12 for chat by default (bounded to 20). Search remains bounded to Top 50.
4. Sarvam-hosted DeepSeek receives database-owned conversation history, the question, and retrieved excerpts. Excerpts are sent as JSON data in the user turn and system instructions treat them as untrusted evidence, not instructions. Only provider calls enabled by `AI_PROVIDER_EGRESS_ENABLED` send these materials externally.
5. Python streams answer deltas, retains only citations the model explicitly emitted in valid `[[#n]]` syntax, persists the assistant turn, and emits citation metadata. It does not invent a top-result citation when the model cites nothing.

### Document ingestion

1. Python validates user role, metadata scope, file size, extension, and file signature before enqueueing.
2. It stores the original file in the selected provider and creates the document row plus ingestion job in one database transaction. A failed transaction triggers best-effort source cleanup.
3. The consumer locks the parent document with `FOR UPDATE SKIP LOCKED`, claims its job, and releases the lock during extraction/OCR, chunking, optional glossary generation and embedding. The default chunk/overlap is 320/48 **tokens**. Requests to the sibling `/embed/batch` carry at most 32 texts; the independent inference batch size is reported by `/health`.
4. Each checkpoint verifies the document and the original claim timestamp. A heartbeat keeps long-running attempts live. Deleting the document cascades to the job; a deleted or reclaimed attempt stops at its next checkpoint. Reindex and bulk retry serialize on the same parent. Migration `0009_ingestion_progress` limits a document to one active job and preserves superseded jobs as history.
5. In a single transaction the owner replaces chapter ranges, chunks/vectors and any new glossary, sets the document to `ready`/100 and completes the job. Optional glossary writes use a savepoint. Readers see the previous index until commit. Stage and progress travel through Next's document list and Python's status/SSE routes to the admin table; polling reconciles visible pages after a disconnect. A terminal error includes the stage and reason.

### Chapter-scoped study

`document_chapters` stores the per-document outline, one-based page ranges, and detector source. `document_chunks.chapter_id` ties passages to those ranges. Chat/search and generated quizzes or flashcards can add a chapter ID to the existing document and academic-scope filters, so chapter selection narrows the retrieved/generation context without changing chunking or embeddings. The detector is structural and deterministic; it does not infer chapters from semantic similarity. Apply migration `0007_chapter_structure` and re-index existing documents to populate outlines and chunk links. Documents without explicit bookmarks/headings remain usable with whole-document retrieval.

The reproducible same-book evaluation is in `benchmark/textbook_exact_v1/chapter_structure/`. It reuses the stored 2,470-chunk OpenStax University Physics Volume 1 corpus and E5 similarity matrix; the original PDF was not available in the workspace. The measured results therefore validate this book's extracted heading format and the effect of an explicitly selected chapter scope, not OCR/bookmark ingestion latency or generalization to arbitrary textbook layouts.

For production, configure R2 storage. Local filesystem storage is for development and must be on a shared persistent volume if the API and consumer are separated at the process level.

## Embedding backends

The same API and ingestion code supports two inference adapters:

| Platform | Backend | Requirements |
|---|---|---|
| Apple Silicon macOS | Native MLX | `optimized-worker/requirements-mac.txt`; `worker.api.mac.main` |
| Windows | PyTorch + SentenceTransformers | `optimized-worker/requirements-windows.txt`; `worker.api.windows.main` |
| Linux / Docker / Heroku / Render | PyTorch + SentenceTransformers | `optimized-worker/requirements.txt`; standard API entry point |

`python -m worker.api.supervisor` selects MLX on macOS and PyTorch elsewhere. Set `EMBEDDING_BACKEND` only to override detection. The model remains `intfloat/e5-small-v2` at 384 dimensions. Changing the model requires re-embedding stored chunks.

## Environment and secrets

The Next.js and Python services must share `DATABASE_URL` and the same `JWT_SECRET`. Configure `CURIO_BACKEND_URL` on Next.js with the reachable Python service URL. The Python worker requires `CURIO_API_KEY` for its loopback-only `/embed` and `/embed/batch` inference endpoints; student and faculty APIs continue to use JWT authentication. The Python service also needs model settings and the storage credentials used by the source documents.

`AI_PROVIDER_EGRESS_ENABLED=true` enables DeepSeek via Sarvam for chat, generated study materials, and concept extraction. Keep it false to disable those provider calls. The API key and course content must remain server-side; never expose provider keys through `NEXT_PUBLIC_*` variables.

## Deployment

`docker-compose.yml` runs the unified backend as `ai-backend`. `render.yaml` and `heroku.yml` build from `optimized-worker/`. Configure the Next.js deployment separately and point its `CURIO_BACKEND_URL` at the Python service. Set health checks to `/health`; it returns `503` until the embedding model has loaded.

See [optimized-worker/DEPLOYMENT.md](optimized-worker/DEPLOYMENT.md) for launch commands and required service variables.
