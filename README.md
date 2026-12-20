# Curio

**Curio — Learn by asking better questions.**

An English-first AI academic learning platform for tutoring, study materials, quizzes, and institutional insight. It provides curriculum-aligned Socratic tutoring, hybrid vector and full-text retrieval, a unified Python AI backend, asynchronous document ingestion, academic scoping, and role-based analytics.

---

## Existing data compatibility

Curio is the product name. The local PostgreSQL database name (`siksha_saathi`), Docker data-volume names (`siksha_*`), default R2 bucket name (`siksha-saathi`), and authentication cookie names are retained as legacy resource identifiers so existing data, stored files, and sessions continue to work. Renaming these resources requires a separate data/storage migration.

## Core Features

### Student Portal
- **Socratic AI Tutor**: streaming Sarvam-hosted DeepSeek chat at low reasoning effort, grounded in the student's scoped course materials.
- **Hybrid RAG (Vector + Full-Text RRF)**: pgvector cosine + `tsvector` keyword search via Reciprocal Rank Fusion. Full-text uses PostgreSQL's `simple` configuration.
- **Chunk-level citations**: the LLM cites `[[#n]]` ordinals; the UI renders inline clickable chips that open a cited-passage highlight panel + deep-link the PDF page. Every cited chunk carries `paragraph_id`, `chunk_type`, `char_start/char_end`, `file_name`.
- **Scoped materials**: a student only ever sees/retrieves chunks matching their **stream + semester + section** (with per-dimension `General` wildcards). Subject/file filters available in-chat and in-exam.
- **Chapter-wise study**: PDF bookmarks and explicit chapter-opening headings create a page-range outline. Students can start chapter-scoped chat, quizzes, and flashcards from Resources. Documents must be re-indexed after applying migration `0007_chapter_structure`; files without a clear outline stay available as whole-document material.
- **Adaptive Quizzes**: private, on-demand MCQ practice scoped to the student's materials, with subject, file, and chapter filters.
- **Teacher-assigned assessments**: faculty generate small candidate batches from class materials, keep or reject individual questions, and request more without repeating the existing pool. Published quizzes target a stream/semester/section, support opening and closing times, server-side grading, and immediate, after-close, or manual result release.
- **Study cards**: course-grounded flashcard generation; assignment authoring and grading are described separately from private student practice.
- **No self-registration**: students are admin-enrolled (CSV) with all academic fields required; Google login only succeeds if the email is pre-enrolled. Students cannot self-edit stream/semester/section/roll.

### Faculty & Admin Dashboard
- **Unified AI backend** (`optimized-worker/`) — chat, RAG, query embedding, study-material generation, document ingestion, OCR, chunking, and indexing run in one Python deployment. The web app keeps the UI and ordinary account/institution CRUD routes.
- **Roles**: `admin` (full access), `hod` (their stream, incl. faculty performance), `faculty` (what they teach), `student`.
- **Manage Faculty** page: create/update HODs/faculty, assign stream+department+role, reset passwords, delete (guards against last-admin removal / self-delete).
- **Faculty Performance**: HOD sees faculty in their stream — subjects/semesters/sections each teaches + per-subject query heatmaps.
- **Analytics**: per-subject/per-material heatmaps built from `query_citations` (every cited material increments, not just the top chunk). Role-scoped — no cross-stream leakage.
- **Curriculum management**, **student enrollment**, **audit logging**.

---

## Architecture & Tech Stack

Curio runs as two application services plus PostgreSQL. The Python service supervises an API process and an ingestion queue consumer in the same deployment:

| Process | Technology | Port | Role |
|---|---|---|---|
| **Web app** | Next.js 16 (App Router) | `:3000` | UI, authentication, ordinary CRUD and analytics; same-origin rewrites proxy AI endpoints |
| **Unified AI backend** | FastAPI + E5 + PyMuPDF/Tesseract | `:8100` + supervised consumer | Chat/RAG, hybrid retrieval, embeddings, generation, upload and document processing |

