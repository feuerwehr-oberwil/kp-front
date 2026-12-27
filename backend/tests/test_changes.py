"""«Letzte Änderungen» (app/api/changes): what is listed, and that an undo takes back ONE change."""

import json

import pytest

pytestmark = pytest.mark.asyncio


def _checklist(title: str) -> bytes:
    phases = [{"id": "a", "title": "A", "items": [{"id": "1", "text": "Funk"}]}]
    return json.dumps({"id": "fu", "kind": "action", "title": title, "phases": phases}).encode()


async def _upload(client, title: str) -> None:
    data = {"file": ("f.json", _checklist(title), "application/json")}
    r = await client.put("/api/reference/checklists:fu", files=data, data={"title": title})
    assert r.status_code == 200, r.text


async def _changes(client) -> list[dict]:
    r = await client.get("/api/admin/changes")
    assert r.status_code == 200, r.text
    return r.json()


async def _undo(client, change: dict) -> int:
    return (await client.post(f"/api/admin/changes/{change['id']}/undo")).status_code


@pytest.fixture
async def station(client, admin_login, put_config, db_session):
    """Two separate changes by two hands: the Verwaltung, then an agent."""
    await admin_login(client)
    first = {"doctrine": {"contactIntervalMin": 5, "alarmBar": 100}, "setup": {"acknowledged": ["fleet"]}}
    await put_config(client, first)
    await put_config(client, {**first, "doctrine": {"contactIntervalMin": 4, "alarmBar": 100}})
    key = (await client.post("/api/admin/agent-keys", json={"name": "Agent", "scope": "change"})).json()["key"]
    await client.post("/api/admin/login", json={"secret": key})
    vehicles = {"vehicles": [{"id": "tlf", "label": "TLF"}]}
    r = await put_config(client, {**first, "doctrine": {"contactIntervalMin": 4, "alarmBar": 100}, "fleet": vehicles})
    assert r.status_code == 200, r.text
    await admin_login(client)
    return client


async def test_the_list_says_what_changed_and_who_did_it(station):
    newest, older = await _changes(station)
    assert (newest["by"], newest["agent"], newest["undoable"]) == ("Agent", True, True)
    assert newest["settings"][0]["path"] == "fleet.vehicles"
    assert newest["settings"][0]["added"] == ["«TLF»"]
    [setting] = older["settings"]
    assert (setting["path"], setting["was"], setting["now"]) == ("doctrine.contactIntervalMin", 5, 4)


async def test_undoing_an_older_change_leaves_the_newer_one(station):
    _, older = await _changes(station)
    assert await _undo(station, older) == 204
    config = (await station.get("/api/config")).json()
    assert config["doctrine"]["contactIntervalMin"] == 5
    assert [v["id"] for v in config["fleet"]["vehicles"]] == ["tlf"]
    assert config["setup"]["acknowledged"] == ["fleet"]


async def test_a_change_something_newer_builds_on_cannot_be_undone_alone(station, put_config):
    _, older = await _changes(station)
    config = (await station.get("/api/config")).json()
    await put_config(station, {**config, "doctrine": {**config["doctrine"], "contactIntervalMin": 7}})
    assert await _undo(station, older) == 409


async def test_a_file_comes_back_and_the_undo_can_be_undone(client, admin_login):
    await admin_login(client)
    await _upload(client, "alt")
    await _upload(client, "neu")
    replaced, created = await _changes(client)
    assert (replaced["action"], replaced["title"], replaced["undoable"]) == ("replaced", "neu", True)
    assert created["undoable"] is False  # the replacement is newer

    assert await _undo(client, replaced) == 204
    assert (await client.get("/api/reference/checklists:fu")).json()["title"] == "alt"
    assert await _undo(client, (await _changes(client))[0]) == 204
    assert (await client.get("/api/reference/checklists:fu")).json()["title"] == "neu"


async def test_a_deleted_file_comes_back_under_a_new_version(client, admin_login):
    await admin_login(client)
    await _upload(client, "alt")
    await client.delete("/api/reference/checklists:fu")
    assert (await client.get("/api/reference/checklists:fu")).status_code == 404
    assert await _undo(client, (await _changes(client))[0]) == 204
    [dataset] = [d for d in (await client.get("/api/reference")).json() if d["id"] == "checklists:fu"]
    assert (dataset["title"], dataset["current_version"], dataset["kind"]) == ("alt", 2, "checklists")


async def test_only_the_last_files_are_kept(client, admin_login, db_session):
    from sqlalchemy import select

    from app import storage
    from app.models import ReferenceHistory
    from app.reference_history import KEEP

    await admin_login(client)
    for n in range(KEEP + 3):
        await _upload(client, str(n))
    rows = list((await db_session.execute(select(ReferenceHistory).order_by(ReferenceHistory.id))).scalars())
    assert len(rows) == KEEP
    assert all(row.storage_key and storage.exists(row.storage_key) for row in rows)


async def test_a_reported_backup_shows_in_the_status(client, admin_login):
    await admin_login(client)
    assert (await client.get("/api/system")).json()["lastBackup"] is None
    assert (await client.post("/api/system/backup")).status_code == 204
    assert (await client.get("/api/system")).json()["lastBackup"]
