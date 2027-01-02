"""A departure booked on the wrong Einsatz moves to the one the vehicle stands at
(app.vehicle_reassign). The vehicle leaves for the alarm the alerting system guessed (`guessed`)
and stands at an Einsatz somebody opened by hand (`real`)."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app import vehicle_presence as vp
from app.config import settings
from app.models import DeploymentConfig, Incident, JournalEntry
from app.traccar import VehiclePosition
from app.vehicle_reassign import correct_by_arrival

NOW = datetime.now(UTC).replace(microsecond=0)
LEFT = NOW - timedelta(minutes=10)
GUESSED, REAL, DEPOT = (46.9480, 7.4474), (46.9580, 7.4474), (46.9680, 7.4474)


@pytest.fixture(autouse=True)
def _clean_state():
    vp.reset_state()
    yield
    vp.reset_state()


@pytest.fixture
async def einsaetze(db_session):
    db_session.add(DeploymentConfig(id=1, config_json={"fleet": {"vehicles": [{"id": "tlf", "label": "TLF"}]}}))
    out = []
    for title, (lat, lng), ref in (("Sturmschaden", GUESSED, "a-1"), ("Ölspur", REAL, None)):
        out.append(
            Incident(
                title=title, source="dispatch" if ref else "manual", source_ref=ref, status="offen", lat=lat, lng=lng
            )
        )
    out[0].map_workspace_json = {"reportMeta": {"fahrzeuge": [{"id": "tlf", "ausgerueckt": LEFT.isoformat()}]}}
    db_session.add_all(out)
    await db_session.commit()
    return out


async def _tick(db, where, at: datetime) -> int:
    p = VehiclePosition(
        device_id=3,
        device_name="TLF",
        unique_id="tlf",
        status="online",
        latitude=where[0],
        longitude=where[1],
        last_update=at,
    )
    tick = await vp.observe(db, [p], at)
    await db.commit()
    tick.commit()
    return await correct_by_arrival(db, [p], at)


async def _stay(db, where, start: datetime, seconds: int = 90) -> int:
    return sum([await _tick(db, where, start + timedelta(seconds=s)) for s in range(0, seconds + 1, 30)])


async def _vehicle(db, incident) -> dict:
    await db.refresh(incident)
    meta = (incident.map_workspace_json or {}).get("reportMeta") or {}
    return next((v for v in meta.get("fahrzeuge") or [] if v["id"] == "tlf"), {})


async def _texts(db, incident) -> list[str]:
    q = select(JournalEntry).where(JournalEntry.incident_id == incident.id).order_by(JournalEntry.seq)
    return [r.row_json["text"] for r in (await db.execute(q)).scalars()]


async def test_the_departure_moves_to_where_the_vehicle_arrives(db_session, einsaetze):
    guessed, real = einsaetze
    await _tick(db_session, DEPOT, LEFT)
    arrived = LEFT + timedelta(minutes=5)
    assert await _stay(db_session, REAL, arrived) == 1

    assert await _vehicle(db_session, guessed) == {
        "id": "tlf",
        "gps": {"zone": "away", "fahrten": 0, "movedTo": str(real.id), "movedLeft": LEFT.isoformat()},
    }
    row = await _vehicle(db_session, real)
    assert (row["ausgerueckt"], row["vorOrt"]) == (LEFT.isoformat(), arrived.isoformat())
    [correction] = await _texts(db_session, guessed)
    assert correction.startswith("TLF nicht hier: «ausgerückt ") and correction.endswith("zum Einsatz «Ölspur»")
    texts = await _texts(db_session, real)
    assert texts[0] == "TLF vor Ort" and texts[1].startswith("TLF ausgerückt ") and len(texts) == 2
    # the next ticks find nothing left to move
    assert await _stay(db_session, REAL, arrived + timedelta(minutes=2)) == 0


async def test_an_einsatz_opened_while_the_vehicle_is_already_there_gets_the_departure(db_session, einsaetze):
    """Opened by hand minutes after the departure: the first reading is already «on scene». It
    counts once it held; a vehicle that only passes does not."""
    guessed, real = einsaetze
    first = LEFT + timedelta(minutes=3)
    assert await _stay(db_session, REAL, first, 150) == 0
    assert await _tick(db_session, REAL, first + timedelta(seconds=180)) == 1
    row = await _vehicle(db_session, real)
    assert row["ausgerueckt"] == LEFT.isoformat() and "vorOrt" not in row  # nobody knows when it came


async def test_a_vehicle_that_only_passes_moves_nothing(db_session, einsaetze):
    guessed, _ = einsaetze
    first = LEFT + timedelta(minutes=3)
    await _tick(db_session, REAL, first)
    assert await _stay(db_session, GUESSED, first + timedelta(seconds=30), 240) == 0
    assert (await _vehicle(db_session, guessed))["ausgerueckt"] == LEFT.isoformat()


@pytest.mark.parametrize(
    "booked",
    [
        {"manual": True},
        {"vorOrt": (LEFT + timedelta(minutes=2)).isoformat()},  # it was there, then drove on
        {"zurueck": (LEFT + timedelta(minutes=2)).isoformat()},  # that trip had ended
    ],
)
async def test_these_times_stay_where_they_are(db_session, einsaetze, booked):
    guessed, real = einsaetze
    before = {"id": "tlf", "ausgerueckt": LEFT.isoformat(), **booked}
    guessed.map_workspace_json = {"reportMeta": {"fahrzeuge": [before]}}
    await db_session.commit()
    await _tick(db_session, DEPOT, LEFT)
    assert await _stay(db_session, REAL, LEFT + timedelta(minutes=5)) == 0
    assert await _vehicle(db_session, guessed) == before
    assert "ausgerueckt" not in await _vehicle(db_session, real)


async def test_times_typed_at_the_real_einsatz_stay(db_session, einsaetze):
    guessed, real = einsaetze
    typed = {"id": "tlf", "ausgerueckt": (LEFT + timedelta(minutes=1)).isoformat(), "manual": True}
    real.map_workspace_json = {"reportMeta": {"fahrzeuge": [typed]}}
    await db_session.commit()
    await _tick(db_session, DEPOT, LEFT)
    assert await _stay(db_session, REAL, LEFT + timedelta(minutes=5)) == 1
    assert "ausgerueckt" not in await _vehicle(db_session, guessed)
    assert (await _vehicle(db_session, real))["ausgerueckt"] == typed["ausgerueckt"]


async def test_an_arrival_typed_at_the_real_einsatz_stays_and_the_departure_joins_it(db_session, einsaetze):
    guessed, real = einsaetze
    typed = {"id": "tlf", "vorOrt": (LEFT + timedelta(minutes=4)).isoformat(), "manual": True}
    real.map_workspace_json = {"reportMeta": {"fahrzeuge": [typed]}}
    await db_session.commit()
    await _tick(db_session, DEPOT, LEFT)
    assert await _stay(db_session, REAL, LEFT + timedelta(minutes=5)) == 1
    row = await _vehicle(db_session, real)
    assert (row["ausgerueckt"], row["vorOrt"], row["manual"]) == (LEFT.isoformat(), typed["vorOrt"], True)


@pytest.fixture
def report(client, monkeypatch):
    """The alerting system reports times of the TLF for the alarm it guessed."""
    monkeypatch.setattr(settings, "alarm_webhook_secret", "hook-secret-123")

    async def send(**times) -> int:
        body = {"source": "dispatch", "source_id": "a-1", "vehicles": [{"id": "tlf", **times}]}
        r = await client.post("/api/alarms/milestones", json=body, headers={"X-Webhook-Secret": "hook-secret-123"})
        assert r.status_code == 200
        return r.json()["applied"]

    return send


async def test_a_new_trip_after_the_move_counts_at_the_alarm_again(db_session, einsaetze, report):
    guessed, real = einsaetze
    await _tick(db_session, DEPOT, LEFT)
    await _stay(db_session, REAL, LEFT + timedelta(minutes=5))
    back, again, home = ((LEFT + timedelta(minutes=m)).isoformat() for m in (9, 12, 30))
    await report(zurueck=back)
    assert await report(ausgerueckt=again)
    assert await report(zurueck=home) == 1
    first, second = await _vehicle(db_session, real), await _vehicle(db_session, guessed)
    assert (first["ausgerueckt"], first["zurueck"]) == (LEFT.isoformat(), back)
    assert (second["ausgerueckt"], second["zurueck"]) == (again, home)


async def test_a_new_trip_never_reaches_the_other_einsatz_when_a_time_was_typed_here(db_session, einsaetze, report):
    guessed, real = einsaetze
    await _tick(db_session, DEPOT, LEFT)
    await _stay(db_session, REAL, LEFT + timedelta(minutes=5))
    row = {**await _vehicle(db_session, guessed), "vorOrt": LEFT.isoformat(), "manual": True}
    guessed.map_workspace_json = {"reportMeta": {"fahrzeuge": [row]}}
    await db_session.commit()
    await report(ausgerueckt=(LEFT + timedelta(minutes=12)).isoformat())
    assert (await _vehicle(db_session, real))["ausgerueckt"] == LEFT.isoformat()
    typed = await _vehicle(db_session, guessed)
    assert typed["vorOrt"] == LEFT.isoformat() and "movedTo" not in typed["gps"]


async def test_later_milestones_of_the_alarm_follow_the_vehicle(db_session, einsaetze, report):
    """The alerting system keeps reporting for the alarm it guessed: «zurück» reaches the real
    Einsatz, and a repeated «ausgerückt» does not come back at the guessed one."""
    guessed, real = einsaetze
    await _tick(db_session, DEPOT, LEFT)
    await _stay(db_session, REAL, LEFT + timedelta(minutes=5))

    back = (LEFT + timedelta(minutes=9)).isoformat()
    assert await report(zurueck=back) == 1
    assert await report(zurueck=back) == 0 and await report(ausgerueckt=LEFT.isoformat()) == 0
    assert set(await _vehicle(db_session, guessed)) == {"id", "gps"}
    assert (await _vehicle(db_session, real))["zurueck"] == back
    assert (await _texts(db_session, real))[-1].startswith("TLF zurück ")
    assert len(await _texts(db_session, guessed)) == 1

    # it drives to the guessed Einsatz after all: from there on its times count there again
    await _stay(db_session, GUESSED, LEFT + timedelta(minutes=20))
    assert (await _vehicle(db_session, guessed))["vorOrt"]
    assert await report(zurueck=(LEFT + timedelta(minutes=40)).isoformat()) == 1
    assert (await _vehicle(db_session, guessed))["zurueck"]


async def test_of_two_einsaetze_side_by_side_the_closer_one_gets_the_times(db_session, einsaetze):
    guessed, real = einsaetze
    beside = [
        Incident(title=f"Nebenan {i}", source="manual", status="offen", lat=REAL[0] + d, lng=REAL[1])
        for i, d in enumerate((0.0009, -0.0009))
    ]
    db_session.add_all(beside)
    await db_session.commit()
    await _tick(db_session, DEPOT, LEFT)
    # one reading earlier it is inside the ring of the neighbour to the north only
    await _tick(db_session, (REAL[0] + 0.0018, REAL[1]), LEFT + timedelta(seconds=270))
    assert await _stay(db_session, REAL, LEFT + timedelta(minutes=5)) == 1
    assert (await _vehicle(db_session, real))["ausgerueckt"] == LEFT.isoformat()
    for other in beside:
        assert "ausgerueckt" not in await _vehicle(db_session, other)