| Layer | Technology |
|---|---|
| **Database** | PostgreSQL (NeonDB) + `pgvector` (HNSW) + Drizzle ORM |
| **Search** | Hybrid: pgvector cosine + `tsvector` (`simple`) via RRF |
| **LLM** | Sarvam-hosted DeepSeek V4.1 Flash 1017 (streaming chat, study-material generation, and concept extraction) |
| **Embeddings** | `intfloat/e5-small-v2` (English, 384-dim; vectors must be regenerated when changing embedding models) |
| **Document extraction** | PyMuPDF, python-pptx, mammoth, text decoders, Pillow and Tesseract OCR (`eng+hin` by default) |
| **Storage** | Local `.storage/` for development; Cloudflare R2 for deployed source files |
| **Auth** | `httpOnly` cookies, JWT (`jose`), `bcryptjs`, Google OAuth 2.0 |

See [`architecture.md`](architecture.md) for detailed data flow diagrams and module breakdown.

---

## Roles & Scoping

| Role | Sees |
|---|---|
| `admin` | Everything (all streams, all faculty, all students, curriculum, enrollment) |
| `hod` | Their **stream** only — students, documents, analytics, and faculty performance for that stream |
| `faculty` | Documents **they uploaded** (what they teach) + analytics on those materials |
| `student` | Chunks matching their stream+semester+section (+ `General` per dimension) |

Scoping is enforced server-side in every retrieval, analytics, and listing route. `document_id` filters are AND-ed with scope (never bypass). HOD/faculty cannot self-reassign their stream.

---

## Project Structure

```
curio/
├── src/                          # Next.js application
│   ├── app/
│   │   ├── (auth)/login          # Student login (no registration)
│   │   ├── (student)/            # Chat, resources, exam (with subject/file filters)
│   │   ├── admin/(dashboard)/    # Knowledge-base, add-document, students, faculty,
│   │   │                         #   faculty-performance, analytics, manage-curriculum
│   │   └── api/v1/               # REST + SSE routes
│   ├── components/               # Student + admin UI components
│   ├── context/                  # StudentAuth, AdminAuth, Chat, Toast
│   ├── db/schema.ts              # Drizzle ORM schema
│   └── lib/server/               # Server modules:
│       ├── embeddingRouter.ts    #   → legacy Next.js fallback query embedding helper
│       ├── localEmbeddings.ts    #   → legacy Next.js fallback HTTP embedding helper
│       ├── llm.ts                #   → legacy Next.js provider helper during rollback
│       ├── analyticsScope.ts     #   → role-based scoping
│       ├── auth.ts               #   → JWT, OAuth, sessions
│       ├── db.ts                 #   → PostgreSQL pool
│       ├── storage.ts            #   → Cloudflare R2
│       └── audit.ts              #   → action logging
│
├── optimized-worker/             # Unified Python AI API + ingestion consumer
│   ├── requirements-mac.txt      # Native Apple Silicon MLX runtime
│   ├── requirements-windows.txt  # Windows PyTorch runtime
│   └── worker/
│       ├── main.py               # Job polling loop
│       ├── pipeline.py           # PyMuPDF + OCR extraction
│       ├── chunking.py           # Paragraph-aware splitting
│       ├── api/main.py           # FastAPI app, health and E5 endpoints
│       ├── api/chat.py           # Chat, retrieval, sessions and citations
│       ├── api/generation.py     # Quiz, assignment and flashcard generation
│       ├── api/ingestion.py      # Upload, job, document and chunk endpoints
│       ├── api/scope.py          # Shared academic-access checks
│       ├── api/supervisor.py     # API + ingestion consumer process supervisor
│       ├── api/backends/mlx.py   # Apple Silicon native inference
│       ├── api/mac/main.py       # Apple Silicon entry point
│       ├── api/windows/main.py   # Windows PyTorch entry point
│       ├── embeddings.py         # Loopback embedding client for ingestion batches
│       ├── db.py / storage.py    # PostgreSQL and source-file storage helpers
│       └── ocr.py                # Tesseract OCR integration
├── benchmark/                    # Benchmark index, reports, datasets, and archived benchmark code
├── db-scripts/                   # Database management scripts
├── drizzle/                      # Drizzle ORM migrations
├── docker-compose.yml            # Multi-container Docker Compose orchestration
└── architecture.md               # Detailed architecture documentation
```

---

## Database CLI

```bash
npm run db:setup      # init + seed + validate (run once)
npm run db:init       # apply schema (idempotent)
npm run db:seed       # seed admin + curriculum
npm run db:validate   # health check (tables, indexes, extensions)
npm run db:clear      # truncate all
npm run db:reset      # drop + recreate
npm run db:generate   # sync drizzle migrations from schema.ts
npm run db:migrate    # apply checked-in Drizzle migrations, including assignment scheduling/results
```

