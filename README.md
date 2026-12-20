# Curio

**Curio — learn by asking better questions.**

Curio is an English-first AI academic learning platform: Socratic tutoring grounded in uploaded course materials, retrieval with cited passages, asynchronous document ingestion with OCR, practice quizzes, teacher-assigned assessments, spaced-repetition flashcards, and role-scoped analytics for institutions.

This README is the project's only documentation file (`AGENTS.md` is a short note that the Next.js dev server writes for coding tools). Every command, setting, route and limit below is taken from the source tree.

## Contents

- [1. What Curio does](#1-what-curio-does)
- [2. Architecture](#2-architecture)
- [3. Tech stack](#3-tech-stack)
- [4. Repository layout](#4-repository-layout)
- [5. Getting started](#5-getting-started)
- [6. Configuration](#6-configuration)
- [7. Database](#7-database)
- [8. API reference](#8-api-reference)
- [9. Checks](#9-checks)
- [10. Deployment](#10-deployment)
- [11. Limits and behaviour](#11-limits-and-behaviour)
- [12. Retained legacy paths](#12-retained-legacy-paths)
- [13. Design decisions and evidence](#13-design-decisions-and-evidence)
- [14. Benchmark archive](#14-benchmark-archive)
- [15. Licence and attribution](#15-licence-and-attribution)
- [16. Notes for contributors and coding agents](#16-notes-for-contributors-and-coding-agents)

## 1. What Curio does

### Student portal

- **Socratic chat**: streamed answers from DeepSeek (via Sarvam), grounded in the student's own course material. The model cites passages as `[[#n]]`; the UI turns each citation into a chip that opens the cited passage in a built-in PDF reader and jumps to its page.
- **Scoped material**: a student only ever sees and retrieves chunks matching their stream, semester and section. Each dimension also matches material tagged `General` or left unscoped.
- **Hybrid retrieval**: pgvector cosine search fused with PostgreSQL full-text search using Reciprocal Rank Fusion.
- **Chapter-scoped study**: documents with a detected outline let a student start a chapter-scoped chat, quiz or flashcard set from the Resources page.
- **Practice quizzes**: private, on-demand multiple-choice quizzes (3 to 20 questions, default 5) filtered by subject, file, module or chapter, with saved progress, history and CSV export.
- **Assignments**: quizzes a teacher publishes to a class, with opening and due times, one server-graded attempt per student and teacher-controlled result release.
- **Flashcards**: generated from course material or from a passage selected in the reader; reviewed with the SuperMemo-2 schedule.
- **Highlights, mastery and notifications**: saved passages, a per-subject mastery estimate, and in-app alerts.
- **Closed enrolment**: there is no self-registration. An admin enrolls students by CSV, and Google Sign-In only works for emails that already exist.

### Faculty and admin dashboard

- **Upload and monitor material**: upload files up to 512 MiB or paste text, tag it with academic scope, and watch live progress through the queue (queued, extracting, OCR, chunking, concepts, embedding, persisting, indexed). Failed jobs can be retried; any document can be re-indexed or deleted.
- **Author assessments**: generate question candidates from class material, keep or reject them, and publish the result to a stream, semester and section.
- **Manage staff**: create and edit HOD and faculty accounts, assign streams and teaching assignments, reset passwords, and delete accounts (with guards against removing the last admin or your own account).
- **Analytics**: citation-based heatmaps per subject and per material, content-gap reports, query and subject analysis, faculty performance for HODs, and data exports.
- **Curriculum management, student enrolment and audit logging.**

### Roles

| Role | Access |
|---|---|
| `admin` | Everything: all streams, staff accounts, enrolment, curriculum, every document |
| `hod` | Their assigned streams: students, documents, analytics and faculty performance for those streams; all ingestion jobs |
| `faculty` | The streams, semesters, sections and subjects assigned to them; the documents they uploaded |
| `student` | Material matching their stream, semester and section |

Non-admin staff are limited to their own streams when uploading, and may only edit or re-index documents they uploaded or manage. Scope is enforced in the server code of both services, and a `document_id` filter is always intersected with the caller's scope.

## 2. Architecture

Curio is two application services plus PostgreSQL. The Python backend is one deployment that supervises an HTTP API process and a background ingestion consumer.

| Process | Technology | Port | Role |
|---|---|---|---|
| Web app | Next.js 16 (App Router) | `3000` | UI, authentication, ordinary CRUD and analytics; same-origin proxy for AI routes |
| Unified Python backend | FastAPI + E5 + PyMuPDF/Tesseract | `8100` | Chat, retrieval, embeddings, study-material generation, upload, OCR, chunking and indexing |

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

### How requests are routed

`CURIO_BACKEND_URL` turns on a `beforeFiles` rewrite list in `next.config.mjs` that forwards these routes to the Python backend, keeping them same-origin for the browser so the existing `httpOnly` cookies travel with the request:

- `/api/v1/query/stream`, `/api/v1/search`, `/api/v1/feedback`
- `/api/v1/sessions` and everything below it
- `/api/v1/ingest`
- `/api/v1/admin/jobs` and everything below it
- `/api/v1/documents/:documentId` and its `reindex`, `chapters`, `status`, `progress/stream`, `content`, `concepts` and `chunks` sub-routes
- `/api/v1/quiz/generate`, `/api/v1/assignments/generate`, `/api/v1/flashcards/generate`, `/api/v1/flashcards/from-selection`

When `CURIO_BACKEND_URL` is unset, Next.js serves most of these routes from its own handlers instead (the retained fallback, see [section 12](#12-retained-legacy-paths)). Only the session routes and `/api/v1/feedback` have no Next.js handler.

Rewrites are evaluated when the config loads and written into the build output, so set `CURIO_BACKEND_URL` **before** running `next build` and rebuild whenever it changes. In `next dev` it is enough to set it before starting the dev server.

Because `src/proxy.ts` exists, Next.js buffers request bodies for proxied requests. The buffer limit is raised to 716,876,460 bytes (the largest base64 upload plus framing; the default would be 10 MB) and the proxy timeout to 130 seconds (default 30 seconds) so long streamed answers are not cut off.

### Authentication

- Both services verify the same HS256 JWT signed with `JWT_SECRET`, so the two values must be identical.
- Next.js sets the `httpOnly` cookies `siksha_student_session` and `siksha_admin_session` (SameSite=Lax, 7 days, `Secure` in production). Python reads the same cookies and also accepts `Authorization: Bearer`.
- Every user row carries a `token_version`. A token whose version no longer matches is rejected by both services (logout and password changes bump it).
- `JWT_SECRET` has no default. Next.js modules throw when it is missing, and the Python backend cannot verify any session without it. The Python backend separately refuses to start without `CURIO_API_KEY`.
- `/embed` and `/embed/batch` on the Python API accept loopback clients only and additionally require the `X-Curio-API-Key` header to equal `CURIO_API_KEY`.

### Chat and retrieval

1. The browser posts to `/api/v1/query/stream`; Next.js proxies it to Python.
2. Python authenticates the user, loads their academic scope from the database, and takes conversation history from stored `chat_messages`, ignoring history supplied by the client.
3. The question is embedded in process and searched against `document_chunks.embedding_local` (cosine, top 25) and PostgreSQL full-text search (`simple` configuration, top 15). The two lists are fused with Reciprocal Rank Fusion (`k=60`), then the top 12 passages are used for chat by default (at most 20). `/api/v1/search` returns 10 by default (at most 50).
4. DeepSeek receives the stored history, the question and the retrieved excerpts. The excerpts are sent as data and the system prompt treats them as evidence, not instructions.
5. Python streams the answer, keeps only citations in valid `[[#n]]` form, stores both turns, and writes one `query_citations` row per cited chunk.

### Document ingestion

1. `POST /api/v1/ingest` checks the caller's role and scope, the file size, the extension and the file signature.
2. The source file is stored (R2 or local disk) and the `documents` row plus an `ingestion_jobs` row are created in one transaction. If that transaction fails, the stored file is removed.
3. The consumer claims the job by locking its parent document with `FOR UPDATE SKIP LOCKED`, then releases the lock while it extracts, runs OCR, chunks, optionally builds a glossary and embeds. A background heartbeat renews the claim every 30 seconds, and a job untouched for 15 minutes can be reclaimed.
4. Each checkpoint confirms the document still exists and the claim is still valid. Deleting a document cascades to its job, and a superseded attempt stops at its next checkpoint.
5. Chapters, chunks, vectors and any new glossary are replaced in a single transaction that also marks the document `ready` at 100%. Readers see the previous index until that commit.

Chapter outlines come from PDF bookmarks when they contain explicit chapter entries; otherwise explicit `Chapter N` and `N | Title` headings are detected in the page text. Documents without a detectable outline stay usable as whole-document material.

### Embedding backends

| Platform | Backend | API entry point | Requirements |
|---|---|---|---|
| Apple Silicon macOS | Native MLX | `worker.api.mac.main` | `optimized-worker/requirements-mac.txt` |
| Windows | PyTorch + SentenceTransformers | `worker.api.windows.main` | `optimized-worker/requirements-windows.txt` |
| Linux, Docker | PyTorch + SentenceTransformers | `worker.api.main` | `optimized-worker/requirements.txt` |

`python -m worker.api.supervisor` starts the API and the consumer together. It selects MLX on macOS and PyTorch elsewhere unless `EMBEDDING_BACKEND` overrides it. The API process owns the single model instance; the consumer sends batches of up to 32 texts to `/embed/batch` over loopback, so the model is never loaded twice.

## 3. Tech stack

| Area | Technology |
|---|---|
| Web | Next.js 16.3 (App Router, Turbopack by default), React 19.2, TypeScript 6.0, Tailwind CSS 4.3 |
| Auth | `jose` (HS256 JWT), `bcryptjs`, `google-auth-library` |
| Data access | Drizzle ORM 0.45 with drizzle-kit 0.31, `pg`, `@neondatabase/serverless` |
| Storage | `@aws-sdk/client-s3` for Cloudflare R2 (S3-compatible) |
| UI libraries | `pdfjs-dist` (PDF reader), `react-markdown`, `framer-motion`, `lucide-react` |
| Backend | Python 3.11 (also verified on 3.14), FastAPI, Uvicorn, Pydantic Settings, `psycopg` 3, `httpx`, `boto3` |
| Extraction | PyMuPDF (PDF), `mammoth` (DOCX), `python-pptx` (PPTX), Pillow and `pytesseract` driving Tesseract OCR |
| Model runtime | `tokenizers` for chunking; `sentence-transformers` + PyTorch, or `mlx` on Apple Silicon |
| Database | PostgreSQL 16 with pgvector |
| LLM | DeepSeek V4.1 Flash 1017 through the Sarvam Chat Completions API |
| Embeddings | `intfloat/e5-small-v2`, 384 dimensions |

## 4. Repository layout

```
curio/
├── src/                            # Next.js application
│   ├── proxy.ts                    # Route protection (page redirects by session cookie)
│   ├── app/
│   │   ├── (auth)/login            # Student login
│   │   ├── (student)/              # /chat, /resources, /exam, /exam/quiz, /flashcards
│   │   ├── admin/(dashboard)/      # 15 admin pages (see section 1)
│   │   ├── admin/login
│   │   └── api/v1/                 # 68 route handlers (see section 8)
│   ├── components/                 # Student UI (chat, PDF reader, resources) and admin shell
│   ├── context/                    # StudentAuth, AdminAuth, Chat, Toast contexts
│   ├── db/schema.ts                # Drizzle schema (23 tables)
│   ├── lib/server/                 # Server modules (see below)
│   ├── lib/client/                 # Browser API client and utilities
│   └── lib/uploadLimits.mjs        # Upload size constants shared by config, browser and routes
├── optimized-worker/               # Unified Python backend
│   ├── Dockerfile                  # Linux image (python:3.11-slim, PyTorch CPU)
│   ├── requirements*.txt           # One file per platform
│   ├── tests/                      # Unit tests (66)
│   └── worker/
│       ├── api/                    # FastAPI app: main, chat, generation, ingestion, embeddings, auth, scope
│       ├── api/mac/, api/windows/  # Platform entry points
│       ├── api/supervisor.py       # Starts the API process and the consumer
│       ├── main.py                 # Ingestion consumer loop
│       ├── jobs.py                 # Job claim, heartbeat, checkpoint, failure handling
│       ├── pipeline.py, ocr.py     # Document extraction and OCR
│       ├── chunking.py, chapters.py, concepts.py
│       ├── embeddings.py           # Loopback embedding client for the consumer
│       ├── quiz_context.py, sarvam.py, db.py, storage.py
│       └── config.py               # Consumer settings
├── benchmark/                      # Research artifacts (section 14)
├── db-scripts/                     # Seed, validate, clear, reset, backup, concept backfill
├── drizzle/                        # Migrations 0000-0009 and Drizzle snapshots
├── scripts/                        # local-demo.sh, run-integration.sh
├── tests/                          # Node unit tests and integration checks
├── test-material/                  # Sample PDFs used by benchmark scripts
├── docker-compose.yml              # Local stack: postgres, db-init, ai-backend, web
├── Dockerfile                      # Web image for Compose (runs next dev)
├── render.yaml, heroku.yml         # Backend deployment manifests
├── drizzle.config.ts
├── next.config.mjs                 # Rewrites and proxy limits
├── .github/workflows/ci.yml
├── .env.example                    # Full-stack template (copy to .env.local)
└── AGENTS.md                       # Instructions for coding agents (generated by next dev)
```

`src/lib/server/` contains: `auth.ts`, `db.ts`, `storage.ts`, `audit.ts`, `analyticsScope.ts`, `assignmentSchedule.ts`, `csv.ts`, `defaultCurriculum.ts`, `fileValidation.ts`, `filterCache.ts`, `logger.ts`, `mastery.ts`, `quizContext.ts`, `rateLimit.ts`, and the fallback modules `hybridRetrieval.ts`, `embeddingRouter.ts`, `localEmbeddings.ts`, `rerankerClient.ts`, `llm.ts`.

## 5. Getting started

### Prerequisites

- **Docker Compose** for the containerised stack, or
- **Node.js 20 or newer** (the Compose web image uses Node 20; CI uses Node 22) and **Python 3.11 or newer** to run on the host.
- Running on the host also needs PostgreSQL 16 with pgvector and Tesseract OCR with the English and Hindi language data.

### Option A: Docker Compose

```bash
cp .env.example .env.local     # then set JWT_SECRET, CURIO_API_KEY and SARVAM_API_KEY
npm run docker:up              # = docker compose up -d
npm run docker:ps              # container status
npm run docker:logs            # follow logs
npm run docker:down            # stop (named volumes are kept)
```

Four services start:

| Service | What it does |
|---|---|
| `postgres` | `pgvector/pgvector:pg16`, database `siksha_saathi`, published on `127.0.0.1:5432` only |
| `db-init` | One-shot: creates extensions, syncs the schema from `src/db/schema.ts` with `drizzle-kit push --force`, seeds the admin and curriculum, validates |
| `ai-backend` | Builds `optimized-worker/Dockerfile`; PyTorch backend; published on `127.0.0.1:8100` only |
| `web` | Builds the root `Dockerfile` and runs `next dev`; published on port `3000` |

`db-init` runs every time the stack starts and reconciles the schema with the code, so point it only at a database you are willing to have changed. The first backend start downloads the E5 model; the model and storage volumes persist across `docker compose down`.

- Web UI: http://localhost:3000
- Backend health: http://localhost:8100/health (returns 503 until the model has loaded)

**Admin account.** The seed creates one `admin` account for `SEED_ADMIN_EMAIL` (default `admin@curio.test`). If `SEED_ADMIN_PASSWORD` is unset, a one-time random password is printed once in the container output; copy it from `docker compose logs db-init`. Re-seeding never overwrites an existing admin's password unless `SEED_ADMIN_PASSWORD` is set.

### Option B: natively on macOS (Apple Silicon)

```bash
npm install
cp .env.example .env.local                 # if you do not have one yet
docker compose up -d postgres              # local Postgres
docker compose run --rm db-init            # sync the schema and seed the admin
python3 -m venv optimized-worker/.venv
optimized-worker/.venv/bin/python -m pip install -r optimized-worker/requirements-mac.txt
```

Then start each process in its own terminal, from the repository root:

```bash
./scripts/local-demo.sh backend            # MLX backend on 127.0.0.1:8100
./scripts/local-demo.sh web                # Next.js dev server on 127.0.0.1:3000
```

`scripts/local-demo.sh` points both processes at the Compose database and a shared local `.storage/` folder, overriding whatever `DATABASE_URL` says in `.env.local`. It leaves model backend selection to the supervisor and defaults chunking to 320/48 tokens. The schema must be at `0009_ingestion_progress` or later.

### Option C: Windows

```powershell
npm install
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
Set-Location optimized-worker
py -3.11 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
& .\.venv\Scripts\python.exe -m worker.api.supervisor
```

In a second terminal, `npm run dev` from the repository root.

Both services read the repository-root `.env.local` (Next.js natively; the Python supervisor loads it at startup), and a variable set in the process environment wins over the file.

## 6. Configuration

Copy `.env.example` to `.env.local`. `optimized-worker/.env.example` is the backend-only template for running that service on its own. Neither file contains real credentials, and `.env.local` is git-ignored.

| Variable | Used by | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | Both | none (required) | PostgreSQL connection string; the database needs pgvector |
| `JWT_SECRET` | Both | none (required) | HS256 signing secret for session tokens; must be identical in both services |
| `CURIO_BACKEND_URL` | Next.js | unset | Python backend origin; enables the rewrites (section 2) |
| `CURIO_API_KEY` | Python; Next.js fallback | none (required by Python) | Key for the loopback-only embed routes, sent as `X-Curio-API-Key` |
| `STORAGE_PROVIDER` | Both | unset: Python assumes `r2`; Next.js uses R2 when credentials are present, otherwise local | `local` or `r2`. The templates set `local` |
| `LOCAL_STORAGE_PATH` | Both | `.storage` | Directory for locally stored source files |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Both | none | Cloudflare R2 credentials (S3-compatible API) |
| `R2_BUCKET_NAME` | Both | `siksha-saathi` | Bucket name; changing it orphans already-stored files |
| `R2_PUBLIC_DOMAIN` | Both | none | Public base URL used to build preview links for R2 objects |
| `SARVAM_API_KEY` | Both | none | Credential for all DeepSeek requests |
| `DEEPSEEK_MODEL` | Both | `deepseekv4.1-flash-1017` | Model for chat, study-material generation and concept extraction |
| `DEEPSEEK_REASONING_EFFORT` | Both | `low` | One of `none`, `low`, `high`, `max` |
| `AI_PROVIDER_EGRESS_ENABLED` | Both | `false` | Must be `true` (or `1`, `yes`, `on`) for any call to the LLM provider |
| `EMBEDDING_MODEL` | Python API | `intfloat/e5-small-v2` | Model loaded by the API process |
| `LOCAL_EMBEDDING_MODEL` | Python consumer | `intfloat/e5-small-v2` | Model name used by the consumer; keep equal to `EMBEDDING_MODEL` |
| `EMBEDDING_DIM` | Python API | `384` | Vector dimension written to the database |
| `LOCAL_EMBEDDING_DIM` | Python consumer | `384` | Keep equal to `EMBEDDING_DIM` |
| `EMBEDDING_BACKEND` | Python | auto | `mlx` or `pytorch`; otherwise MLX on macOS and PyTorch elsewhere |
| `EMBEDDING_BATCH_SIZE` | Python API | 1 on MLX, 4 on PyTorch | Inference batch size; unrelated to the 32-text HTTP batch |
| `EMBEDDING_CACHE_MAX_SIZE` | Python API | `64` | Query-vector LRU cache capacity |
| `HF_HUB_OFFLINE` | Python (MLX) | unset | Set to `1` to load the cached model without contacting Hugging Face |
| `CHUNK_SIZE` | Python consumer | `320` | Target chunk length in E5 tokens; capped at 508 for the stock model |
| `CHUNK_OVERLAP` | Python consumer | `48` | Token overlap between neighbouring chunks |
| `CHUNK_TOKENIZER` | Python consumer | `intfloat/e5-small-v2` | Tokenizer used for chunking |
| `TESSERACT_LANGS` | Python OCR | `eng+hin` | Tesseract language packs |
| `OCR_MIN_TEXT_CHARS` | Python consumer | `20` | Pages with fewer characters are sent to OCR |
| `OCR_MAX_PAGES` | Python consumer | `50` | More OCR pages than this fails the job |
| `POLL_INTERVAL_MS` | Python consumer | `5000` | Idle poll interval of the consumer |
| `MAX_ATTEMPTS` | none | `3` | Defined in `optimized-worker/worker/config.py` but not read; the retry budget is the job's `max_attempts` column (default 3) |
| `LOG_RETENTION_MONTHS` | Python consumer | `18` | Age at which `query_logs` are pruned; `audit_logs` are kept for at least 36 months |
| `BENCHMARK_MODE` | Python consumer | `false` | Append per-job timings to a log file under `benchmark/results/` |
| `PORT` | Python supervisor | host-provided | Listening port on hosted platforms |
| `EMBEDDING_PORT` | Python supervisor | `8100` | Port when `PORT` is not set |
| `CURIO_BIND_HOST` | Python supervisor | `0.0.0.0` | Bind address of the API process; `scripts/local-demo.sh` uses `127.0.0.1` |
| `BCRYPT_ROUNDS` | Next.js | `10` | Password hashing cost |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Next.js | unset | Google Sign-In OAuth client; Google login is refused while unset |
| `DEFAULT_STUDENT_PASSWORD` | Next.js | unset | Initial password for enrolment and resets when none is supplied |
| `TRUST_PROXY` | Next.js | `false` | Set to `true` only behind a trusted reverse proxy, to rate-limit by client IP |
| `LOCAL_EMBEDDING_URL` | Next.js fallback | `http://127.0.0.1:8100` | Embedding service used by the fallback handlers |
| `LOCAL_EMBEDDING_TIMEOUT_MS` | Next.js fallback | `120000` | Timeout for fallback embedding calls |
| `HYBRID_VECTOR_LIMIT`, `HYBRID_KEYWORD_LIMIT` | Next.js fallback | `25`, `15` | Candidate counts for fallback retrieval |
| `RRF_K`, `RETRIEVAL_TOP_K` | Next.js fallback | `60`, `12` | Fusion constant and result count for fallback retrieval |
| `RERANKER_ENABLED` | Next.js fallback | `false` | Enables the fallback's reranker client (section 12) |
| `RERANKER_TIMEOUT_MS` | Next.js fallback | `5000` | Timeout for that client |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_NAME`, `SEED_ORG_NAME` | Seed script | `admin@curio.test`, `Curio Administrator`, `Curio College` | Seed account and organisation |
| `SEED_ADMIN_PASSWORD` | Seed script | unset | Fixed admin password; unset means a one-time random password |
| `BACKUP_RETENTION_DAYS` | Backup script | `14` | Days of dump files to keep |
| `INTEGRATION_BASE` | Integration checks | `http://127.0.0.1:3007/api/v1` | Base URL the integration script tests |
| `CURIO_TEST_DATABASE_URL` | Python tests | unset | Local database for the row-lock tests; non-loopback hosts are refused |
| `NODE_ENV` | Next.js | `production` in builds | Makes session cookies `Secure` |

Notes:

- Changing the embedding model or dimension requires re-indexing every document; stored vectors are tied to the model that produced them.
- `CHUNK_SIZE` and `CHUNK_OVERLAP` are token counts. Older installations used 800 and 100, which were character counts.
- The Next.js fallback settings do not tune the Python retriever; its candidate counts are fixed in `optimized-worker/worker/api/chat.py`.

## 7. Database

### Tables

| Table | Purpose |
|---|---|
| `dashboard_users` | Admin, HOD and faculty accounts, with `token_version` and reset tokens |
| `hod_streams` | Streams an HOD is responsible for |
| `faculty_assignments` | Stream, semester, section and subject combinations a staff member teaches |
| `student_users` | Students and their academic profile (stream, semester, section, roll) |
| `documents` | Uploaded material, its scope, storage key and processing state |
| `document_chapters` | Detected chapter outline with one-based page ranges |
| `document_chunks` | Passages with the 384-dimension `embedding_local` vector and scope columns |
| `ingestion_jobs` | PostgreSQL-backed job queue |
| `document_concepts` | Glossary terms extracted during ingestion |
| `chat_sessions`, `chat_messages` | Chat history; messages carry the cited sources and optional feedback |
| `query_logs`, `query_citations` | Query telemetry and one row per chunk cited in a query |
| `quiz_results`, `quizzes` | Private practice quiz results and in-progress quizzes |
| `assignments`, `assignment_submissions` | Teacher-authored assessments and the single attempt per student |
| `flashcards` | SuperMemo-2 cards with easiness, interval, repetitions and due date |
| `highlights` | Passages saved by a student |
| `concept_mastery` | Per-student, per-subject mastery estimate |
| `notifications` | In-app alerts |
| `curriculum` | Subjects and sections per stream and semester |
| `audit_logs` | Audit trail |

`document_chunks` has an HNSW index on the vector column (cosine) and a GIN index on `to_tsvector('simple', raw_content)` for full-text search.

### Migrations

Schema changes are generated from `src/db/schema.ts` into `drizzle/` and applied with `npm run db:migrate` (`drizzle-kit migrate`). A database and the code talking to it must be at the same migration level; the current code needs `0009_ingestion_progress`.

| Migration | Change |
|---|---|
| `0000_yellow_dark_phoenix` | Initial tables |
| `0001_confused_bloodstrike` | Persistent quizzes, pinned chats; Dropbox columns removed |
| `0002_vector_column_fix` | Replaced the old vector column with `embedding_local vector(384)` and the HNSW index |
| `0003_warm_jack_power` | Flashcards |
| `0004_lowly_spirit` | Assignments, submissions, concept mastery, document concepts, highlights, message feedback, gap reason |
| `0005_flat_hitman` | Token version and reset tokens on both user tables |
| `0006_thick_moonstone` | Notifications |
| `0007_chapter_structure` | `document_chapters` and `document_chunks.chapter_id` |
| `0008_assignment_scheduling_results` | Assignment opening time, result-release policy and release timestamp |
| `0009_ingestion_progress` | `documents.processing_stage` and one active ingestion job per document |

Applying `0007_chapter_structure` does not populate existing documents; re-index them to get outlines.

### Database scripts

| Command | Effect |
|---|---|
| `npm run db:setup` | Ensure extensions, push the schema, seed, validate (run once on a fresh database) |
| `npm run db:push` or `npm run db:init` | `drizzle-kit push`: reconcile the database with the schema without migrations |
| `npm run db:generate` | Create a new migration from schema changes |
| `npm run db:migrate` | Apply the checked-in migrations |
| `npm run db:seed` | Seed the admin account and the curriculum from `departments_curriculum.json` |
| `npm run db:validate` | Check the connection, pgvector, the 21 application tables and indexes |
| `npm run db:backup` | `pg_dump` compressed into a `backups` folder; needs `pg_dump` on the PATH |
| `npm run db:backfill-concepts` | Extract glossary terms for documents that have none (calls the LLM) |
| `npm run db:clear` | **Destructive.** Truncates all application tables |
| `npm run db:reset` | **Destructive.** Drops all application tables, then pushes the schema again |

The scripts read `DATABASE_URL` from the environment or `.env.local`. To aim one at a different database, set the variable on the command line, for example `DATABASE_URL=postgresql://... npm run db:migrate`.

## 8. API reference

All routes under `/api/v1` are served from the Next.js origin. Except for the login routes, Google Sign-In, `/api/v1/health` and the public half of the reset-link route, they require a session.

### Served by Next.js only

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/student/login` | Student password login |
| `POST` | `/api/v1/admin/login` | Staff password login |
| `POST` | `/api/v1/auth/google` | Google Sign-In; fails for emails that are not enrolled |
| `POST` | `/api/v1/auth/logout` | Log out and invalidate the session token |
| `GET` | `/api/v1/auth/me` | Current user |
| `PUT` | `/api/v1/auth/profile` | Change own name, display name, department and password; scope fields are rejected |
| `POST` | `/api/v1/auth/reset-link` | Admin: create a one-hour password reset link. Public: consume the link |
| `GET` | `/api/v1/health` | Database connectivity plus document and chunk counts |
| `GET` | `/api/v1/filters` | Streams, semesters, sections, subjects and files visible to the caller |
| `GET` | `/api/v1/curriculum` | Curriculum per stream and semester |
| `POST`, `DELETE` | `/api/v1/admin/curriculum` | Set or remove the subjects and sections of one stream and semester (admin) |
| `GET` | `/api/v1/admin/dashboard` | Activity totals for the caller's scope |
| `GET`, `POST` | `/api/v1/admin/users` | List staff; create an admin, HOD or faculty account |
| `PATCH`, `DELETE` | `/api/v1/admin/users/:uid` | Update or delete a staff account |
| `POST` | `/api/v1/admin/users/:uid/password` | Reset a staff password |
| `POST` | `/api/v1/admin/enroll_students` | Enroll students from CSV or TSV (columns: email, name, roll, stream, sem, section) |
| `GET` | `/api/v1/admin/audit-logs` | Audit trail |
| `GET`, `POST` | `/api/v1/students` | List or add a student |
| `POST` | `/api/v1/students/:uid/password` | Reset a student password |
| `GET` | `/api/v1/students/export` | Download the student directory as CSV (admin and HOD) |
| `GET` | `/api/v1/documents` | List documents visible to the caller |
| `GET` | `/api/v1/documents/:documentId/file` | Stream the stored source file itself (used by the PDF reader) |
| `GET` | `/api/v1/documents/:documentId/preview` | Preview URL for a document |
| `GET` | `/api/v1/documents/:documentId/download` | Download the source file as an attachment |
| `GET`, `POST` | `/api/v1/assignments` | List assignments; publish a new one |
| `GET`, `PATCH`, `DELETE` | `/api/v1/assignments/:id` | Details; edit, schedule, close or release results; delete |
| `POST` | `/api/v1/assignments/:id/submit` | Submit one attempt; graded on the server |
| `GET` | `/api/v1/assignments/:id/stats` | Per-question results for the creator |
| `GET`, `PATCH`, `DELETE` | `/api/v1/quiz/:quizId` | Read, update or delete a saved quiz |
| `POST` | `/api/v1/quiz/submit` | Grade and record a practice quiz |
| `GET` | `/api/v1/quiz/history` | Past quiz results |
| `GET` | `/api/v1/quiz/export` | Download quiz history as CSV |
| `POST` | `/api/v1/flashcards/:id/review` | Record a review (quality 0 to 5) and reschedule the card |
| `GET` | `/api/v1/flashcards/due` | Cards due for review |
| `GET` | `/api/v1/flashcards/summary` | Total cards, due count and a per-subject breakdown |
| `GET`, `POST` | `/api/v1/highlights` | List or save highlights |
| `GET` | `/api/v1/mastery` | Per-subject mastery and weakest subjects |
| `GET`, `POST` | `/api/v1/notifications` | Latest notifications; mark as read |
| `GET` | `/api/v1/analytics/overview` | Role-scoped totals and weak areas |
| `GET` | `/api/v1/analytics/stream` | Heatmap per subject and per material |
| `GET` | `/api/v1/analytics/faculty` | Faculty performance |
| `GET` | `/api/v1/analytics/gaps` | Questions the tutor could not answer from the materials (content gaps) |
| `GET` | `/api/v1/analytics/heatmap` | Query counts per document and page |
| `GET` | `/api/v1/analytics/subject/:subject` | Analytics for one subject |
| `GET` | `/api/v1/analytics/student/:uid` | Analytics for one student |
| `GET` | `/api/v1/analytics/export/stream` | Download the subject engagement table as CSV |

### Served by the Python backend when `CURIO_BACKEND_URL` is set

Next.js keeps fallback handlers for all of these except the session and feedback routes.

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/v1/query/stream` | Socratic chat over scoped material, streamed as server-sent events |
| `POST` | `/api/v1/search` | Hybrid retrieval over scoped material |
| `GET`, `POST` | `/api/v1/sessions` | List or create chat sessions |
| `PATCH`, `DELETE` | `/api/v1/sessions/:sessionId` | Rename or pin a session; delete it |
| `GET` | `/api/v1/sessions/:sessionId/messages` | Stored messages |
| `POST` | `/api/v1/feedback` | Rate an assistant answer |
| `POST` | `/api/v1/ingest` | Upload a file or text; stores it, creates the document and queues a job (202) |
| `GET` | `/api/v1/admin/jobs` | Ingestion queue status |
| `POST` | `/api/v1/admin/jobs/retry-failed` | Requeue failed jobs (HOD or admin) |
| `PATCH`, `DELETE` | `/api/v1/documents/:documentId` | Edit metadata; delete the document, its job and stored file |
| `POST` | `/api/v1/documents/:documentId/reindex` | Queue a fresh index; 409 while one is already active |
| `GET` | `/api/v1/documents/:documentId/status` | Processing stage and progress |
| `GET` | `/api/v1/documents/:documentId/progress/stream` | Live progress as server-sent events |
| `GET` | `/api/v1/documents/:documentId/chapters` | Chapter outline |
| `GET` | `/api/v1/documents/:documentId/content` | Extracted page content |
| `GET` | `/api/v1/documents/:documentId/concepts` | Glossary |
| `GET` | `/api/v1/documents/:documentId/chunks/:chunkId` | One chunk |
| `GET` | `/api/v1/documents/:documentId/chunks/:chunkId/context` | A chunk with its neighbouring text |
| `POST` | `/api/v1/quiz/generate` | Generate a practice quiz (3 to 20 questions, default 5) |
| `POST` | `/api/v1/assignments/generate` | Question candidates for teacher review (at most 10) |
| `POST` | `/api/v1/flashcards/generate` | Generate flashcards (3 to 30, default 10) |
| `POST` | `/api/v1/flashcards/from-selection` | Flashcards from a selected passage (at least 10 characters) |

Uploads accept `pdf`, `docx`, `pptx`, `md`, `markdown`, `txt`, `png`, `jpg`, `jpeg`, `webp`, `gif`, `bmp` and `tiff`, and the file signature must match the extension. Only staff may upload. Text documents must be longer than 20 characters to produce a chunk.

### Python backend only

| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Readiness. `503` until the model has loaded; then the model name, dimension, backend, batch size, load time and uptime |
| `POST` | `/embed` | Embed one text (loopback only, API key required) |
| `POST` | `/embed/batch` | Embed up to 32 texts (loopback only, API key required); `503` when overloaded |

## 9. Checks

Run from the repository root unless noted:

```bash
npm run lint                      # TypeScript check (tsc --noEmit)
npm test                          # 23 Node unit tests (reads .env.local)
npm run build                     # Production build; add -- --webpack for the Webpack build
docker compose config --quiet     # Validate the Compose file

cd optimized-worker
./.venv/bin/python -m unittest discover -s tests -v      # 66 tests
```

Four Python tests exercise row locks and are skipped unless `CURIO_TEST_DATABASE_URL` points at a local database; they only create session-local temporary tables.

`./scripts/run-integration.sh` runs the end-to-end regression set: it starts a throwaway pgvector container on port 5432, pushes the schema, seeds an admin, starts `next dev` on port 3007 and checks authentication, scoping, the quiz lifecycle, content gaps, the assignment lifecycle, notifications, chat pagination and token revocation. It needs Docker, a `.env.local` file and port 5432 free, so stop the Compose stack first with `npm run docker:down`.

CI (`.github/workflows/ci.yml`) runs on every push to `main` and on pull requests: `npm ci`, the TypeScript check, the unit tests, `npx next build` and `docker compose config --quiet`.

## 10. Deployment

Two manifests build the Python backend from `optimized-worker/Dockerfile`:

- `render.yaml`: Render Blueprint, Docker runtime, `/health` check, automatic deploys from the connected repository, and a generated `CURIO_API_KEY`.
- `heroku.yml`: Heroku Container Stack.

Neither manifest deploys the Next.js app or applies migrations.

1. **Migrate the target database.** The current code requires `0009_ingestion_progress`.
2. **Deploy the backend** with `DATABASE_URL`, `JWT_SECRET`, `CURIO_API_KEY`, `SARVAM_API_KEY`, `AI_PROVIDER_EGRESS_ENABLED=true`, `STORAGE_PROVIDER=r2` and the R2 credentials. The host injects `PORT`.
3. **Build and deploy Next.js** with `CURIO_BACKEND_URL` set to the backend origin and the same `DATABASE_URL` and `JWT_SECRET`. The frontend does not need `CURIO_API_KEY` because the embed routes are loopback-only inside the backend.
4. **Check health.** The backend's `/health` returns `503` until the model has loaded; the first start can be slow while the model downloads.

Things that differ from local development:

- Hosted platforms may enforce request-body or stream limits well below the application's 512 MiB and 130-second allowances.
- The provider rate limit is enforced per process; replicas do not share it, so keep combined traffic under the Sarvam account limit.
- A 512 MiB memory cap was measured with only a few MiB of headroom; give the backend more memory in production.

## 11. Limits and behaviour

Rate limits below are those of the Python backend; the Next.js fallback handlers apply their own separate in-memory limits.

| Area | Rule |
|---|---|
| Upload size | 512 MiB per file (536,870,912 bytes). Multipart requests are bounded at 513 MiB; JSON requests with base64 data at 716,876,460 bytes |
| Upload roles | Faculty, HOD and admin; non-admin staff must upload into their own streams |
| OCR | Pages with fewer than 20 characters are rendered at up to 200 dpi and at most 16 megapixels; Tesseract gets 30 seconds per page; more than 50 OCR pages fails the job rather than publishing partial text |
| Job retry | A job is retried until `attempts` reaches its `max_attempts` (default 3). Invalid input fails without a retry |
| Job ownership | Heartbeat every 30 seconds; a running job untouched for 15 minutes may be claimed again; a document has at most one active job, older duplicates become `superseded` |
| Progress | `queued` 10, `downloading` 12, `extracting` 15 to 30 (reported as `ocr` on OCR pages), `chunking` 30, `concepts` 35, `embedding` 40 to 94, `persisting` 95, `indexed` 100 |
| Glossary | Up to 15 terms per document from one LLM call over the first 12,000 characters of extracted text; skipped entirely when `AI_PROVIDER_EGRESS_ENABLED` is false |
| Embedding requests | At most 32 texts and 10,000 characters per text |
| Provider calls | One LLM request every 1.25 seconds at most (48 per minute) |
| Quiz generation | 40 per user per day and 10 per 10 minutes |
| Assignment candidates | 15 requests per user per hour; 10 candidates per request |
| Flashcards | 10 generations per user per 10 minutes; 30 selections per hour |
| Retention | Once a day the consumer prunes `query_logs` older than 18 months and `audit_logs` older than 36 months |
| Session | 7 days |

## 12. Retained legacy paths

- **Next.js fallback handlers.** When `CURIO_BACKEND_URL` is unset, Next.js serves chat, search, generation and ingestion from its own modules: `hybridRetrieval.ts`, `embeddingRouter.ts`, `localEmbeddings.ts`, `rerankerClient.ts` and `llm.ts`. They implement the same retrieval shape (25 vector, 15 keyword, `k=60`, top 12) and still honour `AI_PROVIDER_EGRESS_ENABLED`, but call the embedding service over HTTP instead of in process. The production path is the Python backend.
- **The fallback reranker is inert.** `RERANKER_ENABLED=true` makes the fallback call a `/rerank` endpoint on the embedding service. The unified backend has no such endpoint, so the call fails and the result is used without reranking.
- **Dead setting.** `MAX_ATTEMPTS` is defined in `optimized-worker/worker/config.py` but nothing reads it; the retry budget is the `ingestion_jobs.max_attempts` column.
- **Names kept for existing data.** The database name `siksha_saathi`, the Compose volume `siksha_pgdata`, the default R2 bucket `siksha-saathi`, the session cookie names and the seed admin lookup all predate the Curio name. They are unchanged so stored files, volumes and sessions keep working; renaming them needs a separate data migration. The seed also reuses an existing `admin@sikshasaathi.in` account in place of creating a second admin.
- **Archived embedding service.** `benchmark/legacy_embedding_service/` is the retired standalone embedding service, kept only so historical benchmark runners can be reproduced. It is not a deployment target.

## 13. Design decisions and evidence

These summaries come from benchmark runs in December 2026. The full reports are in the repository history (section 14); treat the numbers as measurements from those runs, not guarantees.

- **Embedding model.** `intfloat/e5-small-v2` replaced `intfloat/multilingual-e5-small` and beat `all-MiniLM-L6-v2`. On an English synthetic corpus it matched the multilingual model's hit@5 (89.7%) with the then-current reranker at about half the sampled memory (605 MiB against 1,128 MiB), and without a reranker it was far ahead (hit@5 87.2% against 53.8%). On the OpenStax Physics benchmark it reached Hit@10 of 91.2% against MiniLM's 84.3%. Curio is English-first; revisit the model if other languages come into scope.
- **No reranker in the Python path.** On the textbook benchmark a cross-encoder raised E5's Hit@5 from 77.5% to 86.3%, at the cost of a second model. The unified backend ships without one, trading that ranking gain for memory and latency; the reranker remains only in the Next.js fallback.
- **Reasoning effort `low`.** In a blind streaming benchmark DeepSeek V4.1 Flash 1017 scored 97.9 at `low` against 96.4 at `none` and about the same as `high`, with a faster first token. A separate "teaching" prompt did not beat standard chat, so Curio has a single chat mode.
- **Token-based chunking at 320/48.** The earlier 800/100 settings were character counts that the token chunker had to truncate (2,517 of 5,457 passages in a four-book sweep). Stock E5 allows 512 positions, so the chunk size is capped at 508 tokens.
- **Known weakness: strict keyword search.** `plainto_tsquery` requires every query term, and on 102 textbook questions it placed no gold chunk in the keyword top 15, so hybrid retrieval mostly reproduces the dense ranking. A naive OR variant made things worse; improving it needs better term selection and fusion calibration.
- **Chapter scope helps.** Selecting a chapter raised exact Hit@5 from 77.5% to 82.4% on the textbook benchmark by removing out-of-chapter candidates.
- **Local ingestion speed.** On an Apple M5 with 16 GiB, four OpenStax textbooks (873 to 1,578 pages) were indexed from upload click to "Indexed" in 34 to 69 seconds each, 11,074 vectors and 91 chapters in total. In the MLX batch sweep batch 1 was fastest overall while larger batches used less peak memory; deployment defaults are unchanged.

## 14. Benchmark archive

`benchmark/` holds research artifacts only. It is excluded from both Docker build contexts, nothing in the application imports it, and it is not needed to build, test or run Curio. The only runtime touch is the optional `BENCHMARK_MODE` timing log.

| Directory | Contents |
|---|---|
| `benchmark/legacy_embedding_service/` | The retired standalone embedding service |
| `benchmark/rag_matrix/` | RAG configuration and PyTorch-versus-ONNX comparisons: runners, a Compose file, synthetic data, raw results |
| `benchmark/textbook_exact_v1/` | Exact-chunk retrieval benchmark on the OpenStax Physics corpus: corpus, labelled cases, stored vectors, chapter-structure study |
| `benchmark/llm_teaching_eval/`, `benchmark/llm_reasoning_streaming/` | LLM quality and latency evaluations: prompts, scenarios, transcripts, scores |
| `benchmark/multibook_chunking/`, `benchmark/mlx_batches/` | Chunking and MLX batch-size sweeps |
| `benchmark/datasets/`, `benchmark/results/` | Evaluation inputs and recorded outputs |

The narrative reports that accompanied these files were removed from the tree. To read one, use its last commit: `git show 49da014:architecture.md` for the former architecture, deployment and roadmap documents, and `git show 84ec1cb:benchmark/README.md` for the index of benchmark reports.

## 15. Licence and attribution

`benchmark/textbook_exact_v1/corpus_chunks.jsonl` contains extracted text from *University Physics, Volume 1* by Samuel J. Ling, Jeff Sanny and Bill Moebs, published by OpenStax, Rice University (2016), under the Creative Commons Attribution 4.0 International license.

- Source record: https://openlibrary-repo.ecampusontario.ca/jspui/handle/123456789/432?mode=full
- License: https://creativecommons.org/licenses/by/4.0/

Retain this attribution and the CC BY 4.0 license when copying or redistributing the corpus.

## 16. Notes for contributors and coding agents

- `AGENTS.md` is written by `next dev`. Commit it with your other changes so the tree stays clean.
- Next.js 16 differs from earlier versions (for example `proxy.ts` replaces `middleware.ts`). The documentation for the installed version is in `node_modules/next/dist/docs/`; consult it rather than relying on memory.
- Never commit `.env.local`, and never put a secret in a `NEXT_PUBLIC_` variable.
- Schema changes: edit `src/db/schema.ts`, run `npm run db:generate`, then `npm run db:migrate` against your database. The Compose `db-init` service uses `drizzle-kit push --force` instead of migrations.
- To prepare a fresh local database without starting the other services, run `docker compose up -d postgres` and then `docker compose run --rm db-init` (schema sync plus seed).
- Changing the embedding model or dimension means re-indexing every document.
- Commit subjects use `feat:`, `fix:`, `refactor:`, `test:`, `docs:` and `chore:` prefixes.
