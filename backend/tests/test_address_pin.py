"""`address_pin` – «Adresse nicht eindeutig – kein Kartenpunkt» (fwo-divera mock pick B, 13.12.2026).

The alarm opens its Einsatz before the alerting system has geocoded the address, so this app
pins its own geocoder's first hit – often another house. When the alerting system then reports
that no hit fits (`address_pin: "no_fit"` on the milestone webhook), that guess is taken back and
the Einsatz says why it has no pin. A pin from the alarm or a person always stays.
"""

from datetime import UTC, datetime

import pytest

from app import alarms
from app.models import Incident

SECRET = "hook-secret-123"
GUESS = (47.5101, 7.5602)


@pytest.fixture(autouse=True)
def _secret(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "alarm_webhook_secret", SECRET)


async def _incident(db_session, **kw) -> Incident:
    inc = Incident(
        title="Brand Gebäude",
        address="Oberwil (BL), Mühlemattstrasse 37",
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


async def _no_fit(client):
    r = await client.post(
        "/api/alarms/milestones",
        json={"divera_id": 4711, "address_pin": "no_fit"},
        headers={"X-Webhook-Secret": SECRET},
    )
    assert r.status_code == 200, r.text
    assert r.json()["applied"] == 0


async def test_auto_open_marks_its_own_geocode_as_a_guess(db_session, session_factory, monkeypatch):
    async def geocode(_address):
        return GUESS

    monkeypatch.setattr(alarms, "geocode", geocode)
    # the alarm vocabulary lookup opens its own session (divera · active_vocabulary)
    monkeypatch.setattr("app.database.async_session_maker", session_factory)
    inc = await alarms.create_incident_from_alarm(
        db_session, source="divera", title="Brand Gebäude", address="Oberwil (BL), Mühlemattstrasse 37", divera_id=4711
    )
    assert (inc.lat, inc.lng, inc.address_pin) == (*GUESS, "guess")


async def test_no_fit_takes_back_the_guess(client, db_session):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (inc.lat, inc.lng, inc.address_pin) == (None, None, "no_fit")


async def test_no_fit_keeps_a_pin_from_the_alarm_or_a_person(client, db_session):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1])
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), float(inc.lng), inc.address_pin) == (*GUESS, "no_fit")


async def test_a_persons_pin_retires_the_guess(client, db_session, editor):
    inc = await _incident(db_session, lat=GUESS[0], lng=GUESS[1], address_pin="guess")
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200
    r = await client.patch(f"/api/incidents/{inc.id}", json={"lat": 47.52, "lng": 7.57})
    assert r.status_code == 200, r.text
    assert r.json()["address_pin"] is None
    await _no_fit(client)
    await db_session.refresh(inc)
    assert (float(inc.lat), inc.address_pin) == (47.52, "no_fit")
