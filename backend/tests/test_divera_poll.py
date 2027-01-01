"""One Divera poll, several alarms (divera · fetch_and_upsert): none of them holds another up.

No test here calls Divera: the HTTP layer is a MockTransport.
"""

import asyncio
import json
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import select

from app import divera as divera_mod
from app import divera_responses, push
from app.alarms import open_pooled_alarm
from app.api import divera as divera_api
from app.config import settings
from app.divera_wall import DIVERA
from app.models import DiveraEmergency, Incident, JournalEntry
from app.schemas import ALARM_TEXT_MAX, DiveraWebhookPayload

NOW = int(datetime.now(UTC).timestamp())


@pytest.fixture
def divera_answers(monkeypatch):
    """Make Divera's /alarms answer with these alarms."""
    monkeypatch.setattr(settings, "divera_access_key", "unit-key")
    monkeypatch.setattr(settings, "divera_api_url", "https://divera.example/api/v2")
    divera_responses.reset_catalogue_cache()

    def _install(*alarms: dict) -> None:
        body = json.dumps({"success": True, "data": {"items": {str(a["id"]): a for a in alarms}}})
        orig = httpx.AsyncClient.__init__

        def patched(self, *args, **kwargs):
            if not kwargs.get("base_url"):  # the test client itself keeps its ASGI transport
                kwargs["transport"] = httpx.MockTransport(lambda _request: httpx.Response(200, text=body))
            orig(self, *args, **kwargs)

        monkeypatch.setattr(httpx.AsyncClient, "__init__", patched)

    return _install


async def test_one_faulty_alarm_does_not_stop_the_others(session_factory, divera_answers, monkeypatch):
    divera_answers(
        {"id": 1, "title": "Brand", "ts_create": NOW},
        {"id": 2, "title": "faulty", "ts_create": NOW - 1},
        {"id": 3, "title": "Ölspur", "ts_create": NOW - 2},
    )
    pushed: list[tuple[str, str | None, str, str]] = []

    async def capture(_factory, *, tag, target, title, body, **_kw):
        pushed.append((tag, target, title, body))

    # Capture after commit, before the sender opens a second session on SQLite's single connection.
    monkeypatch.setattr(push, "push_enabled", lambda: True)
    monkeypatch.setattr(push, "_broadcast_committed", capture)
    open_it = divera_mod.maybe_auto_open

    async def faulty(db, em):
        if em.title == "faulty":
            raise ValueError("cannot be opened")
        return await open_it(db, em)

    monkeypatch.setattr(divera_mod, "maybe_auto_open", faulty)

    async with session_factory() as db:
        with pytest.raises(ValueError, match="cannot be opened"):  # the System card shows it
            await divera_mod.fetch_and_upsert(db)
        await db.rollback()  # what the scheduler does with a failed poll
    await asyncio.gather(*tuple(push._inflight))

    async with session_factory() as db:
        rows = (await db.execute(select(DiveraEmergency).order_by(DiveraEmergency.divera_id))).scalars().all()
        assert [(r.divera_id, r.is_taken) for r in rows] == [(1, False), (3, True)]
    assert sorted(pushed) == [
        ("divera-1", "divera", "Neuer Einsatz", ""),
        ("divera-3", None, "Neuer Einsatz", ""),
    ]


