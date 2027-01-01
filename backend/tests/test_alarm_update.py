"""«Alarm aktualisiert» (app/alarm_update): a Divera follow-up of an open Einsatz's own alarm.

Never applied by itself: it waits on the Einsatz until the crew takes it (only what they did not
edit by hand), edits it, or hides it for every device – and shows it again. Example data is invented.
"""

import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import select

from app.config import settings
from app.models import DiveraEmergency, Incident, JournalEntry

NOW = int(datetime.now(UTC).timestamp())
HOOK = {"X-Webhook-Secret": "hook-secret-123"}
FIRST = {
    "id": 9001,
    "title": "Brand, Musterweg 12",
    "text": "Rauch aus Dachstock",
    "address": "Musterweg 12, 9999 Beispielstadt",
    "lat": 47.1,
    "lng": 8.1,
    "ts_create": NOW,
    "ts_update": NOW,
}


def _update(n: int, **changes) -> dict:
    return {**FIRST, "ts_update": FIRST["ts_update"] + n, **changes}


NEW_ADDR = {"address": "Musterweg 21, 9999 Beispielstadt", "lat": 47.2, "lng": 8.2}
NEW_TEXT = {"text": "Rauch aus Dachstock, Person vermisst"}


@pytest.fixture(autouse=True)
def webhook_secret(monkeypatch):
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")


@pytest.fixture
async def opened(client, db_session, editor) -> Incident:
    """The alarm opened its Einsatz, and an editor has worked it since (`editor_opened_at`)."""
    r = await client.post("/api/divera/webhook", json=FIRST, headers=HOOK)
    # a real UUID: Postgres casts the JSON string, the local SQLite run does not
    inc = await db_session.get(Incident, uuid.UUID(r.json()["incident_id"]))
    inc.editor_opened_at = datetime.now(UTC)
    await db_session.commit()
    assert (await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})).status_code == 200
    return inc


async def _send(client, payload: dict) -> None:
    assert (await client.post("/api/divera/webhook", json=payload, headers=HOOK)).status_code == 200


async def _served(client, inc: Incident) -> dict | None:
    """What every device's list poll sees."""
    row = next(i for i in (await client.get("/api/incidents")).json() if i["id"] == str(inc.id))
    return row["alarm_update"]


async def _verlauf(db_session, inc: Incident) -> list[str]:
    rows = (
        await db_session.execute(
            select(JournalEntry.row_json).where(JournalEntry.incident_id == inc.id).order_by(JournalEntry.seq)
        )
    ).scalars()
    return [r["text"] for r in rows]


async def test_an_update_waits_on_a_worked_einsatz_and_says_so_in_the_verlauf(client, db_session, opened):
    await _send(client, _update(1, **NEW_ADDR, **NEW_TEXT))

    served = await _served(client, opened)
    assert [(f["field"], f["current"], f["alarm"], f["edited"]) for f in served["fields"]] == [
        ("address", "Musterweg 12, 9999 Beispielstadt", "Musterweg 21, 9999 Beispielstadt", False),
        ("text", "Rauch aus Dachstock", "Rauch aus Dachstock, Person vermisst", False),
    ]
    # nothing was overwritten
    await db_session.refresh(opened)
    assert opened.address == FIRST["address"] and opened.text == FIRST["text"]
    assert await _verlauf(db_session, opened) == [
        "Alarm aktualisiert: Adresse Musterweg 12, 9999 Beispielstadt → Musterweg 21, 9999 Beispielstadt, "
        "Meldung ergänzt «Person vermisst»"
    ]
    # the poll sees the same stamp again on every round: nothing twice
    await _send(client, _update(1, **NEW_ADDR, **NEW_TEXT))
    assert len(await _verlauf(db_session, opened)) == 1


async def test_accept_takes_only_what_nobody_edited_by_hand(client, db_session, opened):
    r = await client.patch(f"/api/incidents/{opened.id}", json={"address": "Musterweg 14, 9999 Beispielstadt"})
    assert r.status_code == 200
    await _send(client, _update(1, **NEW_ADDR, **NEW_TEXT))
    assert [f["edited"] for f in (await _served(client, opened))["fields"]] == [True, False]

    r = await client.post(f"/api/incidents/{opened.id}/alarm-update/accept")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["address"] == "Musterweg 14, 9999 Beispielstadt"
    assert body["text"] == NEW_TEXT["text"]
    assert body["alarm_update"] is None
    assert (await _verlauf(db_session, opened))[-1] == "Alarm-Aktualisierung übernommen: Meldung (Adresse bleibt)"


