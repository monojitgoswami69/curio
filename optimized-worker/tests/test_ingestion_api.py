"""Focused contract and safety tests for the ingestion API router."""
from __future__ import annotations

import json
import unittest
import uuid
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

from starlette.requests import Request

from worker.api import ingestion


def request(path="/api/v1/ingest", body=b"", headers=()):
    raw_headers = list(headers)
    sent = False

    async def receive():
        nonlocal sent
        if sent:
            return {"type": "http.request", "body": b"", "more_body": False}
        sent = True
        return {"type": "http.request", "body": body, "more_body": False}

    return Request({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
        "method": "POST", "scheme": "http", "path": path,
        "raw_path": path.encode(), "query_string": b"", "root_path": "",
        "headers": raw_headers, "server": ("test", 80), "client": ("test", 123),
    }, receive=receive)


def json_request(payload, path="/api/v1/ingest"):
    return request(path, json.dumps(payload).encode(), [(b"content-type", b"application/json")])


class IngestionApiTests(unittest.IsolatedAsyncioTestCase):
    async def test_chapter_listing_is_document_scoped_and_returns_ranges(self):
        chapter = {"id": "chapter-1", "chapter_index": 1, "title": "Vectors", "start_page": 10, "end_page": 19, "chunk_count": 12}
        with patch.object(ingestion, "_get_document", new=AsyncMock(return_value={"id": "doc-1"})), \
             patch.object(ingestion, "_check_read_access", new=AsyncMock(return_value=True)), \
             patch.object(ingestion.db, "query", new=AsyncMock(return_value=[chapter])) as db:
            result = await ingestion.document_chapters("doc-1", {"uid": "student-1", "role": "student", "scope": "student"})
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["chapters"][0]["start_page"], 10)
        self.assertIn("GROUP BY dc.id", db.await_args.args[0])

    async def test_ingest_creates_document_and_job_in_one_transaction(self):
        calls = []
        document_id = uuid.uuid4()

        class Cursor:
            async def execute(self, sql, params=None):
                calls.append((sql, params))

            async def fetchone(self):
                return {"id": document_id, "title": "Lecture", "file_name": "lecture.txt", "status": "processing", "processing_progress": 10, "preview_url": None}

        @asynccontextmanager
        async def transaction():
            yield Cursor()

        async def audit(*args, **kwargs):
            return None

        with patch.object(ingestion.db, "transaction", transaction), \
             patch.object(ingestion, "_store_file", async_stub(("local", "course_materials/key", None))), \
             patch.object(ingestion, "_audit", audit):
            response = await ingestion.ingest(json_request({"title": "Lecture", "content": "This is enough valid text."}), {"uid": "u1", "role": "admin", "scope": "dashboard"})

        self.assertEqual(response.status_code, 202)
        payload = json.loads(response.body)
        self.assertEqual(payload["status"], "processing")
        self.assertEqual(len(calls), 2)
        self.assertIn("INSERT INTO documents", calls[0][0])
        self.assertIn("INSERT INTO ingestion_jobs", calls[1][0])
        self.assertEqual(calls[1][1], (document_id,))

    async def test_upload_validation_rejects_extension_and_signature_mismatch(self):
        self.assertTrue(ingestion._content_error("bad.exe", b"abc"))
        self.assertEqual(ingestion._content_error("bad.pdf", b"not pdf"), "File content does not match the .pdf extension.")
        self.assertIsNone(ingestion._content_error("good.txt", b"hello"))

    async def test_ingest_rejects_oversized_request_before_storage(self):
        stored = False

        async def store(*args, **kwargs):
            nonlocal stored
            stored = True
            return "local", "key", None

        req = request(headers=[(b"content-type", b"application/json"), (b"content-length", str(ingestion.MAX_JSON_REQUEST_BYTES + 1).encode())])
        with patch.object(ingestion, "_store_file", store):
            response = await ingestion.ingest(req, {"uid": "a", "role": "admin", "scope": "dashboard"})
        self.assertEqual(response.status_code, 413)
        self.assertFalse(stored)

    async def test_student_access_fails_closed_without_profile(self):
        async def query(sql, params=None):
            return []

        with patch.object(ingestion.db, "query", query):
            allowed = await ingestion._can_access({"uid": "missing", "role": "student", "scope": "student"}, str(uuid.uuid4()))
        self.assertFalse(allowed)


def async_stub(value):
    async def stub(*args, **kwargs):
        return value
    return stub


if __name__ == "__main__":
    unittest.main()
