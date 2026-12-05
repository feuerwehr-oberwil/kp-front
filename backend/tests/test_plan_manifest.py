"""Exercise the native inventory against real plan writes, current downloads and blob loss."""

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


def test_reserves_backup_suffix_after_sanitizing_and_truncating():
    assert plan_path(None, "Ort", "A (aLt). ", set()) == "Ort/A (aLt)_.pdf"
    title = "A" * 110 + " (alt)truncated"
    filename = plan_path(None, "Ort", title, set()).split("/")[1]
    assert filename.endswith("_.pdf")
    assert len(filename) <= 120


async def test_inventory_across_replacement(client, db_session, viewer, monkeypatch, tmp_path, caplog):
    assert (await client.get(URL)).status_code == 401
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk", address="Weg 1")
    db_session.add(obj)
    await db_session.flush()
    first = await store_plan(db_session, obj, "modul1", b"first", title="Plan")
    await store_plan(db_session, obj, "modul2", b"second", title="Plan")
    legacy = await db_session.get(PlanRevision, (first.id, 1))
    legacy.content_digest = None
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

    await store_plan(db_session, obj, "modul1", b"newer")
    await db_session.commit()
    updated = (await client.get(URL)).json()["plans"][1]
    assert updated["module"] == "modul1"
    assert updated["version"] == 2
    assert updated["sha256"] == hashlib.sha256(b"newer").hexdigest()
    assert updated["size_bytes"] == len(b"newer")
    download = await client.get(original["url"])
    assert download.content == b"newer"
    assert updated["url"] == original["url"]
    assert original["version"] == 1
    assert download.headers["X-Plan-Version"] == str(updated["version"])

    Path(storage.local_path(first.storage_key)).unlink()
    assert (await client.get(URL)).status_code == 503
    assert first.id in caplog.text


async def test_colon_upload_and_legacy_identity(client, admin_login, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk")
    db_session.add(obj)
    await db_session.flush()
    await db_session.commit()
    await admin_login(client)
    pdf = b"%PDF-1.4 plan"
    upload = await client.put(
        f"/api/objects/{obj.id}/plans/Plan:West", files={"file": ("west.pdf", pdf, "application/pdf")}
    )
    assert upload.status_code == 200
    (plan,) = (await client.get(URL)).json()["plans"]
    assert plan["module"] == "Plan:West"
    assert (await client.get(plan["url"])).content == pdf

    ds = await db_session.get(ReferenceDataset, upload.json()["id"])
    ds.object_id = None
    ds.module = None
    db_session.add(ReferenceDataset(id="handbook", kind="pdf", storage_key="reference/book"))
    await db_session.flush()
    db_session.add(PlanRevision(dataset_id="handbook", version=1, storage_key="reference/book"))
    await db_session.commit()

    response = await client.get(URL)
    assert response.status_code == 200
    (plan,) = response.json()["plans"]
    assert (plan["object_id"], plan["module"]) == (str(obj.id), "Plan:West")

    ds.current_version += 1
    await db_session.commit()
    (plan,) = (await client.get(URL)).json()["plans"]
    assert (plan["version"], plan["sha256"], plan["size_bytes"]) == (2, None, len(pdf))
    assert (await client.get(plan["url"])).content == pdf


async def test_dataset_columns_take_precedence(client, admin_login, db_session, monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk")
    db_session.add(obj)
    await db_session.flush()
    ds = ReferenceDataset(id="old-id", kind="pdf", object_id=obj.id, module="EG", storage_key="current")
    db_session.add(ds)
    await db_session.flush()
    db_session.add(PlanRevision(dataset_id=ds.id, version=1, storage_key="old", content_digest="a" * 64))
    (tmp_path / "current").write_bytes(b"current")
    await db_session.commit()
    await admin_login(client)
    (plan,) = (await client.get(URL)).json()["plans"]
    assert (plan["module"], plan["sha256"], plan["size_bytes"]) == ("EG", None, 7)
    assert (await client.get(plan["url"])).content == b"current"

    ds.module = None
    await db_session.commit()
    assert (await client.get(URL)).status_code == 503
    assert ds.id in caplog.text


async def test_plan_lookalikes_and_reused_slots(client, admin_login, db_session, monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    obj = ObjectSite(name="Werk")
    db_session.add(obj)
    await db_session.flush()
    # a standalone PDF under a plan-like id is no object plan: out of scope, not a 503 for everyone
    db_session.add(ReferenceDataset(id="plan:muster:modul1", kind="pdf", storage_key="muster"))
    # a slot that once held JSON becomes a listed PDF again when a plan is stored into it
    db_session.add(ReferenceDataset(id=f"plan:{obj.id}:modul1", kind="geojson", storage_key="old"))
    await db_session.flush()
    await store_plan(db_session, obj, "modul1", b"%PDF plan")
    await db_session.commit()
    await admin_login(client)
    response = await client.get(URL)
    assert response.status_code == 200
    assert [p["dataset_id"] for p in response.json()["plans"]] == [f"plan:{obj.id}:modul1"]
