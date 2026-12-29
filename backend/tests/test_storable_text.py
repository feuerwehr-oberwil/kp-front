"""A zero byte or half an emoji in an Einsatz text costs the character, never the entry
(app/storable_body). PostgreSQL stores neither: the answer was 500, and the device then kept every
later entry back too. SQLite takes a zero byte, so only Postgres shows that half of the fault.
"""

import json

import pytest
from sqlalchemy import select

from app.models import DeploymentConfig, Incident
from app.schemas import _storable
from app.workspace_changes import check_of, text_of

BAD = "Rauch\x00 im \ud83dKeller 🔥"
CLEAN = "Rauch im Keller 🔥"


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _send(client, method: str, url: str, body: dict, **headers: str):
    """Escaped as a browser does it: httpx cannot encode half an emoji."""
    return await client.request(
        method, url, content=json.dumps(body), headers={"Content-Type": "application/json", **headers}
    )


@pytest.fixture
async def inc(client, editor) -> str:
    await _login(client, editor)
    r = await client.post("/api/incidents", json={"title": "Test"})
    assert r.status_code == 201, r.text
    return f"/api/incidents/{r.json()['id']}"


async def test_a_journal_row_is_stored_and_so_are_the_rows_behind_it(client, inc):
    rows = [{"id": "r1", "text": BAD, "links": [{"label": BAD}], "conflict": {BAD: 1}}, {"id": "r2", "text": "danach"}]
    r = await _send(client, "POST", f"{inc}/journal", {"entries": rows})
    assert r.status_code == 201, r.text
    stored = [e["row"] for e in (await client.get(f"{inc}/journal")).json()["entries"]]
    assert stored == [
        {"id": "r1", "text": CLEAN, "links": [{"label": CLEAN}], "conflict": {CLEAN: 1}},
        {"id": "r2", "text": "danach"},
    ]
    # the device sends the same batch again after a lost answer
    again = await _send(client, "POST", f"{inc}/journal", {"entries": rows})
    assert (again.status_code, again.json()["entries"]) == (201, [])


async def test_an_event_is_stored_once_and_the_chain_holds(client, inc):
    batch = {"events": [{"client_id": "c1", "op_type": "journal.add", "payload": {"row": {"text": BAD}}}]}
    first, again = [await _send(client, "POST", f"{inc}/events", batch) for _ in range(2)]
    assert (first.status_code, again.status_code) == (201, 201), first.text
    assert first.json()[0]["payload_json"] == {"row": {"text": CLEAN}}
    assert again.json()[0]["id"] == first.json()[0]["id"]
    assert (await client.get(f"{inc}/verify")).json()["intact"] is True


@pytest.mark.parametrize(
    "route, body",
    [
        ("", {"workspace": {"reportMeta": {"summary": BAD}}}),
        ("/record", {"workspace": {"reportMeta": {"summary": BAD}}}),
        ("/trupps", {"trupps": [{"id": "t1", "name": BAD, "status": "aktiv", "entryTime": "2026-09-25T12:00:00Z"}]}),
    ],
)
async def test_a_workspace_save_is_stored(client, inc, route, body):
    r = await _send(client, "PUT", f"{inc}/workspace{route}", {**body, "base_rev": 0})
    assert r.status_code == 200, r.text
    assert r.json()["workspace_rev"] == 1
    ws = (await client.get(f"{inc}/workspace")).json()["workspace"]
    assert (ws["trupps"][0]["name"] if route == "/trupps" else ws["reportMeta"]["summary"]) == CLEAN


async def test_a_save_as_changes_asks_for_the_whole_blob(client, inc):
    """Its check covers the text as the device has it, so it no longer fits: the device's second form
    (the whole blob) goes through, and nothing answers 500."""
    workspace = {"note": "Rauch\x00 im Keller"}
    check = check_of(text_of(workspace))
    body = {"changes": [["=", ["note"], workspace["note"]]], "check": check, "base_rev": 0}
    r = await _send(client, "PUT", f"{inc}/workspace/changes", body)
    assert (r.status_code, r.json()["detail"]["code"]) == (422, "workspace_changes_mismatch")
    r = await _send(client, "PUT", f"{inc}/workspace", {"workspace": workspace, "base_rev": 0})
    assert (r.status_code, r.json()["workspace"]["note"]) == (200, "Rauch im Keller"), r.text


async def test_the_title_and_a_new_einsatz(client, inc):
    assert (await _send(client, "PATCH", inc, {"title": BAD})).json()["title"] == CLEAN
    own = {"id": "7f3b0a52-6a3e-4a53-9d0f-0d1c7a4e9b11", "title": BAD}
    answers = [await _send(client, "POST", "/api/incidents", own) for _ in range(2)]
    # the retry of an offline Einsatz is recognised by the hash of its request
    assert [(r.status_code, r.json()["title"]) for r in answers] == [(201, CLEAN)] * 2


async def test_the_posters_entries(client, inc, db_session):
    await db_session.merge(DeploymentConfig(id=1, capture_secret="poster-token-123"))
    await db_session.commit()
    iid = str((await db_session.execute(select(Incident.id))).scalar_one())
    url, token = f"/api/capture/incidents/{iid}", {"X-Capture-Token": "poster-token-123"}
    r = await _send(client, "POST", f"{url}/journal", {"entries": [{"id": "p1", "text": BAD}]}, **token)
    assert (r.status_code, r.json()["entries"][0]["row"]["text"]) == (201, CLEAN), r.text
    save = {"workspace": {"reportMeta": {"summary": BAD}}, "base_rev": 0}
    r = await _send(client, "PUT", f"{url}/workspace", save, **token)
    assert (r.status_code, r.json()["workspace"]["reportMeta"]["summary"]) == (200, CLEAN), r.text


def test_identities_and_whole_emojis_are_taken_as_sent():
    row = {"id": "a\x00", "patchOf": "b\ud83d", "lat": 47.5, "text": "🔥"}
    assert _storable([row]) == [row]