async def test_accept_moves_the_pin_keeps_the_einsatzart_and_undo_brings_it_all_back(client, db_session, opened):
    await db_session.refresh(opened)
    type_before = opened.type
    await _send(client, _update(1, title="Explosion, Musterweg 21", **NEW_ADDR))

    body = (await client.post(f"/api/incidents/{opened.id}/alarm-update/accept")).json()
    assert (body["title"], body["address"], body["lat"], body["lng"]) == (
        "Explosion, Musterweg 21",
        NEW_ADDR["address"],
        NEW_ADDR["lat"],
        NEW_ADDR["lng"],
    )
    # a new title is title text only – the Einsatzart is not re-derived from it
    assert body["type"] == type_before

    body = (await client.post(f"/api/incidents/{opened.id}/alarm-update/undo")).json()
    assert (body["title"], body["address"], body["lat"]) == (FIRST["title"], FIRST["address"], FIRST["lat"])
    assert {f["field"] for f in body["alarm_update"]["fields"]} == {"address", "title"}

    # taken → undone → taken again: one subject on every row, so the Rapport's repeat fold
    # (lib/verlauf · repeatRuns) keeps the three apart instead of printing «übernommen 2×»
    await client.post(f"/api/incidents/{opened.id}/alarm-update/accept")
    rows = (
        await db_session.execute(select(JournalEntry.row_json).where(JournalEntry.incident_id == opened.id))
    ).scalars()
    assert {r.get("subjectId") for r in rows} == {"alarm_update"}


async def test_dismiss_hides_it_for_every_device(client, db_session, opened, viewer):
    await _send(client, _update(1, **NEW_TEXT))
    assert (await client.post(f"/api/incidents/{opened.id}/alarm-update/dismiss")).status_code == 200

    # another session (here a viewer) polls the list: the decision is the Einsatz's, not a device's
    await client.post("/api/auth/logout")
    assert (await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})).status_code == 200
    served = await _served(client, opened)
    assert served is not None and served["state"] == "hidden"
    assert (await _verlauf(db_session, opened))[-1] == "Alarm-Aktualisierung ausgeblendet"


async def test_show_brings_a_hidden_update_back_for_every_device(client, db_session, opened):
    # rare-user round F7 (17.11.2026): a hide is no longer the end – «Zeigen» on the strip
    await _send(client, _update(1, **NEW_TEXT))
    await client.post(f"/api/incidents/{opened.id}/alarm-update/dismiss")
    r = await client.post(f"/api/incidents/{opened.id}/alarm-update/show")
    assert r.status_code == 200
    assert r.json()["alarm_update"]["state"] == "pending"
    assert [f["field"] for f in (await _served(client, opened))["fields"]] == ["text"]
    assert (await _verlauf(db_session, opened))[-2:] == [
        "Alarm-Aktualisierung ausgeblendet",
        "Alarm-Aktualisierung wieder eingeblendet",
    ]
    # nothing hidden any more: a second «Zeigen» is refused, and «Übernehmen» works again
    assert (await client.post(f"/api/incidents/{opened.id}/alarm-update/show")).status_code == 409
    assert (await client.post(f"/api/incidents/{opened.id}/alarm-update/accept")).status_code == 200


async def test_a_later_update_replaces_the_pending_one(client, opened):
    await _send(client, _update(1, **NEW_TEXT))
    await _send(client, _update(2, **NEW_ADDR))

    # the row is the latest alarm against the Einsatz – the first update's text is gone with it
    assert [f["field"] for f in (await _served(client, opened))["fields"]] == ["address"]


async def test_an_update_identical_to_the_einsatz_makes_no_row(client, db_session, opened):
    await _send(client, _update(1))

    assert await _served(client, opened) is None
    assert await _verlauf(db_session, opened) == []
    # …and a hand edit afterwards does not turn that same update into one
    await client.patch(f"/api/incidents/{opened.id}", json={"text": "Rauch sichtbar"})
    await _send(client, _update(1))
    assert await _served(client, opened) is None


async def test_a_field_taken_through_bearbeiten_is_not_a_hand_edit(client, db_session, opened):
    # the crew had typed their own address – then the alarm's takes its place in the form
    await client.patch(f"/api/incidents/{opened.id}", json={"address": "Musterweg 14, 9999 Beispielstadt"})
    await _send(client, _update(1, **NEW_ADDR))
    # «Bearbeiten» → «Übernehmen» beside the address → «Speichern»: the form PATCHes the alarm's values
    r = await client.patch(f"/api/incidents/{opened.id}", json=NEW_ADDR)
    assert r.status_code == 200
    assert r.json()["alarm_update"] is None
    assert (await _verlauf(db_session, opened))[-1] == "Alarm-Aktualisierung übernommen: Adresse (über Einsatzdaten)"

    # the next follow-up moves the address again: the crew never disagreed with the alarm, so
    # «Übernehmen» takes it like any untouched field
    await _send(client, _update(2, address="Musterweg 33, 9999 Beispielstadt", lat=47.3, lng=8.3))
    assert [(f["field"], f["edited"]) for f in (await _served(client, opened))["fields"]] == [("address", False)]


# --- a position that arrives after the alarm ---

NO_POINT = {"lat": 0, "lng": 0}  # Divera's «no location»


