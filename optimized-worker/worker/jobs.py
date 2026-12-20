"""Document-first lock order for queue transitions, including deletion by FK cascade."""
from __future__ import annotations

from contextlib import asynccontextmanager

from .db import transaction


class ClaimLost(Exception):
    """The document was deleted or a different attempt now owns its job."""


async def claim_next_job() -> dict | None:
    async with transaction() as cur:
        await cur.execute("""SELECT j.id, j.document_id, j.attempts, j.max_attempts
            FROM ingestion_jobs j JOIN documents d ON d.id = j.document_id
            WHERE j.status = 'pending' OR (j.status = 'running' AND
                COALESCE(j.updated_at, j.locked_at, j.created_at) < now() - interval '15 minutes')
            ORDER BY j.created_at, j.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED""")
        job = await cur.fetchone()
        if not job:
            return None
        # locked_at identifies this claim (unlike attempts, it is never reset
        # to the same value by manual retry). updated_at is its heartbeat.
        await cur.execute("""UPDATE ingestion_jobs SET status='running', attempts=attempts+1,
            locked_at=clock_timestamp(), updated_at=now() WHERE id=%s
            AND (status='pending' OR (status='running' AND
                COALESCE(updated_at,locked_at,created_at) < now() - interval '15 minutes'))
            AND attempts < max_attempts RETURNING id,document_id,attempts,max_attempts,locked_at""", (job['id'],))
        claimed = await cur.fetchone()
        if claimed:
            await cur.execute("""UPDATE documents SET status='processing', processing_stage='downloading',
                processing_progress=12 WHERE id=%s""", (job['document_id'],))
        elif job['attempts'] >= job['max_attempts']:
            reason = 'Ingestion worker stopped responding and exhausted its attempts'
            await cur.execute("""UPDATE ingestion_jobs SET status='failed', error=%s, locked_at=NULL,
                updated_at=now() WHERE id=%s AND attempts >= max_attempts AND (status='pending' OR
                  (status='running' AND COALESCE(updated_at,locked_at,created_at) < now() - interval '15 minutes'))""",
                              (reason, job['id']))
            if cur.rowcount:
                await cur.execute("UPDATE documents SET status='failed', error_message=%s WHERE id=%s",
                                  (reason, job['document_id']))
        return claimed


@asynccontextmanager
async def owned_transaction(job: dict):
    """Validate ownership *under lock*, before modifying any derived rows."""
    async with transaction() as cur:
        await cur.execute('SELECT * FROM documents WHERE id=%s FOR UPDATE', (job['document_id'],))
        document = await cur.fetchone()
        if not document:
            raise ClaimLost('Document deleted')
        await cur.execute("""SELECT id FROM ingestion_jobs WHERE id=%s AND document_id=%s
            AND status='running' AND locked_at=%s FOR UPDATE""",
                          (job['id'], job['document_id'], job['locked_at']))
        if not await cur.fetchone():
            raise ClaimLost('Job no longer owned by this attempt')
        yield cur, document


async def checkpoint(job: dict, stage: str, progress: int) -> dict:
    async with owned_transaction(job) as (cur, doc):
        await cur.execute('UPDATE ingestion_jobs SET updated_at=now() WHERE id=%s', (job['id'],))
        await cur.execute('UPDATE documents SET processing_stage=%s, processing_progress=%s WHERE id=%s',
                          (stage, progress, doc['id']))
        return doc


async def record_failure(job: dict, reason: str, retryable: bool) -> str:
    retry = retryable and job['attempts'] < job['max_attempts']
    status = 'pending' if retry else 'failed'
    async with owned_transaction(job) as (cur, doc):
        await cur.execute('UPDATE ingestion_jobs SET status=%s, error=%s, locked_at=NULL, updated_at=now() WHERE id=%s',
                          (status, reason, job['id']))
        await cur.execute('UPDATE documents SET status=%s, processing_stage=%s, error_message=%s WHERE id=%s',
                          ('processing' if retry else 'failed', 'retrying' if retry else doc['processing_stage'], reason, doc['id']))
    return status
