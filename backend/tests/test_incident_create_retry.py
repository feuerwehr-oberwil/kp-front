"""One tap on «Eröffnen» makes one Einsatz: `POST /api/incidents` sent again under the same id.

The server saved the Einsatz and the answer was lost, or the first request still runs. The offline
path (`X-Create-Offline`) has its own cases in test_offline_create_duplicates.py.
"""

import asyncio
import uuid

from sqlalchemy import select

from app import webhooks
from app.api import incidents
from app.models import Incident, IncidentEvent


def _body(**over) -> dict:
    return {
        "id": str(uuid.uuid4()),
        "title": "Kellerbrand",
        "address": "Teststrasse 2",
        "started_at": "2026-12-29T02:14:00Z",
        **over,
    }


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200
    client.headers["X-Create-Owner"] = str(user.id)


def _announced(monkeypatch) -> list[str]:
    """The ids of the Einsätze that were announced to the webhooks."""
    ids: list[str] = []

    async def notify(_db, inc) -> int:
        ids.append(str(inc.id))
        return 0

    monkeypatch.setattr(webhooks, "notify_incident_created", notify)
    return ids


async def _made(db) -> list[str]:
    return [str(i) for i in (await db.execute(select(Incident.id))).scalars()]


async def _create_events(db) -> list[str]:
    q = select(IncidentEvent.incident_id).where(IncidentEvent.op_type == "incident.create")
    return [str(i) for i in (await db.execute(q)).scalars()]


async def test_a_repeated_create_returns_the_first_einsatz_and_announces_it_once(
    client, editor, db_session, monkeypatch
):
    await _login(client, editor)
    announced = _announced(monkeypatch)
    body = _body()
    first = await client.post("/api/incidents", json=body)
    # another tablet corrects it before the retry arrives
    await client.patch(f"/api/incidents/{body['id']}", json={"title": "Kellerbrand, 2 Personen"})

    again = await client.post("/api/incidents", json=body)

    assert (first.status_code, again.status_code) == (201, 201), again.text
    assert again.json()["id"] == body["id"]
    assert again.json()["title"] == "Kellerbrand, 2 Personen"
    assert await _made(db_session) == await _create_events(db_session) == announced == [body["id"]]


async def test_a_repeat_with_a_changed_form_is_refused_and_makes_nothing(client, editor, db_session, monkeypatch):
    """The app then opens the first Einsatz and sends the change as an edit (localIncidents.ts)."""
    await _login(client, editor)
    announced = _announced(monkeypatch)
    body = _body()
    assert (await client.post("/api/incidents", json=body)).status_code == 201

    again = await client.post("/api/incidents", json={**body, "title": "Zimmerbrand"})

    assert again.status_code == 409
    assert isinstance(again.json()["detail"], str), "a code would read as another refusal"
    assert (await client.get(f"/api/incidents/{body['id']}")).json()["title"] == "Kellerbrand"
    assert await _made(db_session) == await _create_events(db_session) == announced == [body["id"]]


async def test_a_repeat_while_the_first_request_still_runs_makes_one_einsatz(client, editor, db_session, monkeypatch):
    """The first request hangs in the address search, before its insert, when the retries arrive:
    one from the form, one from the device's queue."""
    await _login(client, editor)
    announced = _announced(monkeypatch)
    searching, found = asyncio.Event(), asyncio.Event()
    searches = 0

    async def slow_geocode(_address):
        nonlocal searches
        searches += 1
        searching.set()
        await found.wait()
        return 47.5, 7.6

    monkeypatch.setattr(incidents, "geocode", slow_geocode)
    all_at_the_lock = asyncio.Event()
    at_the_lock = 0
    take_lock = incidents.lock_alarm_identity

    async def counted_lock(*args):
        nonlocal at_the_lock
        at_the_lock += 1
        if at_the_lock == 3:
            all_at_the_lock.set()
        await take_lock(*args)

    monkeypatch.setattr(incidents, "lock_alarm_identity", counted_lock)
    body = _body()
    first = asyncio.create_task(client.post("/api/incidents", json=body))
    await asyncio.wait_for(searching.wait(), 5)
    retries = [
        asyncio.create_task(client.post("/api/incidents", json=body, headers=headers))
        for headers in ({}, {"X-Create-Offline": "1"})
    ]
    await asyncio.wait_for(all_at_the_lock.wait(), 5)
    found.set()

    answers = await asyncio.gather(first, *retries)

    assert [(a.status_code, a.json()["id"]) for a in answers] == [(201, body["id"])] * 3
    assert searches == 1
    assert await _made(db_session) == await _create_events(db_session) == announced == [body["id"]]


async def test_two_einsaetze_made_on_purpose_stay_two(client, editor, db_session, monkeypatch):
    await _login(client, editor)
    announced = _announced(monkeypatch)
    one, two = _body(), _body()

    answers = [await client.post("/api/incidents", json=b) for b in (one, two)]

    assert [a.status_code for a in answers] == [201, 201]
    assert set(await _made(db_session)) == set(announced) == {one["id"], two["id"]}
