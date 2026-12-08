"""Focused tests for the generation API's security and persistence behavior."""
import os
import sys
import math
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
            self.assertIn("LIMIT 12000", sql)
            return [{"raw_content": "Class notes", "page_start": 1}]

        questions = [{"id": 1, "question": "Q?", "options": [], "correct_option": "A", "explanation": "why"}]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)) as db, \
             patch.object(api, "_quiz", new=AsyncMock(return_value=questions)):
            result = await api.assignment_generate(
                api.AssignmentRequest(subject="AI", stream="ece", semester="1", section="ece1"),
                {"uid": "admin-1", "role": "admin", "scope": "dashboard"},
            )
        self.assertEqual(result["questions"], [{**questions[0], "source_chunk_ids": []}])
        self.assertEqual(result["num_questions"], 1)
        self.assertEqual(result["selected_chunk_count"], 1)
        self.assertEqual(db.await_count, 1)
        self.assertNotIn("INSERT", db.await_args.args[0])

    async def test_provider_egress_is_disabled_without_explicit_setting(self):
        with patch.object(api, "get_settings", return_value=SimpleNamespace(ai_provider_egress_enabled=False)), \
             patch.object(api, "chat_completion", new=AsyncMock()) as provider:
            with self.assertRaises(api.HTTPException) as raised:
                await api._deepseek("study excerpt", 100, 5)
        self.assertEqual(raised.exception.status_code, 503)
        provider.assert_not_awaited()

    async def test_quiz_persists_answer_key_but_hides_it_from_response(self):
        async def fake_query(sql, params=None):
            if sql.startswith("SELECT"):
                return [{"id": "chunk-1", "document_id": "doc-1", "chapter_id": None, "chunk_index": 0,
                         "raw_content": "Grounded notes explain a principle and its causes.", "title": "Notes", "file_name": "notes.pdf"}]
            return []

        generated = [
            {"id": i, "question": f"What does principle {word} explain?", "options": [{"label": "A", "text": "yes"}], "correct_option": "A", "explanation": "because"}
            for i, word in enumerate(("alpha", "bravo", "charlie", "delta"), start=1)
        ]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)) as db, \
             patch.object(api, "_quiz", new=AsyncMock(return_value=generated)):
            result = await api.quiz_generate(api.QuizRequest(subject="AI", num_questions=3), {"uid": "admin-1", "role": "admin", "scope": "dashboard"})
        self.assertEqual(result["questions"][0]["question"], "What does principle alpha explain?")
        self.assertNotIn("correct_option", result["questions"][0])
        insert_params = db.await_args_list[-1].args[1]
        self.assertIn('"correct_option": "A"', insert_params[-1])

    async def test_quiz_retrieval_is_restricted_to_selected_chapter(self):
        chapter_id = "1f65d46f-8638-4c07-9f3f-90d222b2609d"
        async def fake_query(sql, params=None):
            if sql.startswith("SELECT"):
                self.assertIn("chapter_id=%s", sql)
                self.assertIn(chapter_id, params)
                return [{"raw_content": "Chapter-only notes", "title": "Book", "file_name": "book.pdf"}]
            return []

        generated = [
            {"id": i, "question": f"How does {word} work?", "options": [{"label": "A", "text": "yes"}], "correct_option": "A", "explanation": "because"}
            for i, word in enumerate(("diffusion", "osmosis", "transport", "equilibrium"), start=1)
        ]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)), \
             patch.object(api, "_quiz", new=AsyncMock(return_value=generated)):
            result = await api.quiz_generate(
                api.QuizRequest(subject="Physics", document_id="book-1", chapter_id=chapter_id, num_questions=3),
                {"uid": "admin-1", "role": "admin", "scope": "dashboard"},
            )
        self.assertEqual(result["num_questions"], 3)

    async def test_comprehensive_quiz_does_not_filter_for_literal_display_subject(self):
        async def fake_query(sql, params=None):
            if sql.startswith("SELECT"):
                self.assertNotIn("LOWER(document_chunks.subject) = LOWER", sql)
                return [{"id": "chunk-1", "document_id": "doc-1", "chapter_id": None, "chunk_index": 0,
                         "raw_content": "Comprehensive notes explain a principle and its causes.", "title": "Notes", "file_name": "notes.pdf"}]
            return []

        generated = [
            {"id": i, "question": f"What explains topic {word}?", "options": [{"label": "A", "text": "yes"}], "correct_option": "A", "explanation": "because"}
            for i, word in enumerate(("alpha", "bravo", "charlie", "delta"), start=1)
        ]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)) as db, \
             patch.object(api, "_quiz", new=AsyncMock(return_value=generated)):
            result = await api.quiz_generate(
                api.QuizRequest(subject="Comprehensive Assessment", all_subjects=True, num_questions=3),
                {"uid": "admin-1", "role": "admin", "scope": "dashboard"},
            )
        self.assertEqual(result["subject"], "Comprehensive Assessment")
        insert_params = db.await_args_list[-1].args[1]
        self.assertEqual(insert_params[2], "Comprehensive Assessment")

    async def test_5_10_and_20_question_quizzes_each_use_one_call_and_scaled_context(self):
        source_rows = []
        for chapter in range(2):
            for index in range(150):
                source_rows.append({
                    "id": f"doc-{chapter}-chunk-{index}",
                    "document_id": f"doc-{chapter}",
                    "chapter_id": f"chapter-{chapter}",
                    "chapter_index": chapter,
                    "chapter_title": f"Chapter {chapter + 1}",
                    "chunk_index": index,
                    "raw_content": (
                        f"Topic {chapter}-{index} defines a distinct principle. "
                        + "The explanation describes its mechanism, causes, and practical example. " * 8
                    ),
                    "title": f"Book {chapter + 1}",
                    "file_name": f"book-{chapter + 1}.pdf",
                    "page_start": index + 1,
                })

        async def fake_query(sql, params=None):
            return source_rows if sql.startswith("SELECT") else []

        for requested, expected_chunks in ((5, 60), (10, 100), (20, 150)):
            calls = []

            async def fake_query(sql, params=None):
                return source_rows if sql.startswith("SELECT") else []

            async def fake_quiz(subject, context, count, **kwargs):
                calls.append((context, count, kwargs))
                return [
                    {"id": i, "question": f"Explain the relationship between concept{i} and mechanism{i} in scenario{i}.",
                     "options": [{"label": "A", "text": "yes"}], "correct_option": "A", "explanation": "supported"}
                    for i in range(count)
                ]

            with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)), \
                 patch.object(api, "_quiz", new=AsyncMock(side_effect=fake_quiz)) as generation:
                result = await api.quiz_generate(
                    api.QuizRequest(subject="Physics", num_questions=requested),
                    {"uid": f"admin-{requested}", "role": "admin", "scope": "dashboard"},
                )

            self.assertEqual(generation.await_count, 1)
            self.assertEqual(len(calls), 1)
            context, candidate_count, kwargs = calls[0]
            self.assertEqual(candidate_count, requested + max(2, math.ceil(requested * 0.25)))
            selected_chunk_count = context.count("[[chunk:")
            self.assertLessEqual(selected_chunk_count, expected_chunks)
            self.assertGreaterEqual(selected_chunk_count, expected_chunks - 2)
            self.assertTrue(kwargs["max_context_chars"] is None and kwargs["include_source_refs"])
            self.assertEqual(result["num_questions"], requested)

    async def test_invalid_chapter_id_is_rejected_before_retrieval(self):
        with patch.object(api, "query", new=AsyncMock()) as db:
            with self.assertRaises(api.HTTPException) as raised:
                await api.quiz_generate(
                    api.QuizRequest(chapter_id="not-a-uuid"),
                    {"uid": "admin-1", "role": "admin", "scope": "dashboard"},
                )
        self.assertEqual(raised.exception.status_code, 400)
        db.assert_not_awaited()

    async def test_flashcards_use_only_the_selected_chapter(self):
        chapter_id = "1f65d46f-8638-4c07-9f3f-90d222b2609d"
        async def fake_query(sql, params=None):
            if "SELECT stream, sem, section FROM student_users" in sql:
                return [{"stream": "cse", "sem": "2", "section": "A"}]
            if sql.startswith("SELECT raw_content"):
                self.assertIn("chapter_id=%s", sql)
                self.assertIn(chapter_id, params)
                return [{"raw_content": "Chapter-only notes", "title": "Book", "file_name": "book.pdf", "subject": "Physics", "page_start": 1, "document_id": "book-1"}]
            return [{"id": "card-1", "front": "Q", "back": "A", "subject": "Physics", "source_page": 1, "due_at": None}]

        generated = [{"front": "What is a vector?", "back": "A quantity with magnitude and direction.", "page": 1}]
        with patch.object(api, "query", new=AsyncMock(side_effect=fake_query)), \
             patch.object(api, "_flashcards", new=AsyncMock(return_value=generated)):
            result = await api.flashcards_generate(
                api.FlashcardsRequest(subject="Physics", document_id="book-1", chapter_id=chapter_id),
                {"uid": "student-1", "role": "student", "scope": "student"},
            )
        self.assertEqual(result["generated"], 1)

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
