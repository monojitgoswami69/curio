import unittest

from fastapi import HTTPException

from app.auth import require_embedding_api_key


class TestEmbeddingApiKey(unittest.TestCase):
    def test_local_unauthenticated_mode_when_key_is_unset(self):
        require_embedding_api_key(None, "")

    def test_configured_key_accepts_matching_header(self):
        require_embedding_api_key("demo-secret", "demo-secret")

    def test_configured_key_rejects_missing_header(self):
        with self.assertRaises(HTTPException) as error:
            require_embedding_api_key(None, "demo-secret")
        self.assertEqual(error.exception.status_code, 401)

    def test_configured_key_rejects_wrong_header(self):
        with self.assertRaises(HTTPException) as error:
            require_embedding_api_key("wrong-secret", "demo-secret")
        self.assertEqual(error.exception.status_code, 401)


if __name__ == "__main__":
    unittest.main()
