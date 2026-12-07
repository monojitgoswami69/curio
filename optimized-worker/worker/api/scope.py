"""Shared dashboard-grant resolution and document authorization rules."""
from __future__ import annotations

from typing import Any

from .. import db


async def get_dashboard_grants(uid: str) -> tuple[list[str], list[dict[str, Any]]]:
    """Return current HOD streams and faculty assignments.

    Older dashboard accounts predate those grant tables and store one stream
    directly on ``dashboard_users``. Use it only when neither modern table has
    a grant, so an intentional modern assignment is never widened.
    """
    hod_rows = await db.query("SELECT stream FROM hod_streams WHERE user_id=%s", (uid,))
    assignments = await db.query(
        "SELECT stream,semester,section,subject FROM faculty_assignments WHERE user_id=%s",
        (uid,),
    )
    streams = [str(row["stream"]) for row in hod_rows if row.get("stream")]
    if not streams and not assignments:
        legacy = await db.query("SELECT stream FROM dashboard_users WHERE id=%s", (uid,))
        streams = [str(legacy[0]["stream"])] if legacy and legacy[0].get("stream") else []
    return streams, assignments


def _same(value: Any, expected: Any, *, insensitive: bool = False) -> bool:
    if insensitive:
        return str(value or "").casefold() == str(expected or "").casefold()
    return value == expected


def _general(value: Any) -> bool:
    return value is None or value == "General"


async def can_access_document(user: dict[str, Any], document_id: str) -> bool:
    """Apply admin, student-scope, uploader, HOD, and assignment access."""
    if user.get("role") == "admin":
        return True
    rows = await db.query(
        "SELECT id,uploaded_by,stream,semester,section,subject FROM documents WHERE id=%s",
        (document_id,),
    )
    if not rows:
        return False
    doc = rows[0]
    if user.get("scope") == "student" or user.get("role") == "student":
        profiles = await db.query(
            "SELECT stream,sem,section FROM student_users WHERE id=%s LIMIT 1",
            (user.get("uid"),),
        )
        if not profiles:
            return False
        profile = profiles[0]
        return (
            (_general(doc.get("stream")) or _same(doc.get("stream"), profile.get("stream"), insensitive=True))
            and (_general(doc.get("semester")) or str(doc.get("semester")) == str(profile.get("sem")))
            and (_general(doc.get("section")) or _same(doc.get("section"), profile.get("section"), insensitive=True))
        )

    if _general(doc.get("stream")) or str(doc.get("uploaded_by") or "") == str(user.get("uid") or ""):
        return True
    streams, assignments = await get_dashboard_grants(str(user.get("uid") or ""))
    if any(_same(doc.get("stream"), stream, insensitive=True) for stream in streams):
        return True
    for grant in assignments:
        if (
            _same(doc.get("stream"), grant.get("stream"))
            and (doc.get("semester") == grant.get("semester") or _general(doc.get("semester")))
            and (doc.get("section") == grant.get("section") or _general(doc.get("section")))
            and (_same(doc.get("subject"), grant.get("subject"), insensitive=True) or _general(doc.get("subject")))
        ):
            return True
    return False


async def can_manage_document(user: dict[str, Any], document: dict[str, Any]) -> bool:
    """Admins and uploaders manage their document; only HODs manage others."""
    if user.get("role") == "admin":
        return True
    if document.get("uploaded_by") and str(document["uploaded_by"]) == str(user.get("uid") or ""):
        return True
    if user.get("role") != "hod" or not document.get("stream"):
        return False
    streams, _ = await get_dashboard_grants(str(user.get("uid") or ""))
    return any(_same(document["stream"], stream, insensitive=True) for stream in streams)


async def validate_upload_target(
    user: dict[str, Any], target: dict[str, Any]
) -> tuple[bool, str]:
    """Validate an upload/rescope target against modern or legacy grants."""
    if user.get("role") == "admin":
        return True, ""
    stream = target.get("stream")
    if not stream or stream == "General":
        return False, "Please choose a specific stream you teach (General is admin-only)."
    streams, assignments = await get_dashboard_grants(str(user.get("uid") or ""))
    all_streams = streams + [str(row["stream"]) for row in assignments if row.get("stream")]
    if str(stream).casefold() not in {item.casefold() for item in all_streams}:
        return False, f'You are not assigned to the "{stream}" stream.'

    # Actual HOD streams and the legacy single-stream grant retain their
    # historical stream-wide publishing behavior. Faculty assignments remain
    # constrained by semester, section, and subject.
    is_stream_wide = any(str(stream).casefold() == item.casefold() for item in streams)
    if is_stream_wide:
        return True, ""

    selected = [row for row in assignments if str(row.get("stream", "")).casefold() == str(stream).casefold()]
    semester = target.get("semester")
    section = target.get("section")
    subject = target.get("subject")
    if semester and semester != "General" and selected and semester not in {row.get("semester") for row in selected}:
        return False, f"You are not assigned to semester {semester} in stream {stream}."
    selected = [row for row in selected if not semester or semester == "General" or row.get("semester") == semester]
    if section and section != "General" and selected and str(section).casefold() not in {str(row.get("section", "")).casefold() for row in selected}:
        return False, f'You are not assigned to section "{section}" in {stream} sem {semester}.'
    selected = [row for row in selected if not section or section == "General" or str(row.get("section", "")).casefold() == str(section).casefold()]
    if subject and subject != "General" and selected and str(subject).casefold() not in {str(row.get("subject", "")).casefold() for row in selected}:
        return False, f'You are not assigned to teach "{subject}" for this class.'
    return True, ""