async def test_a_text_past_the_limit_is_cut_and_the_alarm_still_opens(
    session_factory, divera_answers, client, monkeypatch
):
    """The poll and the webhook, new and updated: the Einsatz holds what a person could have typed."""
    end = ALARM_TEXT_MAX - 1
    long = "Rauch im 2. OG. " * 5000
    divera_answers(
        {"id": 1, "title": "Brand", "text": long, "ts_create": NOW, "ts_update": NOW},
        {"id": 2, "title": "Ölspur", "text": "x" * ALARM_TEXT_MAX, "ts_create": NOW},
    )
    async with session_factory() as db:
        await divera_mod.fetch_and_upsert(db)
        await db.commit()

    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    hook = {"X-Webhook-Secret": "hook-secret-123"}
    for alarm in (
        {"id": 3, "title": "Wasser", "text": long},
        {"id": 1, "title": "Brand", "text": "Neu. " + long, "ts_update": NOW + 9},
    ):
        assert (await client.post("/api/divera/webhook", json=alarm, headers=hook)).status_code == 200

    async with session_factory() as db:
        einsatz = (await db.execute(select(Incident).where(Incident.divera_id == 1))).scalar_one()
        pool = dict((await db.execute(select(DiveraEmergency.divera_id, DiveraEmergency.text))).all())
    newer = ("Neu. " + long)[:end] + "…"
    assert (einsatz.text, einsatz.alarm_update_json["alarm"]["text"]) == (long[:end] + "…", newer)
    assert pool == {1: newer, 2: "x" * ALARM_TEXT_MAX, 3: long[:end] + "…"}


async def test_a_character_no_database_stores_is_dropped_and_the_alarm_still_opens(
    session_factory, divera_answers, client, monkeypatch
):
    """A zero byte or half an emoji, by the poll and by the webhook, in every text of the alarm."""
    bad = {
        "title": "Bra\x00nd",
        "text": "Rauch \ud83d im\x00 Keller",
        "address": "Haupt\x00strasse 4",
        "number": "E\x007",
    }
    divera_answers({"id": 1, "foreign_id": bad["number"], "ts_create": NOW, **bad})
    async with session_factory() as db:
        await divera_mod.fetch_and_upsert(db)
        await db.commit()

    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post(
        "/api/divera/webhook",
        content=json.dumps({"id": 2, **bad}),  # escaped, as Divera sends it: httpx cannot encode half an emoji
        headers={"X-Webhook-Secret": "hook-secret-123", "Content-Type": "application/json"},
    )
    assert r.status_code == 200

    async with session_factory() as db:
        pool = (await db.execute(select(DiveraEmergency).order_by(DiveraEmergency.divera_id))).scalars().all()
        einsatz = (await db.execute(select(Incident).where(Incident.divera_id == 1))).scalar_one()
    clean = ("Brand", "Rauch  im Keller", "Hauptstrasse 4", "E7")
    assert [(e.title, e.text, e.address, e.divera_number) for e in pool] == [clean, clean]
    assert (einsatz.title, einsatz.text) == clean[:2]


def test_an_item_that_is_no_alarm_is_skipped():
    junk = {"2": None, "4": {"id": float("inf"), "title": "Brand"}}
    items = {"1": {"id": 1, "title": "Brand"}, **junk, "3": {"id": 3, "title": "Ölspur"}}
    data = {"success": True, "data": {"items": items}}
    assert [a.id for a in divera_mod.parse_alarms_response(data)] == [1, 3]
    assert divera_responses.parse_responses_by_alarm(data) == {}


