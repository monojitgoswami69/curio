"""Focused tests for the generation API's security and persistence behavior."""
import os
import sys
import unittest
from unittest.mock import AsyncMock, patch
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from worker.api import generation as api


class GenerationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        api._rate.clear()

    def test_count_limits_keep_endpoint_bounds(self):
        self.assertEqual(api._bounded(1, 5, 20), 3)
        self.assertEqual(api._bounded(99, 5, 30), 30)
        self.assertEqual(api._bounded("bad", 10, 30), 10)

    async def test_assignment_generation_is_preview_only(self):
        async def fake_query(sql, params=None):
            self.assertIn("LIMIT 40", sql)
            return [{"raw_content": "Class notes", "page_start": 1}]

        questions = [{"id": 1, "question": "Q?", "options": [], "correct_option": "A", "explanation": "why"}]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)) as db, \
             patch.object(api, "_quiz", new=AsyncMock(return_value=questions)):
            result = await api.assignment_generate(
                api.AssignmentRequest(subject="AI", stream="ece", semester="1", section="ece1"),
                {"uid": "admin-1", "role": "admin", "scope": "dashboard"},
            )
        self.assertEqual(result, {"questions": questions, "num_questions": 1})
        self.assertEqual(db.await_count, 1)
        self.assertNotIn("INSERT", db.await_args.args[0])

    async def test_provider_egress_is_disabled_without_explicit_setting(self):
        with patch.object(api, "get_settings", return_value=SimpleNamespace(ai_provider_egress_enabled=False)), \
             patch.object(api.httpx, "AsyncClient") as client:
            with self.assertRaises(api.HTTPException) as raised:
                await api._gemini("study excerpt", 100, 5)
        self.assertEqual(raised.exception.status_code, 503)
        client.assert_not_called()

    async def test_quiz_persists_answer_key_but_hides_it_from_response(self):
        async def fake_query(sql, params=None):
            if sql.startswith("SELECT"):
                return [{"raw_content": "Grounded notes", "title": "Notes", "file_name": "notes.pdf"}]
            return []

        generated = [{"id": 1, "question": "Q?", "options": [{"label": "A", "text": "yes"}], "correct_option": "A", "explanation": "because"}]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)) as db, \
             patch.object(api, "_quiz", new=AsyncMock(return_value=generated)):
            result = await api.quiz_generate(api.QuizRequest(subject="AI"), {"uid": "admin-1", "role": "admin", "scope": "dashboard"})
        self.assertEqual(result["questions"][0]["question"], "Q?")
        self.assertNotIn("correct_option", result["questions"][0])
        insert_params = db.await_args_list[-1].args[1]
        self.assertIn('"correct_option": "A"', insert_params[-1])

    async def test_from_selection_rejects_short_selection_before_lookup(self):
        with patch.object(api, "query", new=AsyncMock()) as db:
            with self.assertRaises(api.HTTPException) as raised:
                await api.flashcards_from_selection(
                    api.SelectionRequest(chunk_id="c1", selection="short"),
                    {"uid": "s1", "role": "student", "scope": "student"},
                )
        self.assertEqual(raised.exception.status_code, 400)
        db.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
