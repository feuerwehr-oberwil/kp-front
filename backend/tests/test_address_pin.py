"""`address_pin` – «Adresse nicht eindeutig – kein Kartenpunkt» (fwo-divera mock pick B, 13.12.2026).

The alarm opens its Einsatz before the alerting system has geocoded the address, so this app
pins its own geocoder's first hit – often another house. When the alerting system then reports
that no hit fits (`address_pin: "no_fit"` on the milestone webhook), that guess is taken back and
the Einsatz says why it has no pin. A pin from the alarm or a person always stays.
"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select

from app import alarm_update, alarms
from app.api import alarms as alarms_api
from app.models import DiveraEmergency, Incident, IncidentEvent

SECRET = "hook-secret-123"
GUESS = (47.5101, 7.5602)
ADDRESS = "Oberwil (BL), Mühlemattstrasse 37"
REFINED = "Oberwil (BL), Mühlemattstrasse 25"


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "alarm_webhook_secret", SECRET)


async def _incident(db_session, **kw) -> Incident:
    inc = Incident(
        title="Brand Gebäude",
        address=ADDRESS,
        source="divera",
        source_ref="4711",
        status="offen",
        divera_id=4711,
        started_at=datetime(2026, 12, 13, 2, 14, tzinfo=UTC),
        **kw,
    )
    db_session.add(inc)
    await db_session.commit()
    return inc


async def _no_fit(client, address: str = ADDRESS, divera_id: int = 4711):
    r = await client.post(
        "/api/alarms/milestones",
        json={"divera_id": divera_id, "address_pin": "no_fit", "address": address},
        headers={"X-Webhook-Secret": SECRET},
    )
    assert r.status_code == 200, r.text
    assert r.json()["applied"] == 0


async def _login(client, editor) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200


async def _pending_update(db_session, inc: Incident, address: str) -> None:
    """A Divera follow-up with another address and no coordinate waits on the Einsatz."""
    inc.alarm_update_json = {
        "state": "pending",
        "at": datetime.now(UTC).isoformat(),
        "ts_update": 2,
        "alarm": {"title": None, "text": None, "address": address, "lat": None, "lng": None},
        "fields": [],
    }
    await db_session.commit()


async def test_auto_open_marks_its_own_geocode_as_a_guess(db_session, session_factory, monkeypatch):
    async def geocode(_address):
        return GUESS

    monkeypatch.setattr(alarms, "geocode", geocode)
    # the alarm vocabulary lookup opens its own session (divera · active_vocabulary)
    monkeypatch.setattr("app.database.async_session_maker", session_factory)
    inc = await alarms.create_incident_from_alarm(
        db_session, source="divera", title="Brand Gebäude", address=ADDRESS, divera_id=4711
    )
    assert (inc.lat, inc.lng, inc.address_pin) == (*GUESS, "guess")


async def test_no_fit_takes_back_the_guess_once(client, db_session):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _no_fit(client)
    await _no_fit(client)  # the sender's retry
    await db_session.refresh(inc)
    assert (inc.lat, inc.lng, inc.address_pin) == (None, None, "no_fit")
    assert inc.address_pin_removed_at is not None
    events = select(func.count()).where(IncidentEvent.incident_id == inc.id, IncidentEvent.op_type == "divera.update")
    assert (await db_session.execute(events)).scalar_one() == 1


async def test_a_persons_pin_saved_during_the_webhook_stays(client, db_session, session_factory, monkeypatch):
    """S1 (Sol, 13.12.2026): the guess is judged on the row as it stands, locked – a pin a person
    saves after the webhook looked the Einsatz up is theirs."""
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    apply_and_store = alarms_api._apply_and_store

    async def a_person_pins_meanwhile(*args, **kw):
        out = await apply_and_store(*args, **kw)
        async with session_factory() as other:
            row = await other.get(Incident, inc.id)
            row.lat, row.lng, row.address_pin = 47.52, 7.57, None
            await other.commit()
        return out

    monkeypatch.setattr(alarms_api, "_apply_and_store", a_person_pins_meanwhile)
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), float(inc.lng), inc.address_pin) == (47.52, 7.57, "no_fit")


async def test_no_fit_of_another_address_keeps_the_guess(client, db_session):
    """S2: a queued verdict about the address before the crew took the refined one."""
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _no_fit(client, address=REFINED)
    await db_session.refresh(inc)
    assert (float(inc.lat), float(inc.lng), inc.address_pin) == (*GUESS, "guess")


async def test_no_fit_without_its_address_is_ignored(client, db_session):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    r = await client.post(
        "/api/alarms/milestones",
        json={"divera_id": 4711, "address_pin": "no_fit"},
        headers={"X-Webhook-Secret": SECRET},
    )
    assert r.status_code == 200, r.text
    await db_session.refresh(inc)
    assert inc.address_pin == "guess"


async def test_an_update_taken_after_its_no_fit_gets_no_guess(client, db_session, editor, monkeypatch):
    """S2: the refined address had no fitting hit before the crew took it – no own geocode then."""

    async def geocode(_address):
        raise AssertionError("no geocode for an address without a fitting hit")

    monkeypatch.setattr(alarm_update, "geocode", geocode)
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _no_fit(client, address=REFINED)
    await _pending_update(db_session, inc, REFINED)
    await _login(client, editor)
    r = await client.post(f"/api/incidents/{inc.id}/alarm-update/accept")
    assert r.status_code == 200, r.text
    assert (r.json()["address"], r.json()["lat"], r.json()["address_pin"]) == (REFINED, None, "no_fit")


async def test_an_attached_alarms_no_fit_leaves_the_einsatz_alone(client, db_session):
    """S3: a Nachalarm attached to this Einsatz brings its times here, not its address verdict."""
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    db_session.add(DiveraEmergency(divera_id=4712, title="Nachalarm", is_taken=True, taken_incident_id=inc.id))
    await db_session.commit()
    await _no_fit(client, divera_id=4712)
    await db_session.refresh(inc)
    assert (float(inc.lat), inc.address_pin) == (GUESS[0], "guess")


async def test_undo_of_a_taken_update_gives_the_persons_pin_back_as_theirs(client, db_session, editor, monkeypatch):
    """S4: «Rückgängig» restores the pin's provenance with the pin – a later «no_fit» keeps it."""

    async def geocode(_address):
        return GUESS

    monkeypatch.setattr(alarm_update, "geocode", geocode)
    inc = await _incident(db_session, lat=47.52, lng=7.57)
    await _pending_update(db_session, inc, REFINED)
    await _login(client, editor)
    r = await client.post(f"/api/incidents/{inc.id}/alarm-update/accept")
    assert r.json()["address_pin"] == "guess"
    r = await client.post(f"/api/incidents/{inc.id}/alarm-update/undo")
    assert (r.json()["address"], r.json()["lat"], r.json()["address_pin"]) == (ADDRESS, 47.52, None)
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), inc.address_pin) == (47.52, "no_fit")