async def test_an_attach_during_a_poll_goes_through_and_so_does_the_poll(
    client, editor, session_factory, divera_answers, monkeypatch
):
    """The poll refreshes a waiting alarm and then corrects the running Einsatz's own alarm; the
    crew attaches the waiting one to that Einsatz in between. In ONE transaction the poll held the
    waiting alarm and wanted the Einsatz, the attach the other way round – one of them failed
    (a deadlock, so only a Postgres run can show it)."""
    async with session_factory() as db:
        inc = Incident(
            title="Brand", source="divera", source_ref="11", divera_id=11, status="offen", address="Hauptstrasse 4"
        )
        inc.started_at = inc.editor_opened_at = datetime.now(UTC)
        db.add(inc)
        await db.flush()
        own = DiveraEmergency(divera_id=11, title="Brand", ts_create=NOW - 60, ts_update=NOW - 60)
        own.is_taken, own.taken_incident_id, own.raw_payload_json = True, inc.id, {}
        waiting = DiveraEmergency(divera_id=12, title="Nachalarm", ts_create=NOW, ts_update=NOW, raw_payload_json={})
        db.add_all([own, waiting])
        await db.commit()
        inc_id = inc.id
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    divera_answers(
        {"id": 12, "title": "Nachalarm gross", "ts_create": NOW, "ts_update": NOW + 5},
        {"id": 11, "title": "Brand", "address": "Hauptstrasse 14", "ts_create": NOW - 60, "ts_update": NOW + 5},
    )
    upsert = divera_mod.upsert_emergency
    attach: list[asyncio.Task] = []
    has_the_einsatz = asyncio.Event()
    lock_einsatz = divera_api.get_incident_or_404

    async def attach_locks_the_einsatz(*args, **kwargs):
        found = await lock_einsatz(*args, **kwargs)
        has_the_einsatz.set()
        return found

    async def upsert_with_a_tap_before_the_second(db, payload):
        if payload.id == 11:
            await db.flush()
            attach.append(asyncio.create_task(client.post(f"/api/divera/pool/12/attach/{inc_id}")))
            await asyncio.wait_for(has_the_einsatz.wait(), 5)
        return await upsert(db, payload)

    monkeypatch.setattr(divera_api, "get_incident_or_404", attach_locks_the_einsatz)

    monkeypatch.setattr(divera_mod, "upsert_emergency", upsert_with_a_tap_before_the_second)
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 0
        await db.commit()

    assert (await attach[0]).status_code == 200
    async with session_factory() as db:
        taken = await db.scalar(select(DiveraEmergency.taken_incident_id).where(DiveraEmergency.divera_id == 12))
        assert taken == inc_id
        corrected = await db.get(Incident, inc_id)
        assert corrected.alarm_update_json["state"] == "pending"
        rows = (await db.execute(select(JournalEntry.row_json).where(JournalEntry.incident_id == inc_id))).scalars()
        texts = " ".join(str(r) for r in rows)
        assert "Nachalarm gross" in texts and "Alarm aktualisiert" in texts


def test_a_polled_alarm_with_a_position_that_is_not_wgs84_is_kept():
    item = {"id": 77, "title": "Brand", "address": "Bachweg 17", "lat": 1267000.0, "lng": 2608000.0}
    [alarm] = divera_mod.parse_alarms_response({"success": True, "data": {"items": {"77": item}}})
    assert (alarm.id, alarm.lat, alarm.lng) == (77, None, None)


async def test_known_alarms_use_no_place_of_the_cap(session_factory, divera_answers, monkeypatch):
    """A storm: more open alarms than the cap. After the first poll the two newest are known and
    must not hold both places – the oldest one, which no webhook brought, comes with the next poll."""
    monkeypatch.setattr(settings, "divera_poll_max_alarms", 2)
    divera_answers(*({"id": i, "title": "Wasser", "ts_create": NOW - i} for i in (1, 2, 3)))

    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 2  # the cap holds
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 1

    async with session_factory() as db:
        ids = (await db.execute(select(DiveraEmergency.divera_id).order_by(DiveraEmergency.divera_id))).scalars().all()
    assert ids == [1, 2, 3]


async def test_a_correction_behind_the_cap_is_read(session_factory, divera_answers, monkeypatch):
    """A known alarm behind more newer ones than the cap: its newer version still reaches the pool."""
    monkeypatch.setattr(settings, "divera_poll_max_alarms", 1)
    async with session_factory() as db:
        for i in (1, 2):
            old = DiveraWebhookPayload(
                id=i, title="Wasser", address="Hauptstrasse 1", ts_create=NOW - i, ts_update=NOW - i
            )
            await divera_mod.upsert_emergency(db, old)
            await db.commit()
    divera_answers(
        {"id": 1, "title": "Wasser", "address": "Hauptstrasse 1", "ts_create": NOW - 1, "ts_update": NOW - 1},
        {"id": 2, "title": "Wasser", "address": "Hauptstrasse 4", "ts_create": NOW - 2, "ts_update": NOW + 9},
    )
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 0
    async with session_factory() as db:
        address = await db.scalar(select(DiveraEmergency.address).where(DiveraEmergency.divera_id == 2))
    assert address == "Hauptstrasse 4"


