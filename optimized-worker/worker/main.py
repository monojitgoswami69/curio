"""Curio ingestion queue consumer supervised by the unified Python API.

Polls ``ingestion_jobs`` with ``FOR UPDATE SKIP LOCKED``, downloads the source,
extracts and chunks content, requests batched embeddings from the sibling API
process over loopback, writes chunks, and updates job/document state.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import sys
import time
from pathlib import Path
from typing import Optional

# Load .env from worker folder or parent
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent.parent.parent / ".env.local")
load_dotenv(Path(__file__).parent.parent / ".env")

from .config import get_settings
from .db import query, execute, transaction, close_pool
from .storage import download_file
from .pipeline import extract_document
from .chunking import MIN_TEXT_CHUNK_CHARS, chunk_extracted_document
from .chapters import detect_chapters
from .embeddings import embed_texts_via_service, format_vector, get_model_dim, wait_for_service
from .concepts import extract_concepts

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-8s %(name)s — %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger("worker")

# Suppress noisy loggers
logging.getLogger("httpx").setLevel(logging.WARNING)


_last_cleanup_day: Optional[str] = None


async def cleanup_old_data() -> None:
    """Daily retention pass: prune raw telemetry past the configured windows.

    query_logs cascade to query_citations. Keeps the analytics tables from
    growing unbounded on always-on deployments.
    """
    global _last_cleanup_day
    today = time.strftime("%Y-%m-%d")
    if _last_cleanup_day == today:
        return
    _last_cleanup_day = today
    try:
        months = int(os.environ.get("LOG_RETENTION_MONTHS", "18"))
        res = await execute(
            "DELETE FROM query_logs WHERE created_at < NOW() - (%s || ' months')::interval;",
            (str(months),),
        )
        audits = await execute(
            "DELETE FROM audit_logs WHERE created_at < NOW() - (%s || ' months')::interval;",
            (str(max(months, 36)),),
        )
        logger.info("🧹 Retention pass: pruned %d query_logs, %d audit_logs", res, audits)
    except Exception as e:
        logger.warning("Retention pass failed (non-fatal): %s", e)


async def fail_stale_exhausted_jobs() -> None:
    """Mark stale running jobs that already exhausted their attempts as failed.

    Without this, a job that crashes the worker itself (e.g. OOM mid-OCR) is
    re-claimed every reclaim interval forever — attempts grow unbounded and
    the queue churns on a poison job.
    """
    stale = await query(
        """
        UPDATE ingestion_jobs
        SET status = 'failed', error = 'Job repeatedly crashed the worker and exhausted its attempts', updated_at = NOW()
        WHERE status = 'running'
          AND locked_at < NOW() - INTERVAL '15 minutes'
          AND attempts >= max_attempts
        RETURNING document_id;
        """
    )
    for row in stale:
        await execute(
            "UPDATE documents SET status = 'failed', error_message = 'Ingestion failed repeatedly and was abandoned', processing_progress = 0 WHERE id = %s;",
            (row["document_id"],),
        )


async def claim_next_job() -> Optional[dict]:
    """Claim the next pending ingestion job using FOR UPDATE SKIP LOCKED.

    Jobs stuck in 'running' (worker crashed mid-job) past the stale threshold
    are reclaimed so the queue can never wedge permanently.
    """
    rows = await query(
        """
        UPDATE ingestion_jobs
        SET status = 'running', attempts = attempts + 1, locked_at = NOW(), updated_at = NOW()
        WHERE id IN (
            SELECT id FROM ingestion_jobs
            WHERE status = 'pending'
               OR (status = 'running' AND locked_at < NOW() - INTERVAL '15 minutes')
            ORDER BY created_at
            LIMIT 1
            FOR UPDATE SKIP LOCKED
        )
        RETURNING id, document_id, attempts, max_attempts;
        """
    )
    return rows[0] if rows else None


async def set_doc_progress(doc_id: str, progress: int) -> None:
    await execute(
        "UPDATE documents SET processing_progress = %s WHERE id = %s;",
        (progress, doc_id),
    )


async def finish_job(job_id: str, status: str, error: str = "") -> None:
    await execute(
        "UPDATE ingestion_jobs SET status = %s, error = %s, updated_at = NOW() WHERE id = %s;",
        (status, error or None, job_id),
    )


async def requeue_or_fail(job_id: str, attempts: int, max_attempts: int, error: str) -> None:
    if attempts < max_attempts:
        await execute(
            "UPDATE ingestion_jobs SET status = 'pending', error = %s, locked_at = NULL, updated_at = NOW() WHERE id = %s;",
            (error, job_id),
        )
    else:
        await finish_job(job_id, "failed", error)


async def log_audit(**kwargs) -> None:
    try:
        await execute(
            """INSERT INTO audit_logs (user_id, user_email, role, action, target_type, details)
               VALUES (%s, %s, %s, %s, %s, %s);""",
            (
                kwargs.get("user_id"),
                kwargs.get("user_email"),
                kwargs.get("role"),
                kwargs["action"],
                kwargs.get("target_type"),
                json.dumps(kwargs.get("details", {})),
            ),
        )
    except Exception as e:
        logger.warning("Audit log error: %s", e)


async def process_job(job: dict) -> dict:
    """Process a single ingestion job. Returns timing metadata."""
    doc_id = str(job["document_id"])
    job_id = str(job["id"])
    attempts = job["attempts"]
    max_attempts = job["max_attempts"]
    timings = {"job_id": job_id, "document_id": doc_id}

    logger.info("🔄 [Job %s] Processing document %s (attempt %d/%d)",
                job_id[:8], doc_id[:8], attempts, max_attempts)

    try:
        t_start = time.perf_counter()

        # Fetch document metadata
        docs = await query(
            """SELECT title, file_name, mime_type, storage_provider, file_key,
                      stream, semester, section, subject, module,
                      uploaded_by, uploader_email
               FROM documents WHERE id = %s;""",
            (doc_id,),
        )
        if not docs:
            await finish_job(job_id, "failed", "Document not found")
            return timings

        doc = docs[0]
        await set_doc_progress(doc_id, 30)

        # 1. Download
        t_dl = time.perf_counter()
        buffer = await download_file(doc["file_key"], doc.get("storage_provider", "r2"))
        timings["download_s"] = round(time.perf_counter() - t_dl, 4)

        if not buffer:
            raise RuntimeError("Could not download source file from storage.")

        # 2. Extraction
        t_ext = time.perf_counter()
        extraction = await extract_document(doc["file_name"], buffer, doc.get("mime_type", ""))
        timings["extraction_s"] = round(time.perf_counter() - t_ext, 4)
        timings.update({f"ext_{k}": v for k, v in extraction.timings.items()})
        chapters = detect_chapters(
            extraction.pages,
            extraction.outline,
            page_count=max((page.page_number for page in extraction.pages), default=0),
        )
        timings["chapter_count"] = len(chapters)

        if not extraction.full_text.strip():
            raise RuntimeError("No readable text content extracted from document.")

        await set_doc_progress(doc_id, 60)

        # 3. Chunking
        settings = get_settings()
        t_chunk = time.perf_counter()
        chunks = chunk_extracted_document(
            extraction=extraction,
            file_name=doc["file_name"],
            title=doc["title"],
            stream=doc.get("stream", "General"),
            semester=doc.get("semester", "General"),
            section=doc.get("section", "General"),
            subject=doc.get("subject", "General"),
            module=doc.get("module", "General"),
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
            tokenizer_name=settings.chunk_tokenizer,
            chapters=chapters,
        )
        timings["chunking_s"] = round(time.perf_counter() - t_chunk, 4)
        timings["chunk_count"] = len(chunks)

        if not chunks:
            text_length = len(extraction.full_text.strip())
            if 0 < text_length < MIN_TEXT_CHUNK_CHARS:
                raise RuntimeError(
                    f"Text is too short to index. Add at least {MIN_TEXT_CHUNK_CHARS} characters of text and upload again."
                )
            raise RuntimeError("Failed to generate chunks.")

        # 3b. Key-concept glossary (best-effort enhancement — never blocks
        # ingestion; requires AI_PROVIDER_EGRESS_ENABLED and SARVAM_API_KEY)
        try:
            concepts = await extract_concepts(extraction.full_text, doc["file_name"])
            if concepts:
                await execute("DELETE FROM document_concepts WHERE document_id = %s;", (doc_id,))
                for c in concepts:
                    await execute(
                        "INSERT INTO document_concepts (document_id, term, definition, page) VALUES (%s, %s, %s, %s);",
                        (doc_id, c["term"], c.get("definition"), c.get("page")),
                    )
        except Exception as ce:
            logger.warning("Concept extraction skipped for %s: %s", doc_id[:8], ce)

        await set_doc_progress(doc_id, 80)

        # 4. Batch embeddings via the sibling unified API process (loopback HTTP)
        t_emb = time.perf_counter()
        texts = [c.raw_content for c in chunks]
        embeddings = await embed_texts_via_service(texts, is_query=False)
        if len(embeddings) != len(texts):
            raise RuntimeError(
                f"Embedding service returned {len(embeddings)} vectors for {len(texts)} chunks"
            )
        timings["embedding_s"] = round(time.perf_counter() - t_emb, 4)
        timings["embeddings_per_sec"] = round(len(texts) / timings["embedding_s"], 1) if timings["embedding_s"] > 0 else 0

        # 5. Replace chunks atomically: DELETE + all INSERTs + status flip in
        # one transaction, so a failed attempt can never leave partial chunks
        # searchable for a document that is (or becomes) 'failed'.
        t_db = time.perf_counter()
        dim = get_model_dim()
        batch_size = 100
        async with transaction() as cur:
            await cur.execute(
                "DELETE FROM document_chunks WHERE document_id = %s;", (doc_id,)
            )
            await cur.execute("DELETE FROM document_chapters WHERE document_id = %s;", (doc_id,))
            chapter_ids: dict[int, str] = {}
            for chapter in chapters:
                await cur.execute(
                    """INSERT INTO document_chapters
                       (document_id, chapter_index, title, start_page, end_page, detection_method)
                       VALUES (%s,%s,%s,%s,%s,%s) RETURNING id;""",
                    (doc_id, chapter.chapter_index, chapter.title, chapter.start_page,
                     chapter.end_page, chapter.detection_method),
                )
                inserted_chapter = await cur.fetchone()
                if inserted_chapter:
                    chapter_ids[chapter.chapter_index] = str(inserted_chapter["id"])
            for i in range(0, len(chunks), batch_size):
                batch_chunks = chunks[i : i + batch_size]
                batch_embs = embeddings[i : i + batch_size]

                for chunk, emb in zip(batch_chunks, batch_embs):
                    vec_str = format_vector(emb)
                    clean_text = (chunk.raw_content or "").replace("\x00", "")
                    await cur.execute(
                        """INSERT INTO document_chunks (
                            document_id, chapter_id, chunk_index, total_chunks, raw_content,
                            page_start, page_end, paragraph_id, chunk_type, char_start, char_end,
                            file_name, title, stream, semester, section, subject, module, embedding_local
                        ) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::vector(384));""",
                        (
                            doc_id, chapter_ids.get(chunk.chapter_index), chunk.chunk_index, chunk.total_chunks, clean_text,
                            chunk.page_start, chunk.page_end, chunk.paragraph_id,
                            chunk.chunk_type, chunk.char_start, chunk.char_end,
                            chunk.file_name, chunk.title, chunk.stream, chunk.semester,
                            chunk.section, chunk.subject, chunk.module, vec_str,
                        ),
                    )

            await cur.execute(
                "UPDATE documents SET status = 'ready', processing_progress = 100, total_chunks = %s, error_message = NULL WHERE id = %s;",
                (len(chunks), doc_id),
            )

        timings["db_write_s"] = round(time.perf_counter() - t_db, 4)

        # 6. Complete + notify scoped students
        try:
            await execute(
                """
                INSERT INTO notifications (user_id, type, title, body, link)
                SELECT id, 'document_ready', %s, %s, '/resources'
                FROM student_users
                WHERE (stream = %s OR stream = 'General' OR stream IS NULL)
                  AND (sem = %s OR sem = 'General' OR sem IS NULL)
                  AND (section = %s OR section = 'General' OR section IS NULL);
                """,
                (
                    f'New material: {doc["title"]}',
                    f'Indexed with {len(chunks)} searchable chunks',
                    doc.get("stream") or "General",
                    doc.get("semester") or "General",
                    doc.get("section") or "General",
                ),
            )
        except Exception as ne:
            logger.warning("Document notification failed (non-fatal): %s", ne)

        await finish_job(job_id, "done")

        await log_audit(
            user_id=doc.get("uploaded_by"),
            user_email=doc.get("uploader_email"),
            role="system",
            action="document.ingest.completed.optimized",
            target_type="document",
            details={"docId": doc_id, "title": doc["title"], "chunks": len(chunks), "timings": timings},
        )

        timings["total_s"] = round(time.perf_counter() - t_start, 4)
        logger.info(
            "✅ [Job %s] Document \"%s\" indexed with %d chunks in %.2fs",
            job_id[:8], doc["title"], len(chunks), timings["total_s"],
        )

    except Exception as e:
        logger.error("❌ [Job %s] Failed: %s", job_id[:8], e)
        try:
            await execute(
                "UPDATE documents SET status = 'failed', error_message = %s, processing_progress = 0 WHERE id = %s;",
                (str(e), doc_id),
            )
        except Exception:
            pass
        await log_audit(
            action="document.ingest.failed.optimized",
            target_type="document",
            details={"docId": doc_id, "jobId": job_id, "error": str(e)},
        )
        await requeue_or_fail(job_id, attempts, max_attempts, str(e))

    return timings


async def main_loop() -> None:
    """Main worker polling loop."""
    settings = get_settings()
    poll_ms = settings.poll_interval_ms

    # Wait for the sibling API process to finish loading the model
    logger.info("🚀 Optimized Python ingestion worker starting...")
    logger.info("⏳ Waiting for the unified API embedding endpoint...")
    ready = await wait_for_service()
    if not ready:
        logger.error("❌ Embedding service not available. Exiting.")
        return
    logger.info("✅ Embedding service is ready")

    logger.info("🔄 Polling for jobs every %dms...", poll_ms)

    while True:
        try:
            await cleanup_old_data()
            await fail_stale_exhausted_jobs()
            job = await claim_next_job()
            if job:
                timings = await process_job(job)
                if settings.benchmark_mode:
                    results_dir = Path(__file__).parent.parent.parent / "benchmark" / "results"
                    results_dir.mkdir(parents=True, exist_ok=True)
                    with open(results_dir / "latest-ingestion-timings.json", "a") as f:
                        f.write(json.dumps(timings) + "\n")
            else:
                await asyncio.sleep(poll_ms / 1000)
        except KeyboardInterrupt:
            break
        except Exception as e:
            logger.error("Loop error: %s", e)
            await asyncio.sleep(poll_ms / 1000)


async def shutdown() -> None:
    logger.info("Shutting down...")
    await close_pool()


def run() -> None:
    loop = asyncio.new_event_loop()

    def handle_signal(sig, frame):
        loop.create_task(shutdown())
        loop.stop()

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        loop.run_until_complete(main_loop())
    except KeyboardInterrupt:
        pass
    finally:
        loop.run_until_complete(shutdown())
        loop.close()


if __name__ == "__main__":
    run()