async def test_no_fit_keeps_a_pin_from_the_alarm_or_a_person(client, db_session):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1])
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), float(inc.lng), inc.address_pin) == (*GUESS, "no_fit")


async def test_a_persons_pin_retires_the_guess(client, db_session, editor):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _login(client, editor)
    r = await client.patch(f"/api/incidents/{inc.id}", json={"lat": 47.52, "lng": 7.57})
    assert r.status_code == 200, r.text
    assert r.json()["address_pin"] is None
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), inc.address_pin) == (47.52, "no_fit")


# --- Sol round 2 (13.12.2026) ------------------------------------------------------------


async def test_undo_back_to_a_guess_its_address_has_no_fit_for_brings_no_pin(client, db_session, editor):
    """Accept B over A's guess, «no_fit» for A comes meanwhile: «Rückgängig» must not restore it."""
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    inc.alarm_update_json = {
        "state": "pending",
        "at": datetime.now(UTC).isoformat(),
        "ts_update": 2,
        "alarm": {"title": None, "text": None, "address": REFINED, "lat": 47.53, "lng": 7.58},
        "fields": [],
    }
    await db_session.commit()
    await _login(client, editor)
    assert (await client.post(f"/api/incidents/{inc.id}/alarm-update/accept")).status_code == 200
    await _no_fit(client, address=ADDRESS)
    r = await client.post(f"/api/incidents/{inc.id}/alarm-update/undo")
    assert (r.json()["address"], r.json()["lat"], r.json()["address_pin"]) == (ADDRESS, None, "no_fit")


