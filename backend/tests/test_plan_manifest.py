"""Exercise the native inventory against real plan writes, pinned downloads and blob loss."""

import hashlib
from datetime import datetime
from pathlib import Path

from app import storage
from app.models import ObjectSite, PlanRevision, ReferenceDataset
from app.plan_manifest import plan_path
from app.plans import store_plan

URL = "/api/reference/plans/manifest"


def test_safe_path():
    path = plan_path(None, '.. /\\:*?"<>| ', ".. Übersicht . ", set())
    assert path == "_________/Übersicht.pdf"
    assert plan_path(None, ".", ".", set()) == "_/_.pdf"
    assert plan_path(None, "cOn.txt", "nUl", set()) == "_cOn.txt/_nUl.pdf"
    assert plan_path(None, "LPT9", "COM1.sheet", set()) == "_LPT9/_COM1.sheet.pdf"
    assert plan_path(None, "NUL" + " " * 120 + "abc", "Plan", set()) == "_NUL/Plan.pdf"
    path = plan_path("ä" * 200, "Ort", "📋" * 200, set())
    duplicate = plan_path("ä" * 200, "Ort", "📋" * 200, {path.casefold()})
    assert duplicate.endswith(" (2).pdf")
    assert all(len(s) <= 120 and len(s.encode()) <= 255 for s in duplicate.split("/"))
    assert plan_path(None, "Ort", "A", {"ort/a.pdf", "ort/a (2).pdf"}) == "Ort/A (3).pdf"


async def test_inventory_across_replacement(client, db_session, viewer, monkeypatch, tmp_path):
    assert (await client.get(URL)).status_code == 401
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk", address="Weg 1")
    db_session.add(obj)
    await db_session.flush()
    first = await store_plan(db_session, obj, "modul1", b"first", title="Plan")
    await store_plan(db_session, obj, "modul2", b"second", title="Plan")
    legacy = await db_session.get(PlanRevision, (first.id, 1))
    legacy.content_digest = None
    db_session.add(ReferenceDataset(id="missing", module="modul3", object_id=obj.id, kind="pdf"))
    await db_session.commit()

    assert (await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})).is_success
    response = await client.get(URL)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert datetime.fromisoformat(body["generated_at"]).utcoffset().total_seconds() == 0
    assert (body["count"], body["total_bytes"]) == (2, 11)
    duplicate, original = body["plans"]
    assert [duplicate["path"], original["path"]] == ["Weg 1 - Werk/Plan (2).pdf", "Weg 1 - Werk/Plan.pdf"]
    assert original["sha256"] is None
    assert (await client.get(original["url"])).content == b"first"

    await store_plan(db_session, obj, "modul1", b"replacement")
    await db_session.commit()
    updated = (await client.get(URL)).json()["plans"][1]
    assert updated["module"] == "modul1"
    assert updated["version"] == 2
    assert updated["sha256"] == hashlib.sha256(b"replacement").hexdigest()
    assert updated["size_bytes"] == len(b"replacement")
    assert (await client.get(updated["url"])).content == b"replacement"
    assert (await client.get(original["url"])).content == b"first"

    Path(storage.local_path(first.storage_key)).unlink()
    assert (await client.get(URL)).status_code == 503


async def test_legacy_keys_and_missing_current_revision(client, admin_login, db_session, monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk")
    db_session.add(obj)
    await db_session.flush()
    ds = await store_plan(db_session, obj, "Übersicht 1", b"PDF")
    ds.object_id = None
    ds.module = None
    db_session.add(ReferenceDataset(id="handbook", kind="pdf", storage_key="reference/book"))
    await db_session.flush()
    db_session.add(PlanRevision(dataset_id="handbook", version=1, storage_key="reference/book"))
    await db_session.commit()

    await admin_login(client)
    response = await client.get(URL)
    assert response.status_code == 200
    (plan,) = response.json()["plans"]
    assert (plan["object_id"], plan["module"]) == (str(obj.id), "Übersicht 1")

    ds.current_version += 1
    await db_session.commit()
    assert (await client.get(URL)).status_code == 503
    assert f"{ds.id} version 2" in caplog.text
