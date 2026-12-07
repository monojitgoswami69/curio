"""JWT cookie and bearer authentication compatible with Curio's Next.js auth."""
from __future__ import annotations

import logging
import base64
import hashlib
import hmac
import json
import time
from typing import Any, Optional

from fastapi import HTTPException, Request, status

from ..db import query
from .settings import get_settings

logger = logging.getLogger(__name__)
STUDENT_COOKIE_NAME = "siksha_student_session"
ADMIN_COOKIE_NAME = "siksha_admin_session"


def _decode_segment(segment: str) -> bytes:
    return base64.urlsafe_b64decode(segment + "=" * (-len(segment) % 4))


async def verify_access_token(token: str) -> Optional[dict[str, Any]]:
    """Verify the same HS256 JWT format issued by the existing web app."""
    secret = get_settings().jwt_secret
    if not secret:
        return None
    try:
        encoded_header, encoded_payload, encoded_signature = token.split(".")
        header = json.loads(_decode_segment(encoded_header))
        if header.get("alg") != "HS256":
            return None
        signed = f"{encoded_header}.{encoded_payload}".encode("ascii")
        expected = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _decode_segment(encoded_signature)):
            return None
        claims = json.loads(_decode_segment(encoded_payload))
        now = time.time()
        if "exp" in claims and now >= float(claims["exp"]):
            return None
        if "nbf" in claims and now < float(claims["nbf"]):
            return None
        if not isinstance(claims.get("uid"), str) or not isinstance(claims.get("scope"), str):
            return None
        return claims
    except (ValueError, TypeError, KeyError, UnicodeDecodeError, json.JSONDecodeError):
        return None


async def check_token_version(user: dict[str, Any]) -> bool:
    """Fail closed unless tokenVersion equals the user's DB token_version."""
    scope = user.get("scope")
    if scope not in ("student", "dashboard") or not user.get("uid"):
        return False
    table = "dashboard_users" if scope == "dashboard" else "student_users"
    try:
        rows = await query(f"SELECT token_version FROM {table} WHERE id = %s;", (user["uid"],))
        if not rows:
            return False
        current = rows[0].get("token_version") or 0
        version = user.get("tokenVersion") or 0
        return version == current
    except Exception:
        logger.exception("Token version lookup failed")
        return False


async def _valid_token(token: Optional[str]) -> Optional[dict[str, Any]]:
    if not token:
        return None
    user = await verify_access_token(token)
    if user and await check_token_version(user):
        return user
    return None


async def get_auth_user(request: Request) -> Optional[dict[str, Any]]:
    """Resolve cookie then bearer credentials with the web app's scope rules."""
    path = request.url.path
    search_scope = request.query_params.get("scope")
    is_admin_route = (
        search_scope in ("admin", "dashboard")
        or "/admin" in path
        or "/dashboard" in path
    )

    if search_scope == "student":
        student = await _valid_token(request.cookies.get(STUDENT_COOKIE_NAME))
        if student and student.get("scope") != "dashboard":
            return student
    elif is_admin_route:
        admin = await _valid_token(request.cookies.get(ADMIN_COOKIE_NAME))
        if admin and admin.get("scope") == "dashboard":
            return admin
        if not search_scope:
            student = await _valid_token(request.cookies.get(STUDENT_COOKIE_NAME))
            if student:
                return student
    else:
        student = await _valid_token(request.cookies.get(STUDENT_COOKIE_NAME))
        if student:
            return student
        admin = await _valid_token(request.cookies.get(ADMIN_COOKIE_NAME))
        if admin:
            return admin

    authorization = request.headers.get("authorization", "")
    if authorization.startswith("Bearer "):
        return await _valid_token(authorization[len("Bearer "):].strip())
    return None


async def require_current_user(request: Request) -> dict[str, Any]:
    user = await get_auth_user(request)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    return user


async def get_current_user(request: Request) -> dict[str, Any]:
    """FastAPI dependency returning the verified JWT claims dictionary."""
    return await require_current_user(request)


def require_role(user: Optional[dict[str, Any]], allowed_roles: list[str]) -> bool:
    return bool(user and (user.get("role") == "admin" or user.get("role") in allowed_roles))
