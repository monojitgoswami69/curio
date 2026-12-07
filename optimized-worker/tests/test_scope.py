"""Focused tests for shared dashboard grant fallback and authorization."""
from __future__ import annotations

import os
import sys
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from worker.api import scope


class DashboardGrantTests(unittest.IsolatedAsyncioTestCase):
    async def test_legacy_stream_is_used_when_modern_grants_are_empty(self):
        calls = []

        async def fake_query(sql, params=None):
            calls.append(sql)
            if "FROM hod_streams" in sql:
                return []
            if "FROM faculty_assignments" in sql:
                return []
            if "FROM dashboard_users" in sql:
                return [{"stream": "ECE"}]
            raise AssertionError(sql)

        with patch.object(scope.db, "query", new=AsyncMock(side_effect=fake_query)):
            streams, assignments = await scope.get_dashboard_grants("u1")
        self.assertEqual(streams, ["ECE"])
        self.assertEqual(assignments, [])
        self.assertEqual(len(calls), 3)

    async def test_explicit_assignments_suppress_legacy_fallback(self):
        calls = []
        assignment = {"stream": "ECE", "semester": "2", "section": "A", "subject": "Networks"}

        async def fake_query(sql, params=None):
            calls.append(sql)
            if "FROM hod_streams" in sql:
                return []
            if "FROM faculty_assignments" in sql:
                return [assignment]
            if "FROM dashboard_users" in sql:
                self.fail("Legacy fallback must not widen explicit assignments")
            raise AssertionError(sql)

        with patch.object(scope.db, "query", new=AsyncMock(side_effect=fake_query)):
            streams, assignments = await scope.get_dashboard_grants("u1")
        self.assertEqual(streams, [])
        self.assertEqual(assignments, [assignment])
        self.assertEqual(len(calls), 2)

    async def test_no_grants_denies_unowned_scoped_document(self):
        async def fake_query(sql, params=None):
            if "FROM documents" in sql:
                return [{"id": "d1", "uploaded_by": "someone-else", "stream": "ECE", "semester": "2", "section": "A", "subject": "Networks"}]
            if "FROM hod_streams" in sql or "FROM faculty_assignments" in sql or "FROM dashboard_users" in sql:
                return []
            raise AssertionError(sql)

        with patch.object(scope.db, "query", new=AsyncMock(side_effect=fake_query)):
            allowed = await scope.can_access_document({"uid": "u1", "role": "faculty", "scope": "dashboard"}, "d1")
        self.assertFalse(allowed)

    async def test_admin_access_bypasses_database_and_upload_validation(self):
        with patch.object(scope.db, "query", new=AsyncMock()) as db_query:
            access = await scope.can_access_document({"uid": "admin", "role": "admin"}, "d1")
            valid, detail = await scope.validate_upload_target({"uid": "admin", "role": "admin"}, {"stream": "General"})
            manageable = await scope.can_manage_document({"uid": "admin", "role": "admin"}, {})
        self.assertTrue(access)
        self.assertTrue(valid)
        self.assertEqual(detail, "")
        self.assertTrue(manageable)
        db_query.assert_not_awaited()

    async def test_assignment_upload_target_keeps_dimension_checks(self):
        async def fake_query(sql, params=None):
            if "FROM hod_streams" in sql:
                return []
            if "FROM faculty_assignments" in sql:
                return [{"stream": "ECE", "semester": "2", "section": "A", "subject": "Networks"}]
            raise AssertionError(sql)

        with patch.object(scope.db, "query", new=AsyncMock(side_effect=fake_query)):
            allowed, _ = await scope.validate_upload_target(
                {"uid": "u1", "role": "faculty"},
                {"stream": "ece", "semester": "2", "section": "A", "subject": "Networks"},
            )
            rejected, reason = await scope.validate_upload_target(
                {"uid": "u1", "role": "faculty"},
                {"stream": "ECE", "semester": "3", "section": "A", "subject": "Networks"},
            )
        self.assertTrue(allowed)
        self.assertFalse(rejected)
        self.assertIn("semester 3", reason)

    async def test_only_hods_manage_others_documents(self):
        async def fake_query(sql, params=None):
            if "FROM hod_streams" in sql:
                return [{"stream": "ECE"}]
            if "FROM faculty_assignments" in sql:
                return []
            raise AssertionError(sql)

        document = {"uploaded_by": "owner", "stream": "ECE"}
        with patch.object(scope.db, "query", new=AsyncMock(side_effect=fake_query)):
            hod_can_manage = await scope.can_manage_document({"uid": "hod1", "role": "hod"}, document)
            faculty_cannot_manage = await scope.can_manage_document({"uid": "faculty1", "role": "faculty"}, document)
            uploader_can_manage = await scope.can_manage_document({"uid": "owner", "role": "faculty"}, document)
        self.assertTrue(hod_can_manage)
        self.assertFalse(faculty_cannot_manage)
        self.assertTrue(uploader_can_manage)


if __name__ == "__main__":
    unittest.main()