---

## Getting Started

### Local Docker Development Stack

Run the local development stack (PostgreSQL with pgvector, unified Python AI backend, and Next.js web) in containers:

```bash
# 1. Copy environment variables
cp .env.example .env.local

# 2. Build & launch all services
npm run docker:up
# or: docker compose up -d

# 3. View live status & logs
npm run docker:ps
npm run docker:logs

# 4. Stop all services cleanly
npm run docker:down
# or: docker compose down
```

- **Next.js Web UI**: [http://localhost:3000](http://localhost:3000)
- **Unified Python API**: [http://localhost:8100/health](http://localhost:8100/health)
- **PostgreSQL Database**: `localhost:5432` (`siksha_saathi`, a legacy database identifier retained for existing data; bound to localhost only)

**Admin account:** the `db-init` container synchronizes the schema with Drizzle and seeds the database on startup. Run it only against the intended local database; schema sync can change the database structure. Set `SEED_ADMIN_EMAIL` /
`SEED_ADMIN_PASSWORD` in `.env.local` to control the credentials. On a fresh
database without it, a **one-time random password is printed** in
`docker compose logs db-init` — copy it from there. It is not stored in plaintext,
and an existing admin's password is not reset by re-seeding.

---

### Running Services Individually (Manual Development)

If running directly on the host machine without Docker containers:

#### Prerequisites
- Node.js 20+
- Python 3.11 with pip (use the platform-specific unified-backend requirements below)
- PostgreSQL 16 with pgvector extension
- Tesseract OCR installed on the host and available on `PATH`; install the English language data and Hindi data if using the default `eng+hin` setting

#### 1. Configure environment and install dependencies

```bash
npm install
test -e .env.local || cp .env.example .env.local

# macOS Apple Silicon: MLX runtime, no PyTorch/SentenceTransformers
cd optimized-worker
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-mac.txt
cd ..
```

On Windows, create the worker environment in PowerShell instead:

```powershell
npm install
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
Set-Location optimized-worker
py -3.11 -m venv .venv
& .\.venv\Scripts\python.exe -m pip install -r requirements-windows.txt
Set-Location ..
```

#### 2. Start the unified backend and web app

For the native Mac demo against the existing **local Compose PostgreSQL** service, use the commands in [the local ingestion verification](benchmark/local-ingestion.md). `scripts/local-demo.sh` points both processes at that database and the same local storage directory, including when `.env.local` normally points elsewhere. The database needs the application schema through `0009_ingestion_progress`.

Check that `.env.local` has `DATABASE_URL`, a non-placeholder `JWT_SECRET`, and `CURIO_API_KEY`. Use the same `JWT_SECRET` in the web and Python worker environments. `CURIO_API_KEY` is required by the Python worker and local embedding fallback; `/embed` and `/embed/batch` accept loopback requests only and also validate this key. Student and faculty API requests use JWT authentication. Set `SARVAM_API_KEY`, `DEEPSEEK_MODEL=deepseekv4.1-flash-1017`, `DEEPSEEK_REASONING_EFFORT=low`, and `AI_PROVIDER_EGRESS_ENABLED=true`. RAG chat, study-material generation, and concept extraction all use this DeepSeek model through Sarvam. Chat questions, relevant history, retrieved course excerpts, and material selected for generation or concept extraction are sent to Sarvam when egress is enabled. Set `CURIO_BACKEND_URL=http://127.0.0.1:8100` for the Next.js development server. The supervisor starts the API and ingestion consumer together; it selects MLX on Apple Silicon and PyTorch on Windows/Linux unless `EMBEDDING_BACKEND` overrides that choice.

```bash
cd optimized-worker
./.venv/bin/python -m worker.api.supervisor
```

In another terminal:

```bash
npm run dev
```

On Windows, use PowerShell:

```powershell
Set-Location optimized-worker
& .\.venv\Scripts\python.exe -m worker.api.supervisor
```

Docker Compose starts PostgreSQL, the unified Python backend, and Next.js with the same routing. Uploaded documents remain in `processing` until the supervised ingestion consumer completes them. This Compose configuration is for local development; the root web Dockerfile runs `next dev`.

---

## Environment

Use the root [`.env.example`](.env.example) as the local full-stack template. It is loaded by Next.js and, through the Python supervisor, by the unified backend. `optimized-worker/.env.example` is the backend-only template for running or deploying that service separately. Neither file contains production credentials.

| Variable | Used by | Purpose |
|---|---|---|
| `DATABASE_URL` | Next.js and Python | Same PostgreSQL database with `pgvector`; Python uses it for auth scope, retrieval, ingestion jobs and persistence. |
| `JWT_SECRET` | Next.js and Python | Must be identical on both services so Python can verify the web app's HS256 cookies/tokens. |
| `CURIO_BACKEND_URL` | Next.js | Python backend origin. Set it before a production `next build`; rewrites are included in the build output. In `next dev`, set it before starting the dev server. |
| `CURIO_API_KEY` | Python worker and local embedding fallback | 32-character alphanumeric secret checked on loopback-only `/embed` and `/embed/batch`; it does not authenticate student/faculty routes. |
| `DEEPSEEK_MODEL`, `DEEPSEEK_REASONING_EFFORT` | Python and Next.js rollback handlers | Shared model and reasoning level for chat, quiz/assignment generation, flashcards, and concept extraction. Defaults are `deepseekv4.1-flash-1017` and `low`. |
| `SARVAM_API_KEY` | Python and Next.js rollback handlers | Server-side credential for all DeepSeek requests through Sarvam. Never expose it in a `NEXT_PUBLIC_*` variable. |
| `AI_PROVIDER_EGRESS_ENABLED` | Python and Next.js rollback handlers | Must be `true` to allow provider requests. Chat sends the question, relevant conversation history, and retrieved course excerpts; generation and concept extraction send their source course text. |
| `EMBEDDING_MODEL`, `LOCAL_EMBEDDING_MODEL`, dimensions | Python | Keep both model names and both dimension values aligned; the API and ingestion consumer read different aliases. Defaults are E5 small v2 and 384 dimensions. |
| `EMBEDDING_BACKEND`, `EMBEDDING_BATCH_SIZE` | Python | Optional inference selection. The supervisor defaults to MLX on Apple Silicon and PyTorch elsewhere; MLX defaults to batch 1 and PyTorch to batch 4. |
| `STORAGE_PROVIDER`, `R2_*`, `LOCAL_STORAGE_PATH` | Python | Local filesystem storage for development or R2 for deployment. The web app and backend must share the same source-file storage. |
| `CHUNK_SIZE`, `CHUNK_OVERLAP`, `CHUNK_TOKENIZER` | Python ingestion | Current chunking defaults are 320 E5 tokens with 48-token overlap. |
| `SEED_ADMIN_*` | Database seed/init | Optional local organization/admin seed values. Leave `SEED_ADMIN_PASSWORD` unset to generate a one-time password during initialization. |
| `DEFAULT_STUDENT_PASSWORD` | Next.js student enrollment/reset | Initial password used only when an admin does not supply one; replace the example value before enrolling students. |
| `NEXT_PUBLIC_GOOGLE_CLIENT_ID` | Next.js browser sign-in | Optional Google OAuth client ID for the configured sign-in flow; it is public client configuration, not a secret. |

The unified Python retriever currently uses vector Top 25 + keyword Top 15, RRF with `k=60`, then Top 12 for chat (search defaults to Top 10). `HYBRID_VECTOR_LIMIT`, `HYBRID_KEYWORD_LIMIT`, `RRF_K`, `RETRIEVAL_TOP_K`, and `RERANKER_*` affect only the retained Next.js fallback implementation; they do not tune the Python retriever.

If you change `EMBEDDING_MODEL`, keep `LOCAL_EMBEDDING_MODEL`, both dimension settings, and `CHUNK_TOKENIZER` consistent. Changing the embedding model also requires re-embedding stored chunks.

---

## API Overview

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/v1/query/stream` | Socratic RAG SSE stream; scope + subject/file filters; chunk-level `[[#n]]` citations; writes `query_citations` |
| `POST` | `/api/v1/search` | Hybrid RRF search (scoped) |
| `POST` | `/api/v1/quiz/generate` | Scoped MCQ generation with subject/file/module filters |
| `POST` | `/api/v1/quiz/submit` | Evaluate + record telemetry |
| `GET/POST` | `/api/v1/assignments` | List class assignments or publish a teacher-reviewed question set |
| `POST` | `/api/v1/assignments/generate` | Generate up to 10 grounded question candidates per request for teacher review |
| `GET/PATCH/DELETE` | `/api/v1/assignments/:id` | Read, schedule/update, close, release results, or delete an assignment |
| `POST` | `/api/v1/assignments/:id/submit` | Submit one attempt; score visibility follows the assignment release policy |
| `GET` | `/api/v1/assignments/:id/stats` | Class submission and per-question results for the assignment creator/admin |
| `GET`  | `/api/v1/documents` | List materials (student/hod/faculty scoped) |
| `POST` | `/api/v1/ingest` | Enqueue ingestion job (202) — worker processes async |
| `GET`  | `/api/v1/documents/:id/chunks/:chunkId` | Single chunk + preview URL (for citation highlight, scope-checked) |
| `GET`  | `/api/v1/filters` | streams, semesters, sections, subjects, scoped files, curriculum |
| `GET`  | `/api/v1/analytics/overview` | Role-scoped totals, at-risk, weak domains, weekly |
| `GET`  | `/api/v1/analytics/stream` | Per-subject + per-material heatmap (scoped) |
| `GET`  | `/api/v1/analytics/faculty` | Faculty performance (HOD: their stream; admin: all; faculty: self) |
| `POST` | `/api/v1/admin/users` | Create faculty/HOD/admin (admin only) |
| `PATCH/DELETE` | `/api/v1/admin/users/:uid` | Update / delete faculty (guards: last admin, self-delete) |
| `POST` | `/api/v1/admin/users/:uid/password` | Reset password |

### Unified Backend API

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `localhost:8100/health` | Model readiness and selected backend |
| `POST` | `127.0.0.1:8100/embed` | Internal, loopback-only single-text E5 vector (query LRU cache; Curio API key required) |
| `POST` | `127.0.0.1:8100/embed/batch` | Internal, loopback-only; up to 32 texts → vectors (Curio API key required; overload returns retryable `503`) |
| `POST` | `/api/v1/query/stream` | Scoped RAG chat SSE, persisted turns and citation metadata |
| `POST` | `/api/v1/search` | Scoped hybrid vector + full-text retrieval |
| `GET/POST/PATCH/DELETE` | `/api/v1/sessions/*` | Owned chat-session operations and message history |
| `POST` | `/api/v1/quiz/generate`, `/assignments/generate`, `/flashcards/generate` | Scoped study-material generation; teacher assignment candidates are generated in batches of at most 10 |
| `POST` | `/api/v1/ingest` | Validates/stores source and atomically queues ingestion |
| `GET/PATCH/DELETE` | `/api/v1/documents/*` | Processing state, content, concepts, chunks and supported document operations |
| `GET/POST` | `/api/v1/admin/jobs/*` | Ingestion queue status and retry operations |

Browser calls continue to use the Next.js origin; the configured rewrite forwards the API request and existing `httpOnly` cookies to Python. `/embed` and `/embed/batch` are internal loopback routes and must not be published as public endpoints, even when the API key is configured.

## Checks

```bash
npm run lint
npm run build -- --webpack
cd optimized-worker
./.venv/bin/python -m unittest discover -s tests -v
```

The build command requires Node dependencies installed. The Python command assumes the worker's platform-specific virtual environment and requirements are installed.

On Windows, run the Python checks from `optimized-worker` with:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
```


## Deployment

`render.yaml` and `heroku.yml` build the unified Python backend from `optimized-worker/`; they do not deploy the Next.js web app. Configure the frontend as a separate service. Set `CURIO_BACKEND_URL` to the reachable Python service origin **before building Next.js**, then rebuild and deploy whenever it changes. Give both services the same `DATABASE_URL` and `JWT_SECRET`. Render generates `CURIO_API_KEY` for the Python worker; the frontend does not need it in production because the embedding HTTP endpoints are loopback-only. Add `SARVAM_API_KEY`, set `DEEPSEEK_MODEL=deepseekv4.1-flash-1017`, `DEEPSEEK_REASONING_EFFORT=low`, and `AI_PROVIDER_EGRESS_ENABLED=true`. Hosting platforms may enforce shorter request or stream timeouts than Next.js's configured 130-second proxy timeout.

See [architecture.md](architecture.md) for service boundaries and [optimized-worker/DEPLOYMENT.md](optimized-worker/DEPLOYMENT.md) for platform-specific environment and launch steps.
