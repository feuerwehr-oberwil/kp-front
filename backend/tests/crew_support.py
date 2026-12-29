"""Shared helpers for the crew tests (test_crew_*.py): an invented station and its phones."""

import base64
import hashlib
import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, select

from app import credentials as creds
from app.crew import snapshots
from app.crew.auth import mint_invite
from app.crew.schemas import Release
from app.main import app
from app.models import DeploymentConfig, Personnel, PersonnelExternalIdentity

FIXTURES = Path(__file__).parent / "fixtures" / "crew"
PROVIDER = "musterdorf"
SENDER_KEY = "sender-key-0123456789-abcdefghijk"  # gitleaks:allow
PAYLOAD_KEY = base64.b64encode(bytes(range(32))).decode()
GOOD_CHECKS = {"notifications": True, "loud": True, "battery": True, "location": None}


async def switch_on(db, **section: Any) -> None:
    row = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    doc = {"crew": {"enabled": True, **section}}
    if row is None:
        db.add(DeploymentConfig(id=1, config_json=doc))
    else:
        row.config_json = {**(row.config_json or {}), **doc}
    await db.commit()


async def set_key(db, name: str = "crew_sender_key", value: str = SENDER_KEY) -> None:
    await creds.set_value(db, name, value, actor_id=None)
    await db.commit()


@contextmanager
def statements(engine) -> Iterator[list[str]]:
    """What reaches the database meanwhile."""
    seen: list[str] = []

    def _note(_conn, _cursor, statement, *_rest) -> None:
        seen.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", _note)
    try:
        yield seen
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _note)


def bearer(key: str = SENDER_KEY) -> dict[str, str]:
    return {"Authorization": f"Bearer {key}"}


async def person(db, name: str, external_id: str, **identities: str) -> Personnel:
    row = Personnel(display_name=name, is_active=True)
    db.add(row)
    await db.flush()
    for provider, ext in {PROVIDER: external_id, **identities}.items():
        db.add(PersonnelExternalIdentity(personnel_id=row.id, provider=provider, external_id=ext))
    await db.commit()
    return row


def phone() -> AsyncClient:
    """A browser of its own. Needs the ``client`` fixture, which points the app at the test database."""
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def sign_in(db, who: Personnel) -> AsyncClient:
    secret = (await mint_invite(db, who.id)).secret
    await db.commit()
    c = phone()
    r = await c.post("/api/crew/session", json={"invite": secret})
    assert r.status_code == 204, r.text
    return c


def device(**over: Any) -> dict[str, Any]:
    return {
        "platform": "android",
        "push_token": f"token-{uuid.uuid4().hex}",
        "payload_key": PAYLOAD_KEY,
        "app_version": "1.1.0",
        "checks": GOOD_CHECKS,
        **over,
    }


def group(key: str, *members: str, kind: str = "alarm", codes: list[str] | None = None) -> dict[str, Any]:
    return {"key": key, "name": f"Gruppe {key}", "codes": codes or [], "kind": kind, "members": list(members)}


def publish(folder: Path, *, at: datetime | None = None, schemas: dict[str, str] | None = None, **kinds: Any) -> str:
    """Write a station folder: ``groups=[…]``, ``contacts=[…]``, ``agenda=[…]`` or raw bytes. Returns the index path."""
    stamp = (at or datetime.now(UTC)).isoformat()
    files = []
    for kind, content in kinds.items():
        raw = content
        if not isinstance(content, bytes):
            field = {"groups": "groups", "contacts": "people", "agenda": "events"}[kind]
            envelope = {"schema": f"{kind}-snapshot/1", "generated_at": stamp, "provider": PROVIDER}
            raw = json.dumps({**envelope, "complete": True, "count": len(content), field: content}).encode()
        (folder / f"{kind}.json").write_bytes(raw)
        files.append(
            {
                "kind": kind,
                "path": f"{kind}.json",
                "schema": (schemas or {}).get(kind, f"{kind}-snapshot/1"),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        )
    index = {"schema": "station-index/1", "generated_at": stamp, "provider": PROVIDER, "files": files}
    (folder / "index.json").write_text(json.dumps(index))
    return str(folder / "index.json")


def invitation(who: Personnel | None = None, **over: Any) -> dict[str, Any]:
    """The body of one click on «Einladen»: one person, or everybody without a phone."""
    target = {"person_id": str(who.id)} if who else {"all_without_phone": True}
    return {"operation_id": str(uuid.uuid4()), **target, **over}


async def read_released(db) -> dict[str, Any]:
    """Read the station's files as an admin who releases each one that is held."""
    detail = await snapshots.run(db)
    for kind, seen in detail.items():
        if seen["state"] == "held":
            detail = await snapshots.run(db, release=Release(kind=kind, sha256=seen["sha256"]))
    return detail
