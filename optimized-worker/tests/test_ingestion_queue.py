"""Exercise PostgreSQL claim fencing; use session-local tables only."""
import os
import unittest
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch
from urllib.parse import urlsplit

import psycopg
from psycopg.rows import dict_row

from worker import jobs


LOCAL_DB = os.environ.get('CURIO_TEST_DATABASE_URL', '')


@unittest.skipUnless(urlsplit(LOCAL_DB).hostname in ('127.0.0.1', 'localhost', '::1'),
                     'Set CURIO_TEST_DATABASE_URL to a local project database to exercise row locks')
class QueueTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.conn = await psycopg.AsyncConnection.connect(LOCAL_DB, autocommit=True, row_factory=dict_row)
        self.addAsyncCleanup(self.conn.close)
        # Nothing in public is writable through this search path. The two
        # copies use the real project column types, defaults and unique index.
        await self.conn.execute('SET search_path TO pg_temp')
        await self.conn.execute('CREATE TEMP TABLE documents (LIKE public.documents INCLUDING ALL)')
        await self.conn.execute('CREATE TEMP TABLE ingestion_jobs (LIKE public.ingestion_jobs INCLUDING ALL)')
        await self.conn.execute('ALTER TABLE ingestion_jobs ADD FOREIGN KEY (document_id) REFERENCES documents ON DELETE CASCADE')
        await self.conn.execute("""WITH doc AS (INSERT INTO documents(title,file_name,status) VALUES ('test','test.txt','processing') RETURNING id)
            INSERT INTO ingestion_jobs(document_id) SELECT id FROM doc""")

        @asynccontextmanager
        async def transaction():
            async with self.conn.transaction(), self.conn.cursor() as cur:
                yield cur

        self.enterContext(patch.object(jobs, 'transaction', transaction))
        self.claim = await jobs.claim_next_job()

    async def test_cascaded_delete_cancels_progress_failure_and_commit(self):
        await self.conn.execute('DELETE FROM documents WHERE id=%s', (self.claim['document_id'],))
        with self.assertRaises(jobs.ClaimLost):
            await jobs.checkpoint(self.claim, 'embedding', 80)
        with self.assertRaises(jobs.ClaimLost):
            await jobs.record_failure(self.claim, 'late error', True)
        with self.assertRaises(jobs.ClaimLost):
            async with jobs.owned_transaction(self.claim):
                self.fail('A stale worker reached the write transaction')
        self.assertIsNone(await jobs.claim_next_job())

    async def test_stale_attempt_cannot_overwrite_a_retry_even_if_attempts_reset(self):
        await self.conn.execute("UPDATE ingestion_jobs SET attempts=0, updated_at=now()-interval '16 minutes'")
        new = await jobs.claim_next_job()
        self.assertEqual(new['attempts'], self.claim['attempts'])
        self.assertNotEqual(new['locked_at'], self.claim['locked_at'])
        with self.assertRaises(jobs.ClaimLost):
            await jobs.record_failure(self.claim, 'late failure', True)
        await jobs.checkpoint(new, 'persisting', 95)
        self.assertEqual(await jobs.record_failure(new, 'temporary error', True), 'pending')
        doc = await (await self.conn.execute('SELECT status,processing_stage,error_message FROM documents')).fetchone()
        self.assertEqual(list(doc.values()), ['processing', 'retrying', 'temporary error'])

    async def test_live_heartbeat_prevents_reclaim_and_exhaustion_is_terminal(self):
        await self.conn.execute("UPDATE ingestion_jobs SET locked_at=now()-interval '1 hour', attempts=max_attempts")
        self.assertIsNone(await jobs.claim_next_job())
        await self.conn.execute("UPDATE ingestion_jobs SET updated_at=now()-interval '16 minutes'")
        self.assertIsNone(await jobs.claim_next_job())
        row = await (await self.conn.execute('SELECT d.status, j.status AS job_status, j.error FROM documents d JOIN ingestion_jobs j ON d.id=j.document_id')).fetchone()
        self.assertEqual((row['status'], row['job_status']), ('failed', 'failed'))
        self.assertIn('exhausted', row['error'])

    async def test_failed_chunk_replacement_rolls_back_before_requeue(self):
        from worker import main
        from worker.chunking import DocumentChunk

        await self.conn.execute('CREATE TEMP TABLE document_chapters (LIKE public.document_chapters INCLUDING DEFAULTS)')
        await self.conn.execute('CREATE TEMP TABLE document_chunks (LIKE public.document_chunks INCLUDING DEFAULTS)')
        await self.conn.execute('ALTER TABLE document_chunks ADD CHECK (chunk_index=0)')
        await self.conn.execute("INSERT INTO document_chunks(document_id,chunk_index,total_chunks,raw_content,file_name) VALUES (%s,0,1,'previous index','test.txt')", (self.claim['document_id'],))
        # The pgvector type is in public; all tables written below are temp.
        await self.conn.execute('SET search_path TO pg_temp,public')
        chunks = [DocumentChunk(i, 2, 'a complete passage for the replacement index', 1, 1) for i in range(2)]
        with patch.object(main, 'download_file', AsyncMock(return_value=b'sufficient text for this document')), \
             patch.object(main, 'chunk_extracted_document', return_value=chunks), \
             patch.object(main, 'extract_concepts', AsyncMock(return_value=[])), \
             patch.object(main, 'embed_texts_via_service', AsyncMock(return_value=[[0.1]*384]*2)), \
             patch.object(main, 'log_audit', AsyncMock()), patch.object(main, 'execute', AsyncMock()):
            result = await main.process_job(self.claim)
        self.assertEqual(result['status'], 'pending')
        row = await (await self.conn.execute('SELECT raw_content FROM document_chunks')).fetchone()
        self.assertEqual(row['raw_content'], 'previous index')
        doc = await (await self.conn.execute('SELECT status,processing_progress FROM documents')).fetchone()
        self.assertEqual((doc['status'], doc['processing_progress']), ('processing', 95))