async def test_a_late_verdict_keeps_the_verdict_about_another_address(client, db_session, editor, monkeypatch):
    """«no_fit» for the refined B, then the delayed one for A: taking B still sets no guess."""

    async def geocode(_address):
        raise AssertionError("no geocode for an address without a fitting hit")

    monkeypatch.setattr(alarm_update, "geocode", geocode)
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _no_fit(client, address=REFINED)
    await _no_fit(client, address=ADDRESS)
    await _pending_update(db_session, inc, REFINED)
    await _login(client, editor)
    r = await client.post(f"/api/incidents/{inc.id}/alarm-update/accept")
    assert (r.json()["lat"], r.json()["address_pin"]) == (None, "no_fit")


async def test_the_forms_geocode_of_a_taken_address_is_a_guess(client, db_session, editor):
    """«Bearbeiten → Übernehmen» saves the form's first hit as a guess: a later «no_fit» takes it back."""
    inc = await _incident(db_session, lat=47.52, lng=7.57)
    await _login(client, editor)
    body = {"address": REFINED, "lat": GUESS[0], "lng": GUESS[1], "address_pin": "guess"}
    r = await client.patch(f"/api/incidents/{inc.id}", json=body)
    assert (r.status_code, r.json()["address_pin"]) == (200, "guess")
    await _no_fit(client, address=REFINED)
    await db_session.refresh(inc)
    assert (inc.lat, inc.address_pin) == (None, "no_fit")


async def test_the_forms_geocode_after_the_no_fit_saves_no_pin(client, db_session, editor):
    inc = await _incident(db_session, lat=47.52, lng=7.57)
    await _no_fit(client, address=REFINED)
    await _login(client, editor)
    body = {"address": REFINED, "lat": GUESS[0], "lng": GUESS[1], "address_pin": "guess"}
    r = await client.patch(f"/api/incidents/{inc.id}", json=body)
    assert (r.json()["address"], r.json()["lat"], r.json()["address_pin"]) == (REFINED, None, "no_fit")


async def test_the_removal_reads_later_than_a_review_from_a_fast_clock(client, db_session):
    ahead = datetime.now(UTC) + timedelta(minutes=5)
    inc = await _incident(
        db_session,
        lat=GUESS[0],
        lng=GUESS[1],
        address_pin="guess",
        map_workspace_json={"intakeReviewedAt": ahead.isoformat().replace("+00:00", "Z")},
    )
    await _no_fit(client)
    await db_session.refresh(inc)
    assert inc.address_pin_removed_at > ahead


async def test_a_handover_that_opened_from_the_alarm_takes_its_no_fit(client, db_session):
    """KP Rück opened the Einsatz before the Divera poll and took the alarm (`divera.update` with
    `opened`, alarm_update · owns_alarm): the alarm is the opener's own, its verdict applies."""
    from app import audit

    inc = Incident(
        title="Brand Gebäude",
        address=ADDRESS,
        source="kp-rueck",
        source_ref="7d1f0c9e-0000-4000-8000-000000000142",
        status="offen",
        started_at=datetime(2026, 12, 13, 2, 14, tzinfo=UTC),
        lat=GUESS[0],
        lng=GUESS[1],
        address_pin="guess",
    )
    db_session.add(inc)
    await db_session.flush()
    db_session.add(DiveraEmergency(divera_id=4713, title="Brand", is_taken=True, taken_incident_id=inc.id))
    await audit.append_event(
        db_session,
        incident_id=inc.id,
        op_type="divera.update",
        source="divera",
        payload={"opened": True, "divera_id": 4713},
    )
    await db_session.commit()

    await _no_fit(client, divera_id=4713)

    await db_session.refresh(inc)
    assert (inc.lat, inc.address_pin) == (None, "no_fit")


def test_each_removal_reads_later_than_the_one_before():
    """A tablet clock ahead of the server's: a second removal before server time catches up must
    still advance, or an open map keeps the second guess (incidentAlerts · withPinRemoval)."""
    ahead = datetime.now(UTC) + timedelta(minutes=5)
    ws = {"intakeReviewedAt": ahead.isoformat()}
    first = alarms_api._after_review(ws, None)
    assert alarms_api._after_review(ws, first) > first
