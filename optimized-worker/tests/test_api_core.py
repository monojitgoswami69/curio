"""Focused, dependency-mocked tests for API auth and embedding behavior."""
from __future__ import annotations

import unittest
import base64
import hashlib
import hmac
import json
import os
import sys
import types
from unittest.mock import AsyncMock, Mock, patch

import numpy as np
from fastapi import HTTPException
from pydantic import ValidationError
from starlette.requests import Request

from worker.api import auth, embeddings
from worker.api.main import BatchEmbedRequest, EmbedRequest, create_app
from worker.api.settings import ApiSettings


def token(claims, secret):
    encode = lambda data: base64.urlsafe_b64encode(data).rstrip(b"=").decode()
    header = encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    payload = encode(json.dumps(claims).encode())
    body = f"{header}.{payload}"
    signature = encode(hmac.new(secret.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{signature}"


def request(path="/api/v1/example", query=b"", headers=(), cookies=""):
    raw_headers = list(headers)
    if cookies:
        raw_headers.append((b"cookie", cookies.encode()))
    return Request({
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
        "method": "GET", "scheme": "http", "path": path,
        "raw_path": path.encode(), "query_string": query,
        "root_path": "", "headers": raw_headers, "server": ("test", 80),
        "client": ("test", 123),
    })


class AuthTests(unittest.IsolatedAsyncioTestCase):
    @patch.object(auth, "query", new_callable=AsyncMock)
    @patch.object(auth, "get_settings")
    async def test_hs256_bearer_validates_token_version_in_scope_table(self, get_settings, db_query):
        get_settings.return_value.jwt_secret = "unit-test-secret"
        db_query.return_value = [{"token_version": 3}]
        signed = token({"uid": "u1", "email": "a@b.test", "role": "student", "scope": "student", "tokenVersion": 3, "exp": 4_000_000_000}, "unit-test-secret")
        result = await auth.get_auth_user(request(headers=[(b"authorization", f"Bearer {signed}".encode())]))
        self.assertEqual(result["uid"], "u1")
        self.assertIn("FROM student_users", db_query.await_args.args[0])


    @patch.object(auth, "query", new_callable=AsyncMock)
    @patch.object(auth, "get_settings")
    async def test_dashboard_cookie_precedes_student_cookie_on_admin_route(self, get_settings, db_query):
        get_settings.return_value.jwt_secret = "unit-test-secret"
        db_query.return_value = [{"token_version": 0}]
        student = token({"uid": "s", "scope": "student", "exp": 4_000_000_000}, "unit-test-secret")
        dashboard = token({"uid": "d", "scope": "dashboard", "exp": 4_000_000_000}, "unit-test-secret")
        req = request("/api/admin/report", cookies=f"{auth.STUDENT_COOKIE_NAME}={student}; {auth.ADMIN_COOKIE_NAME}={dashboard}")
        result = await auth.get_auth_user(req)
        self.assertEqual(result["uid"], "d")
        self.assertIn("FROM dashboard_users", db_query.await_args.args[0])

    @patch.object(auth, "query", new_callable=AsyncMock)
    @patch.object(auth, "get_settings")
    async def test_database_error_fails_closed(self, get_settings, db_query):
        get_settings.return_value.jwt_secret = "unit-test-secret"
        db_query.side_effect = RuntimeError("db unavailable")
        signed = token({"uid": "u", "scope": "student", "exp": 4_000_000_000}, "unit-test-secret")
        result = await auth.get_auth_user(request(headers=[(b"authorization", f"Bearer {signed}".encode())]))
        self.assertIsNone(result)


class ApiRegistrationTests(unittest.TestCase):
    def test_python_api_registers_public_feature_routes_but_hides_internal_embedding_routes(self):
        # Recent FastAPI releases keep some included routers lazy in
        # ``app.routes`` instead of flattening them.
        paths = set(create_app("pytorch").openapi()["paths"])
        expected = {
            "/health",
            "/api/v1/query/stream", "/api/v1/search", "/api/v1/sessions",
            "/api/v1/ingest", "/api/v1/documents/{document_id}/reindex",
            "/api/v1/quiz/generate", "/api/v1/assignments/generate",
            "/api/v1/flashcards/generate", "/api/v1/flashcards/from-selection",
        }
        self.assertTrue(expected.issubset(paths))
        self.assertNotIn("/embed", paths)
        self.assertNotIn("/embed/batch", paths)

    def test_embedding_routes_require_loopback_and_curio_key(self):
        from worker.api import main
        with patch.object(main, "get_settings", return_value=ApiSettings(_env_file=None, curio_api_key="unit-key")):
            with self.assertRaises(HTTPException):
                main._authorize_embedding_request(None)
            main._authorize_embedding_request("unit-key")

        with self.assertRaises(HTTPException) as raised:
            main._require_loopback_client(request())
        self.assertEqual(raised.exception.status_code, 403)

        loopback_request = request()
        loopback_request.scope["client"] = ("127.0.0.1", 123)
        main._require_loopback_client(loopback_request)


class WorkerMaintenanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_retention_queries_use_psycopg_placeholders(self):
        from worker import main as worker_main

        previous_day = worker_main._last_cleanup_day
        worker_main._last_cleanup_day = "1900-01-01"
        execute = AsyncMock(return_value=0)
        try:
            with patch.object(worker_main, "execute", execute):
                await worker_main.cleanup_old_data()
        finally:
            worker_main._last_cleanup_day = previous_day

        self.assertEqual(execute.await_count, 2)
        for call in execute.await_args_list:
            sql, params = call.args
            self.assertIn("%s", sql)
            self.assertNotIn("$1", sql)
            self.assertEqual(len(params), 1)


class BackendSelectionTests(unittest.TestCase):
    def test_mlx_backend_keeps_native_batch_default_when_not_overridden(self):
        class FakeMlx:
            def __init__(self, name):
                self.name = name

            def encode(self, texts, batch_size):
                return np.tile(np.array([[0.6, 0.8]], dtype=np.float32), (len(texts), 1))

            def close(self):
                pass

        module = types.SimpleNamespace(MlxEmbedder=FakeMlx)
        settings = ApiSettings(_env_file=None, model_dim=2, inference_batch_size=4)
        with patch.dict(sys.modules, {"worker.api.backends.mlx": module}), patch.dict(os.environ, {"EMBEDDING_BATCH_SIZE": ""}):
            embeddings.load_model(settings, backend="mlx")
            info = embeddings.model_info()
            embeddings.close_model()
        self.assertEqual(info["backend"], "mlx")
        self.assertEqual(info["batch_size"], 1)


class EmbeddingTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        embeddings._model_name = "intfloat/e5-small-v2"
        embeddings._model_dim = 2
        embeddings._backend = "pytorch"
        embeddings._inference_batch_size = 4
        embeddings._model = None
        embeddings._cache.clear()
        embeddings._cache_hits = embeddings._cache_misses = 0
        self.settings = ApiSettings(_env_file=None, model_dim=2, cache_max_size=2, inference_batch_size=4)

    async def test_prefixes_and_unit_normalization_use_model_interface(self):
        class FakeModel:
            def __init__(self):
                self.seen = []

            def encode(self, texts, **kwargs):
                self.seen.append((texts, kwargs))
                return np.array([[0.6, 0.8] for _ in texts])

        fake = FakeModel()
        embeddings._model = fake
        await embeddings.embed_many(["question"], True, self.settings)
        await embeddings.embed_many(["content"], False, self.settings)
        self.assertEqual(fake.seen[0][0], ["query: question"])
        self.assertEqual(fake.seen[1][0], ["passage: content"])
        self.assertTrue(fake.seen[0][1]["normalize_embeddings"])

    async def test_query_cache_is_normalized_and_batch_is_not_cached(self):
        embeddings._model = object()
        with patch.object(embeddings, "_encode", new=Mock(return_value=[[0.6, 0.8]])) as encode:
            first = await embeddings.embed_one(" Query ", True, self.settings)
            second = await embeddings.embed_one("query", True, self.settings)
        self.assertFalse(first[1])
        self.assertTrue(second[1])
        self.assertEqual(encode.call_count, 1)
        self.assertEqual(embeddings.cache_metrics()["cache_hits"], 1)

    async def test_rejects_requests_outside_existing_limits(self):
        with self.assertRaises(ValidationError):
            EmbedRequest(text="x" * (embeddings.MAX_TEXT_CHARS + 1))
        with self.assertRaises(ValidationError):
            BatchEmbedRequest(texts=["x"] * (embeddings.MAX_BATCH_TEXTS + 1))
        embeddings._model = None
        with self.assertRaises(HTTPException) as raised:
            await embeddings.embed_one("hello", True, self.settings)
        self.assertEqual(raised.exception.status_code, 503)


if __name__ == "__main__":
    unittest.main()
