"""Request bounds and event-loop safety for low-memory inference hosting."""
import asyncio
import threading
import unittest

from fastapi import HTTPException
from pydantic import ValidationError

from app import main
from app.schemas import BatchEmbedRequest, EmbedRequest, MAX_BATCH_TEXTS, MAX_TEXT_CHARS


class RequestLimitTests(unittest.TestCase):
    def test_accepts_maximum_batch(self):
        request = BatchEmbedRequest(texts=["x"] * MAX_BATCH_TEXTS)
        self.assertEqual(len(request.texts), MAX_BATCH_TEXTS)

    def test_rejects_oversized_batch(self):
        with self.assertRaises(ValidationError):
            BatchEmbedRequest(texts=["x"] * (MAX_BATCH_TEXTS + 1))

    def test_rejects_oversized_text(self):
        with self.assertRaises(ValidationError):
            EmbedRequest(text="x" * (MAX_TEXT_CHARS + 1))


class InferenceAdmissionTests(unittest.IsolatedAsyncioTestCase):
    async def test_inference_runs_without_blocking_event_loop(self):
        finished = threading.Event()
        asyncio.get_running_loop().call_later(0.02, finished.set)

        result = await main._run_bounded_inference(finished.wait, 0.5)

        self.assertTrue(result)

    async def test_full_admission_queue_returns_retryable_503(self):
        admission = main._INFERENCE_ADMISSION
        for _ in range(16):
            await admission.acquire()
        try:
            with self.assertRaises(HTTPException) as raised:
                await main._run_bounded_inference(lambda: "should not run")
            self.assertEqual(raised.exception.status_code, 503)
            self.assertEqual(raised.exception.headers["Retry-After"], "2")
        finally:
            for _ in range(16):
                admission.release()


if __name__ == "__main__":
    unittest.main()
