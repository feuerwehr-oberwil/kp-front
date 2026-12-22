"""«Einsatz eröffnen» tried again after a lost answer (POST /api/incidents with the app's `id`).

The first try opened the Einsatz and its answer never arrived; the second tap used to open an
equal one beside it, with its own journal row and its own webhook.
"""

import asyncio
import uuid

import pytest
from sqlalchemy import func, select

from app import webhooks
from app.models import Incident, IncidentEvent


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


def _count_announcements(monkeypatch) -> list[uuid.UUID]:
    announced: list[uuid.UUID] = []

    async def fake(_db, inc) -> int:
        announced.append(inc.id)
        return 0

    monkeypatch.setattr(webhooks, "notify_incident_created", fake)
    return announced


async def _created_rows(db) -> tuple[int, int]:
    incidents = await db.scalar(select(func.count()).select_from(Incident))
    events = await db.scalar(
        select(func.count()).select_from(IncidentEvent).where(IncidentEvent.op_type == "incident.create")
    )
    return incidents, events


async def test_a_second_try_finds_the_einsatz_of_the_first(client, editor, db_session, monkeypatch):
    announced = _count_announcements(monkeypatch)
    await _login(client, editor)
    body = {"id": str(uuid.uuid4()), "title": "Kellerbrand", "lat": 47.5, "lng": 7.6}
    first = await client.post("/api/incidents", json=body)
    second = await client.post("/api/incidents", json=body)

    assert (first.status_code, second.status_code) == (201, 200)
    assert first.json()["id"] == second.json()["id"] == body["id"]
    assert await _created_rows(db_session) == (1, 1)
    assert announced == [uuid.UUID(body["id"])]


async def test_a_second_try_waits_for_a_first_still_on_its_way(client, editor, db_session, monkeypatch):
    """A slow address lookup is what makes the tablet give up – the first try is still running then."""
    from app.api import incidents

    announced = _count_announcements(monkeypatch)
    looking, answer = asyncio.Event(), asyncio.Event()

    async def slow_geocode(_address):
        looking.set()
        await answer.wait()

    monkeypatch.setattr(incidents, "geocode", slow_geocode)
    await _login(client, editor)
    body = {"id": str(uuid.uuid4()), "title": "Kellerbrand", "address": "Schulstrasse 4"}
    first = asyncio.create_task(client.post("/api/incidents", json=body))
    await looking.wait()
    second = asyncio.create_task(client.post("/api/incidents", json=body))
    await asyncio.sleep(0.05)
    assert not second.done()
    answer.set()

    assert [(await first).status_code, (await second).status_code] == [201, 200]
    assert await _created_rows(db_session) == (1, 1)
    assert len(announced) == 1


async def test_a_changed_form_opens_another_and_leaves_the_first_alone(client, editor, db_session, monkeypatch):
    """The app sends a new `id` once the form was changed (lib/einsatzOpening)."""
    _count_announcements(monkeypatch)
    await _login(client, editor)
    first = (await client.post("/api/incidents", json={"id": str(uuid.uuid4()), "title": "Kellerbrand"})).json()
    second = await client.post("/api/incidents", json={"id": str(uuid.uuid4()), "title": "Ölspur"})

    assert second.status_code == 201
    assert second.json()["id"] != first["id"]
    assert (await client.get(f"/api/incidents/{first['id']}")).json() == first
    assert await _created_rows(db_session) == (2, 2)


@pytest.mark.parametrize("closing", [{"is_archived": True}, {"status": "abgeschlossen"}])
async def test_a_second_try_never_lands_in_a_closed_einsatz(client, editor, db_session, monkeypatch, closing):
    announced = _count_announcements(monkeypatch)
    await _login(client, editor)
    body = {"id": str(uuid.uuid4()), "title": "Kellerbrand", "lat": 47.5, "lng": 7.6}
    await client.post("/api/incidents", json=body)
    closed = await client.patch(f"/api/incidents/{body['id']}", json=closing)
    assert closed.status_code == 200
    before = (await client.get(f"/api/incidents/{body['id']}")).json()
    second = await client.post("/api/incidents", json=body)

    assert second.status_code == 201
    assert second.json()["id"] != body["id"]
    assert (second.json()["is_archived"], second.json()["status"]) == (False, "offen")
    assert (await client.get(f"/api/incidents/{body['id']}")).json() == before
    assert announced == [uuid.UUID(body["id"]), uuid.UUID(second.json()["id"])]


async def test_a_second_try_after_a_delete_opens_a_new_one(client, editor, db_session, monkeypatch):
    _count_announcements(monkeypatch)
    await _login(client, editor)
    body = {"id": str(uuid.uuid4()), "title": "Kellerbrand", "is_exercise": True}
    await client.post("/api/incidents", json=body)
    assert (await client.delete(f"/api/incidents/{body['id']}")).status_code == 204
    second = await client.post("/api/incidents", json=body)

    assert second.status_code == 201
    assert (second.json()["is_archived"], second.json()["status"]) == (False, "offen")
    assert (await _created_rows(db_session))[0] == 1


async def test_two_einsaetze_with_the_same_text_stay_two(client, editor, db_session, monkeypatch):
    _count_announcements(monkeypatch)
    await _login(client, editor)
    for extra in ({"id": str(uuid.uuid4())}, {"id": str(uuid.uuid4())}, {}):
        r = await client.post("/api/incidents", json={"title": "Ölspur", **extra})
        assert r.status_code == 201
    assert (await _created_rows(db_session))[0] == 3