async def _opened_without_position(client, db_session, monkeypatch, guess: tuple[float, float] | None) -> Incident:
    """The alarm came without a position; `guess` is what this app's address lookup found."""

    async def lookup(_address):
        return guess

    monkeypatch.setattr("app.alarms.geocode", lookup)
    r = await client.post("/api/divera/webhook", json={**FIRST, **NO_POINT}, headers=HOOK)
    return await db_session.get(Incident, uuid.UUID(r.json()["incident_id"]))


async def _pin(db_session, inc: Incident) -> tuple[float, float] | None:
    await db_session.refresh(inc)
    return None if inc.lat is None else (float(inc.lat), float(inc.lng))


@pytest.mark.parametrize("guess", [None, (47.5, 8.5)])
@pytest.mark.parametrize("later", [0, 1])  # with and without a new `ts_update`
async def test_a_late_position_is_filled_in_once(client, db_session, monkeypatch, guess, later):
    inc = await _opened_without_position(client, db_session, monkeypatch, guess)
    assert await _pin(db_session, inc) == guess
    for _ in range(2):
        await _send(client, _update(later))
    assert await _pin(db_session, inc) == (47.1, 8.1)
    assert inc.address_pin is None
    assert await _verlauf(db_session, inc) == ["Kartenpunkt aus dem Alarm gesetzt"]


@pytest.mark.parametrize(
    "by_hand",
    [
        {"lat": 47.3, "lng": 8.3},
        {"lat": None, "lng": None},
        {"address": "Musterweg 14, 9999 Beispielstadt", "lat": 47.3, "lng": 8.3, "address_pin": "guess"},
    ],
    ids=["set", "removed", "address"],
)
async def test_a_late_position_never_moves_what_a_person_set(client, db_session, editor, monkeypatch, by_hand):
    inc = await _opened_without_position(client, db_session, monkeypatch, (47.5, 8.5))
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert (await client.patch(f"/api/incidents/{inc.id}", json=by_hand)).status_code == 200
    before = await _pin(db_session, inc)
    await _send(client, _update(1))
    assert await _pin(db_session, inc) == before


async def test_a_late_position_leaves_a_confirmed_guess_and_another_address_alone(client, db_session, monkeypatch):
    inc = await _opened_without_position(client, db_session, monkeypatch, (47.5, 8.5))
    await _send(client, _update(1, **NEW_ADDR))  # an offer: its point comes with «Übernehmen»
    assert await _pin(db_session, inc) == (47.5, 8.5)
    inc.map_workspace_json = {"intakeReviewedAt": datetime.now(UTC).isoformat()}
    await db_session.commit()
    await _send(client, _update(2))
    assert await _pin(db_session, inc) == (47.5, 8.5)


@pytest.mark.parametrize("worked", [False, True])
async def test_a_position_from_an_older_version_is_not_taken(client, db_session, monkeypatch, worked):
    """Versions arrive out of order: the older one still fills the alarm number, never the point, so
    the right one gets in after it. On a worked Einsatz the pool row no longer follows the versions."""
    inc = await _opened_without_position(client, db_session, monkeypatch, None)
    if worked:
        inc.editor_opened_at = datetime.now(UTC)
        await db_session.commit()
    await _send(client, _update(5, **NO_POINT))
    await _send(client, _update(3, number="E-1", lat=47.9, lng=8.9))
    assert await _pin(db_session, inc) is None
    await _send(client, _update(5))
    assert await _pin(db_session, inc) == (47.1, 8.1)
    row = (await db_session.execute(select(DiveraEmergency))).scalar_one()
    await db_session.refresh(row)
    assert (row.divera_number, float(row.lat)) == ("E-1", 47.1)


@pytest.mark.parametrize("worked", [False, True])
@pytest.mark.parametrize("hidden", [False, True])
async def test_a_late_position_joins_the_correction_that_waits(client, db_session, editor, monkeypatch, worked, hidden):
    """The new address waits for the crew, then its point arrives under the same `ts_update`. The pin
    moves with «Übernehmen», not before."""
    inc = await _opened_without_position(client, db_session, monkeypatch, None)

    async def no_hit(_address):
        return None

    monkeypatch.setattr("app.alarm_update.geocode", no_hit)
    if worked:
        inc.editor_opened_at = datetime.now(UTC)
        await db_session.commit()
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    await _send(client, _update(1, **{**NEW_ADDR, **NO_POINT}))
    url = f"/api/incidents/{inc.id}/alarm-update"
    if hidden:
        assert (await client.post(f"{url}/dismiss")).status_code == 200
    before = await _verlauf(db_session, inc)
    for _ in range(2):
        await _send(client, _update(1, **NEW_ADDR))
    assert await _pin(db_session, inc) is None
    assert await _verlauf(db_session, inc) == before
    if hidden:
        assert (await client.post(f"{url}/show")).status_code == 200
    assert (await client.post(f"{url}/accept", json={})).status_code == 200
    assert await _pin(db_session, inc) == (47.2, 8.2)
