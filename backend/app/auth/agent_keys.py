"""Agent keys – a station's own key per tool that maintains it.

A key is typed where the Adminschlüssel would be (``POST /api/admin/login``) and opens an admin
session that carries its id. ``enforce_agent_scope`` then allows that session the routes below and
nothing else: a route nobody listed is refused, so a new admin route is closed to agents until
somebody decides otherwise.

⚠️ What must stay off the lists: logins, PINs and people, Einsätze, every key that is handed out
(capture, terminal, Atemschutz, statistics), and the agent keys themselves. A key sets credentials
but never reads a secret one (api/credentials never returns it).
"""

import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..agent_context import current_agent
from ..config import settings
from ..database import get_db
from ..models import AgentKey
from .cookies import ADMIN_COOKIE
from .incident_link import _effective_path
from .security import JWTError, admin_token_is_current, decode_token

Scope = Literal["read", "change"]

PREFIX = "kpa_"

_READ = {
    ("GET", "/api/config"),
    ("GET", "/api/config/meta"),
    ("GET", "/api/config/history"),
    ("GET", "/api/config/station-file"),
    ("POST", "/api/config/validate"),  # a dry run, writes nothing
    ("GET", "/api/branding/file/{key:path}"),
    ("GET", "/api/reference"),
    ("GET", "/api/reference/{dataset_id}"),
    ("GET", "/api/reference/plans/manifest"),
    ("GET", "/api/objects"),
    ("GET", "/api/objects/plan-sources"),
    ("GET", "/api/objects/position-search"),
    ("GET", "/api/objects/{object_id}/position/history"),
    ("GET", "/api/system"),
    ("GET", "/api/admin/changes"),
    ("GET", "/api/integrations/credentials"),
    ("GET", "/api/integrations/credentials-audit"),
    ("GET", "/api/sharepoint/status"),
    ("GET", "/api/sharepoint/progress"),
    ("GET", "/api/admin/session"),
    ("POST", "/api/admin/login"),
    ("POST", "/api/admin/logout"),
    ("GET", "/ready"),
}
_CHANGE = {
    ("POST", "/api/admin/changes/{change_id}/undo"),
    ("POST", "/api/system/backup"),
    ("PUT", "/api/config"),
    ("POST", "/api/config/history/{entry_id}/restore"),
    ("POST", "/api/branding/{slot}"),
    ("DELETE", "/api/branding/{slot}"),
    ("PUT", "/api/reference/{dataset_id}"),
    ("DELETE", "/api/reference/{dataset_id}"),
    ("DELETE", "/api/reference/inventory/{vehicle}"),
    ("POST", "/api/reference/tafel/prune"),
    ("POST", "/api/reference/checklists/prune"),
    ("POST", "/api/objects"),
    ("PUT", "/api/objects/{object_id}"),
    ("PUT", "/api/objects/{object_id}/plans/{module}"),
    ("PUT", "/api/objects/{object_id}/position"),
    ("POST", "/api/objects/{object_id}/position/undo"),
    ("PUT", "/api/integrations/credentials/{name}"),
    ("DELETE", "/api/integrations/credentials/{name}"),
    ("POST", "/api/sharepoint/sync"),
    ("POST", "/api/sharepoint/probe"),
}
ALLOWED: dict[str, set[tuple[str, str]]] = {"read": _READ, "change": _READ | _CHANGE}
#: Credentials that decide who may sign in: they are logins, not connections.
_LOGIN_CREDENTIALS = "entra_login_"


def _digest(key: str) -> str:
    # 256 random bits: nothing to stretch, unlike a PIN
    return hashlib.sha256(key.encode()).hexdigest()


async def create(db: AsyncSession, name: str, scope: Scope) -> tuple[AgentKey, str]:
    """A new key and its row. The key itself is shown once and never stored."""
    key = PREFIX + secrets.token_urlsafe(32)
    row = AgentKey(name=name, scope=scope, key_hash=_digest(key))
    db.add(row)
    await db.flush()
    await db.refresh(row)
    return row, key


async def find(db: AsyncSession, key: str) -> AgentKey | None:
    """The live key somebody typed, or None."""
    if not key.startswith(PREFIX):
        return None
    query = select(AgentKey).where(AgentKey.key_hash == _digest(key), AgentKey.revoked_at.is_(None))
    return (await db.execute(query)).scalar_one_or_none()


def _agent_of(request: Request) -> uuid.UUID | None:
    """The key id in the admin session; None for a person's session or none at all."""
    token = request.cookies.get(ADMIN_COOKIE)
    if not (token and settings.admin_secret):
        return None
    try:
        payload = decode_token(token)
        return uuid.UUID(payload["agent"]) if payload.get("agent") and admin_token_is_current(payload) else None
    except (JWTError, ValueError):
        return None


async def enforce_agent_scope(request: Request, db: AsyncSession = Depends(get_db)) -> None:
    """App-level gate beside ``enforce_link_scope``: no-op unless the caller signed in with an
    agent key. Revoking a key ends its open sessions with the next request."""
    current_agent.set(None)
    agent = _agent_of(request)
    if agent is None:
        return
    row = await db.get(AgentKey, agent)
    if row is None or row.revoked_at is not None:
        if _effective_path(request) == "/api/admin/login":
            return  # signing in again, with another key
        raise HTTPException(status_code=401, detail="Dieser Agenten-Schlüssel ist entzogen")
    path = _effective_path(request)
    allowed = (request.method.upper(), path or "") in ALLOWED.get(row.scope, set())
    if allowed and str(request.path_params.get("name", "")).startswith(_LOGIN_CREDENTIALS):
        allowed = False
    if not allowed:
        reason = "nur lesen" if (request.method.upper(), path or "") in _CHANGE else "diese Seite nicht benutzen"
        raise HTTPException(status_code=403, detail=f"Der Agenten-Schlüssel «{row.name}» darf {reason}")
    current_agent.set(row.name)
    now = datetime.now(UTC)
    if row.last_used_at is None or now - row.last_used_at > timedelta(minutes=1):
        row.last_used_at = now
