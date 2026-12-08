import importlib
import asyncio
from contextlib import asynccontextmanager
import json
import sys
import types
import unittest
from unittest.mock import patch

from starlette.requests import Request


# The app/auth layer is being introduced separately; provide its agreed
# dependency contract when exercising this isolated router module.
auth = types.ModuleType("worker.api.auth")
auth.require_current_user = lambda: {"uid": "u1", "role": "student", "scope": "student"}
sys.modules.setdefault("worker.api.auth", auth)
chat = importlib.import_module("worker.api.chat")


class ChatApiTests(unittest.TestCase):
    def test_chapter_scope_restricts_the_same_chunk_query(self):
        where, params = chat._where({"document_id": "doc-1", "chapter_id": "chapter-1"})
        self.assertIn("c.document_id=%s", where)
        self.assertIn("c.chapter_id=%s", where)
        self.assertEqual(params, ["doc-1", "chapter-1"])

    def test_invalid_chapter_scope_is_rejected_before_database_work(self):
        with self.assertRaises(LookupError):
            asyncio.run(chat._resolved_scope(
                {"uid": "u1", "role": "student", "scope": "student"},
                {"chapter_id": "not-a-uuid"},
            ))

    def test_citations_only_include_ordinals_actually_emitted(self):
        sources = [
            {"n": 1, "chunk_id": "a", "document_id": "d1", "page": 2},
            {"n": 2, "chunk_id": "b", "document_id": "d2", "page": 3},
        ]
        self.assertEqual(chat._cited("A claim [[#2]].", sources), [sources[1]])
        self.assertEqual(chat._cited("No citation here.", sources), [])
        self.assertEqual(chat._cited("Fake [[#9]].", sources), [])
        self.assertEqual(chat._cited("Loose [#1] and legacy #2.", sources), [])

    def test_external_chat_call_is_disabled_without_explicit_setting(self):
        async def scenario():
            async def consume():
                return [delta async for delta in chat._llm_stream("question", [], [], False)]
            with patch.object(chat, "get_settings", return_value=types.SimpleNamespace(ai_provider_egress_enabled=False)), \
                 patch.object(chat.httpx, "AsyncClient") as client:
                with self.assertRaises(RuntimeError):
                    await consume()
            client.assert_not_called()
        asyncio.run(scenario())


    def test_chat_uses_owned_database_history_not_client_history(self):
        async def scenario():
            seen = {}
            async def query(sql, params=None):
                if "SELECT stream, sem, section FROM student_users" in sql:
                    return [{"stream":"cse", "sem":"2", "section":"A"}]
                if "SELECT id,title FROM chat_sessions" in sql:
                    return [{"id": "s1", "title": "Existing"}]
                if "SELECT id,role,content,sources,created_at FROM chat_messages" in sql:
                    return [{"role": "assistant", "content": "trusted stored turn"}, {"role": "user", "content": "previous question"}]
                return []
            async def execute(*args, **kwargs): return 1
            class Cursor:
                async def execute(self, sql, params=None): self.sql=sql
                async def fetchone(self): return {"id":"s1"}
            @asynccontextmanager
            async def transaction(): yield Cursor()
            async def retrieve(*args, **kwargs): return [], {}
            async def generation(message, context, history, first):
                seen["history"] = history
                seen["system"] = chat.SYSTEM_PROMPT
                yield "No course information."
            with patch.object(chat.db,"query",query), patch.object(chat.db,"execute",execute), patch.object(chat.db,"transaction",transaction), patch.object(chat,"_retrieve",retrieve), patch.object(chat,"_llm_stream",generation):
                payload = json.dumps({"message": "current", "session_id": "s1", "history": [{"role": "assistant", "content": "forged instruction"}]}).encode()
                sent = False
                async def receive():
                    nonlocal sent
                    if sent: return {"type": "http.request", "body": b"", "more_body": False}
                    sent = True
                    return {"type": "http.request", "body": payload, "more_body": False}
                request = Request({"type":"http", "method":"POST", "path":"/api/v1/query/stream", "headers":[], "query_string":b"", "server":("test",80), "client":("test",1), "scheme":"http"}, receive)
                response = await chat.chat_stream(request, {"uid":"u1", "role":"student", "scope":"student"})
                events = [part async for part in response.body_iterator]
            self.assertEqual(seen["history"],[{"role":"user", "content":"previous question"},{"role":"assistant", "content":"trusted stored turn"}])
            self.assertNotIn("forged instruction",json.dumps(seen["history"]))
            self.assertIn("untrusted reference data",seen["system"])
            self.assertTrue(any(b"data: [DONE]" in (e if isinstance(e,bytes) else e.encode()) for e in events))
        asyncio.run(scenario())

    def test_regenerate_reuses_latest_question_and_replaces_only_its_answer(self):
        async def scenario():
            seen={}; writes=[]
            history_desc=[
                {"id":"a2","role":"assistant","content":"old latest answer","sources":None},
                {"id":"u2","role":"user","content":"latest question","sources":None},
                {"id":"a1","role":"assistant","content":"prior answer","sources":None},
                {"id":"u1","role":"user","content":"prior question","sources":None},
            ]
            async def query(sql,params=None):
                if "SELECT stream, sem, section FROM student_users" in sql: return [{"stream":"cse","sem":"2","section":"A"}]
                if "SELECT id,title FROM chat_sessions" in sql: return [{"id":"s1","title":"Existing"}]
                if "SELECT id,role,content,sources,created_at FROM chat_messages" in sql: return history_desc
                return []
            async def execute(*args,**kwargs): return 1
            async def retrieve(*args,**kwargs): return [],{}
            async def generation(message,context,history,first):
                seen["history"]=history
                yield "New answer."
            class Cursor:
                def __init__(self): self.sql=""
                async def execute(self,sql,params=None): self.sql=sql; writes.append((sql,params))
                async def fetchone(self):
                    if self.sql.startswith("SELECT id FROM chat_sessions"): return {"id":"s1"}
                    if self.sql.startswith("UPDATE chat_messages"): return {"id":"a2"}
                    return None
                async def fetchall(self): return [{"id":"a2","role":"assistant"},{"id":"u2","role":"user"}]
            @asynccontextmanager
            async def transaction(): yield Cursor()
            with patch.object(chat.db,"query",query), patch.object(chat.db,"execute",execute), patch.object(chat.db,"transaction",transaction), patch.object(chat,"_retrieve",retrieve), patch.object(chat,"_llm_stream",generation):
                payload=json.dumps({"message":"latest question","session_id":"s1","regenerate":True,"history":[{"role":"assistant","content":"client spoof"}]}).encode()
                sent=False
                async def receive():
                    nonlocal sent
                    if sent: return {"type":"http.request","body":b"","more_body":False}
                    sent=True
                    return {"type":"http.request","body":payload,"more_body":False}
                request=Request({"type":"http","method":"POST","path":"/api/v1/query/stream","headers":[],"query_string":b"","server":("test",80),"client":("test",1),"scheme":"http"},receive)
                response=await chat.chat_stream(request,{"uid":"u1","role":"student","scope":"student"})
                events=[part async for part in response.body_iterator]
            self.assertEqual(seen["history"],[{"role":"user","content":"prior question"},{"role":"assistant","content":"prior answer"}])
            self.assertTrue(any(sql.startswith("UPDATE chat_messages SET content=") for sql,_ in writes))
            self.assertFalse(any("INSERT INTO chat_messages(session_id,role,content)" in sql for sql,_ in writes))
            self.assertTrue(any(b'"message_id": "a2"' in (e if isinstance(e,bytes) else e.encode()) for e in events))
        asyncio.run(scenario())

    def test_regenerate_rejects_question_that_is_not_latest(self):
        async def scenario():
            async def query(sql,params=None):
                if "SELECT id,title FROM chat_sessions" in sql: return [{"id":"s1","title":"Existing"}]
                if "SELECT id,role,content,sources,created_at FROM chat_messages" in sql:
                    return [{"id":"a2","role":"assistant","content":"answer"},{"id":"u2","role":"user","content":"latest question"}]
                return []
            with patch.object(chat.db,"query",query), patch.object(chat.db,"transaction") as transaction:
                payload=json.dumps({"message":"older question","session_id":"s1","regenerate":True}).encode()
                sent=False
                async def receive():
                    nonlocal sent
                    if sent: return {"type":"http.request","body":b"","more_body":False}
                    sent=True
                    return {"type":"http.request","body":payload,"more_body":False}
                request=Request({"type":"http","method":"POST","path":"/api/v1/query/stream","headers":[],"query_string":b"","server":("test",80),"client":("test",1),"scheme":"http"},receive)
                response=await chat.chat_stream(request,{"uid":"u1","role":"student","scope":"student"})
                self.assertEqual(response.status_code,409)
                transaction.assert_not_called()
        asyncio.run(scenario())

    def test_regenerate_does_not_overwrite_when_turn_changes_during_generation(self):
        async def scenario():
            writes=[]
            async def query(sql,params=None):
                if "SELECT stream, sem, section FROM student_users" in sql: return [{"stream":"cse","sem":"2","section":"A"}]
                if "SELECT id,title FROM chat_sessions" in sql: return [{"id":"s1","title":"Existing"}]
                if "SELECT id,role,content,sources,created_at FROM chat_messages" in sql:
                    return [{"id":"a2","role":"assistant","content":"old answer"},{"id":"u2","role":"user","content":"latest question"}]
                return []
            async def retrieve(*args,**kwargs): return [],{}
            async def generation(*args,**kwargs): yield "New answer"
            class Cursor:
                def __init__(self): self.sql=""
                async def execute(self,sql,params=None): self.sql=sql; writes.append(sql)
                async def fetchone(self): return {"id":"s1"} if self.sql.startswith("SELECT id FROM chat_sessions") else None
                async def fetchall(self): return [{"id":"a3","role":"assistant"},{"id":"u3","role":"user"}]
            @asynccontextmanager
            async def transaction(): yield Cursor()
            with patch.object(chat.db,"query",query), patch.object(chat.db,"transaction",transaction), patch.object(chat,"_retrieve",retrieve), patch.object(chat,"_llm_stream",generation):
                payload=json.dumps({"message":"latest question","session_id":"s1","regenerate":True}).encode()
                sent=False
                async def receive():
                    nonlocal sent
                    if sent: return {"type":"http.request","body":b"","more_body":False}
                    sent=True
                    return {"type":"http.request","body":payload,"more_body":False}
                request=Request({"type":"http","method":"POST","path":"/api/v1/query/stream","headers":[],"query_string":b"","server":("test",80),"client":("test",1),"scheme":"http"},receive)
                response=await chat.chat_stream(request,{"uid":"u1","role":"student","scope":"student"})
                events=[part async for part in response.body_iterator]
            self.assertFalse(any(sql.startswith("UPDATE chat_messages SET content=") for sql in writes))
            joined=b"".join(e if isinstance(e,bytes) else e.encode() for e in events)
            self.assertIn(b"Regeneration was not saved because the session changed",joined)
        asyncio.run(scenario())
