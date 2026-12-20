"""Document upload, processing queue, and document reading endpoints.

These routes preserve the browser API's existing JSON contracts while keeping
document/job creation atomic and storing uploaded assets with the selected
provider recorded beside the document row.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import mimetypes
import os
import re
import uuid
from datetime import date, datetime
from pathlib import Path
from typing import Any, AsyncIterator

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse, StreamingResponse
from starlette.datastructures import UploadFile
from starlette.formparsers import MultiPartException, MultiPartParser

from .. import db
from ..config import get_settings
from ..storage import MAX_UPLOAD_BYTES, local_storage_dir
from .auth import require_current_user
from .scope import can_access_document, can_manage_document, validate_upload_target

router = APIRouter(prefix="/api/v1")
logger = logging.getLogger(__name__)
MAX_JSON_REQUEST_BYTES = ((MAX_UPLOAD_BYTES + 2) // 3) * 4 + 1024 * 1024
MAX_MULTIPART_BYTES = MAX_UPLOAD_BYTES + 1024 * 1024
ALLOWED_EXTENSIONS = {
    "pdf", "docx", "pptx", "md", "markdown", "txt", "png", "jpg", "jpeg",
    "webp", "gif", "bmp", "tiff",
}


def _err(detail: str, status: int, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({"detail": detail}, status_code=status, headers=headers or {})


def _uuid(value: str) -> bool:
    try:
        uuid.UUID(str(value))
        return True
    except (ValueError, TypeError, AttributeError):
        return False


def _json_value(value: Any) -> Any:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    return value


def _clean_filename(name: str) -> str:
    return Path(name.replace("\\", "/")).name[:255] or "document.txt"


def _content_error(filename: str, data: bytes) -> str | None:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in ALLOWED_EXTENSIONS:
        return f'Unsupported file type "{("." + ext) if ext else ""}". Allowed: {", ".join(sorted(ALLOWED_EXTENSIONS))}.'
    if ext == "pdf":
        ok = data.startswith(b"%PDF-")
    elif ext in ("docx", "pptx"):
        ok = len(data) >= 4 and data[:2] == b"PK" and data[2] in (3, 5, 7) and data[3] in (4, 6, 8)
    elif ext in ("txt", "md", "markdown"):
        ok = b"\x00" not in data
        if ok:
            try:
                data.decode("utf-8")
            except UnicodeDecodeError:
                ok = False
        if not ok:
            return f"File content is not valid UTF-8 text for the .{ext} extension."
        return None
    else:
        signatures = {
            "png": lambda b: b[:8] == b"\x89PNG\r\n\x1a\n",
            "jpg": lambda b: b[:3] == b"\xff\xd8\xff",
            "jpeg": lambda b: b[:3] == b"\xff\xd8\xff",
            "gif": lambda b: b[:6] in (b"GIF87a", b"GIF89a"),
            "bmp": lambda b: b[:2] == b"BM",
            "tiff": lambda b: b[:4] in (b"II*\x00", b"MM\x00*"),
            "webp": lambda b: b[:4] == b"RIFF" and b[8:12] == b"WEBP",
        }
        ok = signatures[ext](data)
    return None if ok else f"File content does not match the .{ext} extension."


async def _read_bounded(upload: UploadFile) -> bytes:
    if upload.size is not None and upload.size > MAX_UPLOAD_BYTES:
        raise OverflowError
    return await upload.read(MAX_UPLOAD_BYTES + 1)


async def _bounded_body(request: Request, limit: int) -> AsyncIterator[bytes]:
    size = 0
    stream = request.stream()
    while True:
        try:
            part = await asyncio.wait_for(anext(stream), timeout=120)
        except StopAsyncIteration:
            return
        size += len(part)
        if size > limit:
            raise OverflowError
        yield part


async def _read_json_body(request: Request) -> Any:
    chunks = [part async for part in _bounded_body(request, MAX_JSON_REQUEST_BYTES)]
    try:
        return json.loads(b"".join(chunks))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid JSON body") from exc


def _storage_dir() -> Path:
    return local_storage_dir()


def _local_path(file_key: str) -> Path:
    root = _storage_dir()
    path = (root / file_key.lstrip("/")).resolve()
    if path != root and root not in path.parents:
        raise ValueError("Invalid storage key")
    return path


def _r2_client():
    settings = get_settings()
    if not settings.r2_account_id or not settings.r2_access_key_id or not settings.r2_secret_access_key:
        return None
    if settings.r2_access_key_id.startswith(("dummy", "your_")):
        return None
    import boto3
    return boto3.client(
        "s3", endpoint_url=f"https://{settings.r2_account_id}.r2.cloudflarestorage.com",
        aws_access_key_id=settings.r2_access_key_id,
        aws_secret_access_key=settings.r2_secret_access_key,
        region_name="auto",
    )


async def _store_file(filename: str, data: bytes, mime_type: str) -> tuple[str, str, str | None]:
    settings = get_settings()
    safe_name = re.sub(r"[^a-zA-Z0-9._-]", "_", filename)
    file_key = f"course_materials/{int(datetime.now().timestamp() * 1000)}_{uuid.uuid4().hex[:8]}_{safe_name}"
    active = (settings.storage_provider or "r2").lower()
    if active not in ("local", "r2"):
        active = "r2"
    if active == "r2":
        client = _r2_client()
        if not client:
            raise RuntimeError("R2 storage is selected but its credentials are not configured")
        await asyncio.to_thread(client.put_object, Bucket=settings.r2_bucket_name, Key=file_key, Body=data, ContentType=mime_type)
        public_domain = os.environ.get("R2_PUBLIC_DOMAIN", "").rstrip("/")
        return "r2", file_key, f"{public_domain}/{file_key}" if public_domain else None
    path = _local_path(file_key)
    path.parent.mkdir(parents=True, exist_ok=True)
    await asyncio.to_thread(path.write_bytes, data)
    return "local", file_key, None


async def _delete_stored_file(file_key: str | None, provider: str | None) -> None:
    if not file_key:
        return
    if provider == "r2":
        client = _r2_client()
        if not client:
            raise RuntimeError("R2 storage is not configured; source file was not deleted")
        settings = get_settings()
        await asyncio.to_thread(client.delete_object, Bucket=settings.r2_bucket_name, Key=file_key.lstrip("/"))
        return
    path = _local_path(file_key)
    if path.is_file():
        await asyncio.to_thread(path.unlink)


async def _audit(user: dict[str, Any], action: str, target_type: str | None = None, details: dict[str, Any] | None = None) -> None:
    try:
        await db.execute(
            "INSERT INTO audit_logs (user_id,user_email,role,action,target_type,details) VALUES (%s,%s,%s,%s,%s,%s::jsonb)",
            (user.get("uid"), user.get("email"), user.get("role"), action, target_type, json.dumps(details or {})),
        )
    except Exception:
        logger.warning("Audit log insert failed for %s", action, exc_info=True)


def _role_allowed(user: dict[str, Any], roles: set[str]) -> bool:
    return user.get("role") == "admin" or user.get("role") in roles


async def _can_access(user: dict[str, Any], document_id: str) -> bool:
    return await can_access_document(user, document_id)


async def _can_manage(user: dict[str, Any], doc: dict[str, Any]) -> bool:
    return await can_manage_document(user, doc)


async def _validate_upload_target(user: dict[str, Any], target: dict[str, Any]) -> tuple[bool, str]:
    return await validate_upload_target(user, target)


async def _read_upload(request: Request) -> tuple[str, str, str, str, str, str, str, bytes, str]:
    content_type = request.headers.get("content-type", "")
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            length = int(content_length)
        except ValueError as exc:
            raise ValueError('Invalid Content-Length') from exc
        max_request = MAX_MULTIPART_BYTES if 'multipart/form-data' in content_type else MAX_JSON_REQUEST_BYTES
        if length > max_request:
            raise OverflowError
    file_name = ""
    title = ""
    stream = semester = section = subject = module = "General"
    mime_type = "text/plain"
    data = b""
    raw_content = ""
    if "multipart/form-data" in content_type:
        parser = MultiPartParser(request.headers, _bounded_body(request, MAX_MULTIPART_BYTES),
                                 max_files=1, max_fields=32, max_part_size=MAX_UPLOAD_BYTES)
        try:
            form = await parser.parse()
        except MultiPartException as exc:
            raise ValueError(exc.message) from exc
        upload = form.get("file")
        file_name = str(form.get("source") or form.get("file_name") or getattr(upload, "filename", None) or "document.txt")
        title = str(form.get("title") or file_name)
        stream = str(form.get("stream") or "General")
        semester = str(form.get("semester") or form.get("sem") or "General")
        section = str(form.get("section") or "General")
        subject = str(form.get("subject") or "General")
        module = str(form.get("module") or "General")
        try:
            if isinstance(upload, UploadFile):
                mime_type = upload.content_type or "application/octet-stream"
                data = await _read_bounded(upload)
            else:
                raw_content = str(form.get("content") or "")
        finally:
            await form.close()
    else:
        body = await _read_json_body(request)
        if not isinstance(body, dict):
            raise ValueError("Invalid request body")
        file_name = str(body.get("source") or body.get("file_name") or "text_input.txt")
        title = str(body.get("title") or file_name)
        stream = str(body.get("stream") or "General")
        semester = str(body.get("semester") or body.get("sem") or "General")
        section = str(body.get("section") or "General")
        subject = str(body.get("subject") or "General")
        module = str(body.get("module") or "General")
        mime_type = str(body.get("mime_type") or "text/plain")
        encoded = body.get("file_data_base64")
        if encoded:
            if not isinstance(encoded, str):
                raise ValueError('Invalid base64 file data')
            if len(encoded) > ((MAX_UPLOAD_BYTES + 2) // 3) * 4:
                raise OverflowError
            try:
                data = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError):
                raise ValueError("Invalid base64 file data")
        else:
            raw_content = str(body.get("content") or "")
    if not data and raw_content.strip():
        data = raw_content.encode("utf-8")
        if not file_name.lower().endswith(".txt"):
            file_name = re.sub(r"\s+", "_", (title or "notes").lower()) + ".txt"
        mime_type = "text/plain"
    if not data:
        raise ValueError("File or content text is required")
    if len(data) > MAX_UPLOAD_BYTES:
        raise OverflowError
    return _clean_filename(file_name), title[:255], stream, semester, section, subject, module, data, mime_type


@router.post("/ingest")
async def ingest(request: Request, user: dict = Depends(require_current_user)):
    if not _role_allowed(user, {"faculty", "hod"}):
        return _err("Permission denied. Faculty/Admin role required.", 403)
    try:
        file_name, title, stream, semester, section, subject, module, data, mime_type = await _read_upload(request)
    except OverflowError:
        return _err('File too large. Maximum upload size is 512 MiB.', 413)
    except TimeoutError:
        return _err('Upload timed out waiting for file data.', 408)
    except ValueError as exc:
        return _err(str(exc), 400)
    if user.get("scope") == "dashboard":
        allowed, detail = await _validate_upload_target(user, {"stream": stream, "semester": semester, "section": section, "subject": subject})
        if not allowed:
            return _err(detail, 403)
    content_error = _content_error(file_name, data)
    if content_error:
        return _err(content_error, 415)
    try:
        provider, file_key, preview_url = await _store_file(file_name, data, mime_type or mimetypes.guess_type(file_name)[0] or "application/octet-stream")
        async with db.transaction() as cur:
            await cur.execute("""INSERT INTO documents
              (title,file_name,mime_type,file_size_bytes,storage_provider,file_key,preview_url,
               stream,semester,section,subject,module,uploaded_by,uploader_email,status,processing_progress,processing_stage,total_chunks)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'processing',10,'queued',0)
              RETURNING id,title,file_name,status,processing_progress,preview_url""",
              (title,file_name,mime_type,len(data),provider,file_key,preview_url,stream,semester,section,subject,module,user.get("uid"),user.get("email")))
            document = await cur.fetchone()
            await cur.execute("INSERT INTO ingestion_jobs (document_id,status) VALUES (%s,'pending')", (document["id"],))
        await _audit(user, "document.ingest.enqueued", "document", {"docId": str(document["id"]), "title": title, "stream": stream, "semester": semester, "section": section, "subject": subject})
        return JSONResponse({"document_id": str(document["id"]), "title": document["title"], "status": "processing", "processing_progress": 10, "processing_stage": "queued",
                             "message": "Document uploaded. Extraction, OCR & indexing will be processed by the ingestion worker shortly.",
                             "preview_url": document.get("preview_url")}, status_code=202)
    except Exception as exc:
        logger.exception("Ingest endpoint failed")
        # Remove the stored object if DB creation failed, using its actual provider.
        if "file_key" in locals():
            try:
                await _delete_stored_file(file_key, provider)
            except Exception:
                logger.warning("Could not remove orphan upload", exc_info=True)
        return _err(str(exc) or "Ingestion failed", 500)


@router.get("/admin/jobs")
async def list_jobs(request: Request, user: dict = Depends(require_current_user)):
    if not _role_allowed(user, {"hod"}):
        return _err("Access denied", 403)
    status_filter = request.query_params.get("status")
    if status_filter == "all":
        status_filter = None
    rows = await db.query("""SELECT j.id,j.document_id,j.status,j.attempts,j.max_attempts,j.error,j.locked_at,j.created_at,j.updated_at,
       d.title,d.file_name,d.stream,d.semester,d.section,d.subject,d.processing_stage,d.processing_progress,d.status AS document_status
       FROM ingestion_jobs j JOIN documents d ON d.id=j.document_id
       WHERE (%s::text IS NULL OR j.status=%s::text) ORDER BY j.updated_at DESC LIMIT 200""", (status_filter,status_filter))
    jobs = [{k: _json_value(v) for k, v in row.items()} for row in rows]
    return {"jobs": jobs, "total": len(jobs)}


@router.post("/admin/jobs/retry-failed")
async def retry_failed(user: dict = Depends(require_current_user)):
    if not _role_allowed(user, {"hod"}):
        return _err("Access denied", 403)
    async with db.transaction() as cur:
        await cur.execute("""WITH candidates AS (
            SELECT d.id, j.id AS job_id FROM documents d
            JOIN LATERAL (SELECT id,status,updated_at FROM ingestion_jobs WHERE document_id=d.id
                ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 1) j ON true
            WHERE (j.status='failed' AND NOT EXISTS (SELECT 1 FROM ingestion_jobs a WHERE a.document_id=d.id AND a.status IN ('pending','running')))
               OR (j.status='running' AND j.updated_at < now()-interval '30 minutes')
            ORDER BY d.id FOR UPDATE OF d SKIP LOCKED)
            UPDATE ingestion_jobs j SET status='pending',attempts=0,error=NULL,locked_at=NULL,updated_at=now()
            FROM candidates c WHERE j.id=c.job_id AND (j.status='failed' OR
                (j.status='running' AND j.updated_at < now()-interval '30 minutes')) RETURNING j.id,j.document_id""")
        jobs = await cur.fetchall()
        if jobs:
            await cur.execute("UPDATE documents SET status='processing',processing_stage='queued',processing_progress=10,error_message=NULL WHERE id=ANY(%s::uuid[])", ([j["document_id"] for j in jobs],))
    await _audit(user, "jobs.retry_failed", "ingestion_job", {"requeued": len(jobs)})
    return {"requeued": len(jobs), "message": f"Requeued {len(jobs)} ingestion job(s)."}


@router.post("/documents/{document_id}/reindex")
async def reindex(document_id: str, user: dict = Depends(require_current_user)):
    if not _uuid(document_id):
        return _err("Document not found", 404)
    if not _role_allowed(user, {"hod", "faculty"}):
        return _err("Permission denied", 403)
    rows = await db.query("SELECT id,title,status,uploaded_by,stream FROM documents WHERE id=%s", (document_id,))
    if not rows:
        return _err("Document not found", 404)
    doc = rows[0]
    if not await _can_manage(user, doc):
        return _err("You can only re-index documents you uploaded or manage.", 403)
    async with db.transaction() as cur:
        await cur.execute('SELECT stream FROM documents WHERE id=%s FOR UPDATE', (document_id,))
        locked = await cur.fetchone()
        if not locked:
            return _err('Document not found', 404)
        if locked['stream'] != doc['stream']:
            return _err('Document scope changed. Refresh and try again.', 409)
        await cur.execute("SELECT id FROM ingestion_jobs WHERE document_id=%s AND status IN ('pending','running')", (document_id,))
        if await cur.fetchone():
            return _err('Document is already being processed.', 409)
        await cur.execute("""UPDATE ingestion_jobs SET status='pending',attempts=0,error=NULL,locked_at=NULL,updated_at=NOW()
          WHERE id=(SELECT id FROM ingestion_jobs WHERE document_id=%s ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 1) RETURNING id""", (document_id,))
        if not await cur.fetchone():
            await cur.execute("INSERT INTO ingestion_jobs(document_id,status) VALUES(%s,'pending')", (document_id,))
        await cur.execute("UPDATE documents SET status='processing',processing_stage='queued',processing_progress=10,error_message=NULL WHERE id=%s", (document_id,))
    await _audit(user, "document.reindex", "document", {"document_id": document_id, "title": doc["title"], "previous_status": doc.get("status")})
    return {"message": f'Re-indexing queued for "{doc["title"]}". The worker will pick it up shortly.', "document_id": document_id, "status": "processing"}


async def _get_document(document_id: str):
    if not _uuid(document_id):
        return None
    rows = await db.query("SELECT * FROM documents WHERE id=%s", (document_id,))
    return rows[0] if rows else None


async def _check_read_access(user: dict[str, Any], document_id: str) -> bool:
    if user.get("scope") == "student" or user.get("role") == "student":
        return await _can_access(user, document_id)
    if user.get("scope") == "dashboard" and user.get("role") != "admin":
        return await _can_access(user, document_id)
    return True


@router.get("/documents/{document_id}/chapters")
async def document_chapters(document_id: str, user: dict = Depends(require_current_user)):
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    rows = await db.query(
        """SELECT dc.id, dc.chapter_index, dc.title, dc.start_page, dc.end_page,
                  dc.detection_method,
                  COUNT(c.id)::int AS chunk_count
           FROM document_chapters dc
           LEFT JOIN document_chunks c ON c.chapter_id = dc.id
           WHERE dc.document_id = %s
           GROUP BY dc.id
           ORDER BY dc.chapter_index ASC;""",
        (document_id,),
    )
    return {"document_id": document_id, "chapters": rows, "total": len(rows)}


@router.get("/documents/{document_id}/status")
async def document_status(document_id: str, user: dict = Depends(require_current_user)):
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    return {"document_id": str(doc["id"]), "title": doc.get("title"), "file_name": doc.get("file_name"), "mime_type": doc.get("mime_type"),
            "status": doc.get("status") or "ready", "processing_progress": doc.get("processing_progress") or 0,
            "processing_stage": doc.get("processing_stage"),
            "total_chunks": doc.get("total_chunks") or 0, "error_message": doc.get("error_message"), "created_at": _json_value(doc.get("created_at"))}


@router.get("/documents/{document_id}/progress/stream")
async def document_progress(request: Request, document_id: str, user: dict = Depends(require_current_user)):
    if user.get("scope") == "student" or user.get("role") == "student":
        return _err("Forbidden", 403)
    if not _uuid(document_id):
        return _err("Access denied for this material.", 403)
    if user.get("scope") == "dashboard" and user.get("role") != "admin" and not await _can_access(user, document_id):
        return _err("Access denied for this material.", 403)

    async def events() -> AsyncIterator[str]:
        started = asyncio.get_running_loop().time()
        yield "data: {\"open\":true}\n\n"
        while asyncio.get_running_loop().time() - started < 600:
            if await request.is_disconnected():
                return
            try:
                rows = await db.query("""SELECT d.status,d.processing_stage,d.processing_progress,d.total_chunks,d.error_message,j.status AS job_status
                    FROM documents d LEFT JOIN LATERAL (SELECT status FROM ingestion_jobs WHERE document_id=d.id ORDER BY created_at DESC NULLS LAST,id DESC LIMIT 1) j ON TRUE
                    WHERE d.id=%s""", (document_id,))
                if not rows:
                    yield "data: " + json.dumps({"final": True, "status": "deleted", "error": "Document not found"}) + "\n\n"
                    return
                item = dict(rows[0])
                final = item.get("status") in ("ready", "failed")
                item["final"] = final
                yield "data: " + json.dumps(item, default=_json_value) + "\n\n"
                if final:
                    return
            except Exception as exc:
                yield "data: " + json.dumps({"error": str(exc)}) + "\n\n"
                return
            await asyncio.sleep(1.5)

    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no"})


async def _document_content_rows(document_id: str):
    return await db.query("SELECT id,chunk_index,raw_content,page_start,page_end,paragraph_id,chunk_type,char_start,char_end,file_name FROM document_chunks WHERE document_id=%s ORDER BY chunk_index ASC", (document_id,))


@router.get("/documents/{document_id}/content")
async def document_content(document_id: str, user: dict = Depends(require_current_user)):
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    chunks = await _document_content_rows(document_id)
    return {"document_id": document_id, "title": doc.get("title"), "file_name": doc.get("file_name"), "total_chunks": len(chunks),
            "content": "\n\n".join(c.get("raw_content") or "" for c in chunks), "chunks": chunks}


@router.get("/documents/{document_id}/concepts")
async def document_concepts(document_id: str, user: dict = Depends(require_current_user)):
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    rows = await db.query("SELECT term,definition,page FROM document_concepts WHERE document_id=%s ORDER BY page ASC NULLS LAST,term ASC", (document_id,))
    return {"concepts": rows, "total": len(rows)}


@router.get("/documents/{document_id}/chunks/{chunk_id}")
async def get_chunk(document_id: str, chunk_id: str, user: dict = Depends(require_current_user)):
    if not _uuid(document_id) or not _uuid(chunk_id):
        return _err("Chunk not found", 404)
    rows = await db.query("""SELECT c.id,c.document_id,c.chunk_index,c.total_chunks,c.raw_content,c.page_start,c.page_end,c.paragraph_id,c.chunk_type,c.char_start,c.char_end,
      c.file_name,c.title,c.stream,c.semester,c.section,c.subject,c.module,d.storage_provider,d.file_key,d.preview_url,d.mime_type
      FROM document_chunks c JOIN documents d ON d.id=c.document_id WHERE c.id=%s AND c.document_id=%s""", (chunk_id, document_id))
    if not rows:
        return _err("Chunk not found", 404)
    row = rows[0]
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    preview_url = row.get("preview_url") or ""
    if row.get("storage_provider") == "local" and row.get("file_key"):
        preview_url = f"/api/v1/documents/{document_id}/file"
    elif row.get("storage_provider") == "r2" and row.get("file_key"):
        domain = os.environ.get("R2_PUBLIC_DOMAIN", "").rstrip("/")
        if domain:
            preview_url = f"{domain}/{row['file_key']}"
        else:
            try:
                client = _r2_client()
                if client:
                    settings = get_settings()
                    preview_url = await asyncio.to_thread(client.generate_presigned_url, "get_object", Params={"Bucket": settings.r2_bucket_name, "Key": row["file_key"]}, ExpiresIn=3600)
            except Exception:
                logger.warning("Could not create R2 preview URL", exc_info=True)
    chunk = {key: row.get(key) for key in ("id", "document_id", "chunk_index", "total_chunks", "raw_content", "page_start", "page_end", "paragraph_id", "chunk_type", "char_start", "char_end", "file_name", "title", "subject", "module")}
    chunk["id"] = str(chunk["id"])
    chunk["document_id"] = str(chunk["document_id"])
    return {"chunk": chunk, "document": {"document_id": document_id, "title": row.get("title"), "file_name": row.get("file_name"), "mime_type": row.get("mime_type")}, "preview_url": preview_url}


@router.get("/documents/{document_id}/chunks/{chunk_id}/context")
async def chunk_context(document_id: str, chunk_id: str, user: dict = Depends(require_current_user)):
    if not _uuid(document_id) or not _uuid(chunk_id):
        return _err("Chunk not found", 404)
    rows = await db.query("""SELECT c.id,c.document_id,c.chunk_index,c.page_start,c.file_name,d.stream,d.semester,d.section
      FROM document_chunks c JOIN documents d ON d.id=c.document_id WHERE c.id=%s AND c.document_id=%s""", (chunk_id, document_id))
    if not rows:
        return _err("Chunk not found", 404)
    focus = rows[0]
    if not await _check_read_access(user, document_id):
        return _err("Access denied for this material.", 403)
    chunks = await db.query("""SELECT id,chunk_index,raw_content,page_start,paragraph_id,chunk_type FROM document_chunks
      WHERE document_id=%s AND chunk_index BETWEEN GREATEST(0,%s::int-2) AND %s::int+2 ORDER BY chunk_index ASC""", (document_id, focus["chunk_index"], focus["chunk_index"]))
    return {"focus_chunk_id": chunk_id, "page": focus.get("page_start"), "file_name": focus.get("file_name"),
            "chunks": [{**c, "id": str(c["id"]), "is_focus": str(c["id"]) == str(chunk_id)} for c in chunks]}


@router.delete("/documents/{document_id}")
async def delete_document(document_id: str, user: dict = Depends(require_current_user)):
    if not _role_allowed(user, {"hod", "faculty"}):
        return _err("Permission denied", 403)
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _can_manage(user, doc):
        return _err("You can only delete documents you uploaded or manage.", 403)
    try:
        async with db.transaction() as cur:
            # Same parent-first lock as a worker checkpoint/commit. A failed
            # storage deletion rolls back the cascade and can be retried.
            await cur.execute('DELETE FROM documents WHERE id=%s AND stream IS NOT DISTINCT FROM %s RETURNING file_key,storage_provider',
                              (document_id, doc.get('stream')))
            deleted = await cur.fetchone()
            if not deleted:
                return _err('Document was removed or its scope changed. Refresh and try again.', 409)
            await _delete_stored_file(deleted['file_key'], deleted['storage_provider'] or 'r2')
    except Exception as exc:
        logger.exception("Document source deletion failed")
        return _err(str(exc), 502)
    await _audit(user, "document.delete", "document", {"document_id": document_id, "title": doc.get("title"), "file_name": doc.get("file_name"), "provider": doc.get("storage_provider") or "r2"})
    return {"message": f'Document "{doc.get("title")}" deleted successfully', "document_id": document_id}


@router.patch("/documents/{document_id}")
async def update_document(document_id: str, request: Request, user: dict = Depends(require_current_user)):
    if not _role_allowed(user, {"hod", "faculty"}):
        return _err("Permission denied", 403)
    doc = await _get_document(document_id)
    if not doc:
        return _err("Document not found", 404)
    if not await _can_manage(user, doc):
        return _err("You can only edit documents you uploaded or manage.", 403)
    try:
        body = await request.json()
    except Exception:
        return _err("Invalid JSON body", 400)
    if not isinstance(body, dict):
        return _err("Invalid JSON body", 400)
    fields = ("title", "subject", "module", "stream", "semester", "section")
    updates = {k: body[k] for k in fields if k in body}
    if not updates:
        return _err("No update fields provided", 400)
    if any(not isinstance(v, str) or len(v) > 255 for v in updates.values()):
        return _err("Metadata values must be strings of at most 255 characters", 400)
    if any(k in updates for k in ("stream", "semester", "section", "subject")) and user.get("role") != "admin":
        target = {k: updates.get(k, doc.get(k)) for k in ("stream", "semester", "section", "subject")}
        allowed, detail = await _validate_upload_target(user, target)
        if not allowed:
            return _err(detail, 403)
    columns = list(updates)
    assignments = ",".join(f"{col}=%s" for col in columns)
    vals = [updates[col] for col in columns]
    async with db.transaction() as cur:
        await cur.execute(f"UPDATE documents SET {assignments} WHERE id=%s RETURNING *", (*vals, document_id))
        updated = await cur.fetchone()
        await cur.execute(f"UPDATE document_chunks SET {assignments} WHERE document_id=%s", (*vals, document_id))
    await _audit(user, "document.update", "document", {"document_id": document_id, "updated_fields": list(body)})
    updated = {k: _json_value(v) for k, v in updated.items()}
    return {"message": "Document metadata updated successfully", "document": updated}