async def test_of_the_missed_alarms_in_one_poll_the_older_recent_one_opens(session_factory, divera_answers):
    """One Einsatz, from the alarm the crew got first; the others wait – also one so old that its
    Einsatz would not have held them."""
    hours_5, minutes_20, minute_1 = NOW - 5 * 3600, NOW - 20 * 60, NOW - 60
    divera_answers(
        {"id": 3, "title": "Wasser", "ts_create": minute_1},
        {"id": 2, "title": "Brand", "ts_create": minutes_20},
        {"id": 1, "title": "Ölspur", "ts_create": hours_5},
    )
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 3
    async with session_factory() as db:
        taken = dict((await db.execute(select(DiveraEmergency.divera_id, DiveraEmergency.is_taken))).all())
        opened = (await db.execute(select(Incident.divera_id))).scalars().all()
    assert opened == [2]
    assert taken == {1: False, 2: True, 3: False}


@pytest.mark.parametrize(("age_hours", "opens"), [(23, True), (25, False)])
async def test_an_alarm_older_than_a_day_waits_for_an_editor(
    client, editor, session_factory, divera_answers, age_hours, opens
):
    """It stands in the pool and an editor can open it; neither the poll nor a tapped link does."""
    divera_answers({"id": 1, "title": "Brand", "ts_create": NOW - age_hours * 3600})
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 1
        tapped = await open_pooled_alarm(db, source="divera", ref="1")
        await db.commit()
        assert (tapped is not None) == opens
        assert len((await db.execute(select(Incident))).scalars().all()) == opens

    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert [a["divera_id"] for a in (await client.get("/api/divera/pool")).json()] == ([] if opens else [1])
    assert (await client.post("/api/divera/pool/1/take")).status_code == (200 if opens else 201)


async def test_an_alarm_closed_before_the_board_heard_of_it_is_only_listed(
    client, editor, session_factory, divera_answers, monkeypatch
):
    """In the list, marked; no Einsatz, no push, nothing on the wall, and a tapped link opens nothing.
    One that is known, or closed for longer than a day, changes nothing."""
    pushed: list[str] = []

    async def capture(_db, *, tag, **_kw):
        pushed.append(tag)

    monkeypatch.setattr(divera_mod, "notify_new_alarm", capture)
    known = DiveraWebhookPayload(id=2, title="Wasser", address="Hauptstrasse 1", ts_create=NOW - 60, ts_update=NOW - 60)
    async with session_factory() as db:
        await divera_mod.upsert_emergency(db, known)
        await db.commit()
    divera_answers(
        {"id": 1, "title": "Brand", "ts_create": NOW - 300, "ts_update": NOW, "closed": True},
        {"id": 2, "title": "Wasser gross", "ts_create": NOW - 60, "ts_update": NOW, "closed": True},
        {"id": 3, "title": "Ölspur", "ts_create": NOW - 25 * 3600, "closed": True},
        {"id": 4, "title": "Baum", "ts_create": NOW - 300, "closed": True, "archived": True},
    )
    async with session_factory() as db:
        assert await divera_mod.fetch_and_upsert(db) == 1
        assert await divera_mod.fetch_and_upsert(db) == 0
        assert await open_pooled_alarm(db, source="divera", ref="1") is None
        assert [w.title for w in await DIVERA.waiting(db, datetime.now(UTC))] == ["Wasser"]
        assert (await db.execute(select(Incident))).scalars().all() == []
    assert pushed == []

    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    listed = {a["divera_id"]: (a["title"], a["closed"]) for a in (await client.get("/api/divera/pool")).json()}
    assert listed == {1: ("Brand", True), 2: ("Wasser", False)}
