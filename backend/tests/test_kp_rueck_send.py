"""An Einsatz opened by hand goes to KP Rück (app/kp_rueck_send)."""

import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from conftest import TEST_PIN
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import kp_rueck_send
from app.config import Settings, settings
from app.models import DiveraEmergency, Incident, JournalEntry, KpRueckDelivery

URL = "https://rueck.example.org/api/alarms"
ADDRESS = "Teststrasse 12, 9999 Musterdorf"


class Rueck:
    """KP Rück's intake: what reached it, and what it answers."""

    def __init__(self, engine):
        self.got: list[dict] = []
        self.status = 200
        self.factory = async_sessionmaker(engine, expire_on_commit=False)

    def _answer(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == URL and request.headers["X-Webhook-Secret"] == "s" * 32
        if self.status == 0:
            raise httpx.ConnectError("down", request=request)
        self.got.append(json.loads(request.content))
        return httpx.Response(self.status, json={"created": True})

    async def tick(self, after: float = 15) -> None:
        now = datetime.now(UTC) + timedelta(seconds=after)
        await kp_rueck_send.tick(self.factory, now=now, transport=httpx.MockTransport(self._answer))


@pytest.fixture
def rueck(engine, monkeypatch) -> Rueck:
    monkeypatch.setattr(settings, "kp_rueck_alarm_url", URL)
    monkeypatch.setattr(settings, "kp_rueck_alarm_secret", "s" * 32)
    return Rueck(engine)


@pytest.fixture
async def signed_in(client, editor):
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": TEST_PIN})
    assert r.status_code == 200, r.text
    return client


async def _open(client, **more) -> str:
    body = {"title": "Wasser im Keller", "address": ADDRESS, "lat": 47.5, "lng": 7.5} | more
    r = await client.post("/api/incidents", json=body)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _rows(db) -> list[str]:
    return [r["text"] for r in (await db.scalars(select(JournalEntry.row_json).order_by(JournalEntry.seq))).all()]


async def test_it_goes_once_with_the_contract_fields_only(signed_in, db_session, rueck):
    inc = await _open(
        signed_in, type="Elementarereignis", priority="LOW", text="Pumpe nötig", details_json={"contact": "X"}
    )
    await rueck.tick(after=0)
    assert rueck.got == []  # a slip can still be corrected
    await rueck.tick()
    await rueck.tick(after=60)
    (sent,) = rueck.got
    assert sent.pop("started_at")
    assert sent == {
        "source": "kp-front",
        "source_id": inc,
        "title": "Wasser im Keller",
        "text": "Pumpe nötig",
        "address": ADDRESS,
        "lat": 47.5,
        "lng": 7.5,
        "type": "elementarereignis",
        "priority": "LOW",
    }
    assert await _rows(db_session) == ["An KP Rück gesendet"]


async def test_an_exercise_stays_here_until_it_is_marked_real(signed_in, rueck):
    inc = await _open(signed_in, is_exercise=True)
    await rueck.tick(after=600)
    assert rueck.got == []
    await signed_in.patch(f"/api/incidents/{inc}", json={"is_exercise": False})
    await rueck.tick()
    assert [a["source_id"] for a in rueck.got] == [inc]


async def test_an_einsatz_marked_exercise_before_it_left_stays_here(signed_in, rueck):
    inc = await _open(signed_in)
    await signed_in.patch(f"/api/incidents/{inc}", json={"is_exercise": True})
    await rueck.tick(after=600)
    assert rueck.got == []


@pytest.mark.parametrize("source", ["divera", "kp-rueck", "leitstelle"])
async def test_an_alarms_einsatz_is_never_owed(db_session, rueck, source):
    inc = Incident(title="Brand", source=source, status="offen", started_at=datetime.now(UTC))
    db_session.add(inc)
    await db_session.flush()
    await kp_rueck_send.enqueue(db_session, inc)
    assert (await db_session.scalars(select(KpRueckDelivery))).all() == []


async def test_what_kp_rueck_handed_over_to_it_does_not_go_back(client, signed_in, db_session, rueck, monkeypatch):
    monkeypatch.setattr(settings, "alarm_webhook_secret", "front-secret")
    inc = await _open(signed_in)
    handover = {"source": "kp-rueck", "source_id": str(uuid.uuid4()), "title": "Wasser", "number": "14"}
    r = await client.post(
        "/api/alarms?secret=front-secret", json=handover | {"upstream_source": "kp-front", "upstream_id": inc}
    )
    # KP Rück's card came from this Einsatz: no second one opens here
    assert r.status_code == 200 and r.json() == {"incident_id": inc, "created": False}
    await rueck.tick()
    assert rueck.got == []


async def test_an_old_einsatz_typed_in_later_is_no_new_alarm(signed_in, rueck):
    await _open(signed_in, started_at=(datetime.now(UTC) - timedelta(days=3)).isoformat())
    await rueck.tick(after=600)
    assert rueck.got == []


async def test_without_an_address_it_waits_for_one_and_then_goes_anyway(signed_in, rueck):
    first = await _open(signed_in, address=None, lat=None, lng=None)
    await rueck.tick(after=60)
    assert rueck.got == []
    await signed_in.patch(f"/api/incidents/{first}", json={"address": ADDRESS})
    await rueck.tick(after=60)
    assert rueck.got[0]["address"] == ADDRESS
    await _open(signed_in, address=None, lat=None, lng=None)
    await rueck.tick(after=130)
    assert "address" not in rueck.got[1]


async def test_a_corrected_address_goes_again_under_the_same_id(signed_in, db_session, rueck):
    inc = await _open(signed_in)
    await rueck.tick()
    await signed_in.patch(f"/api/incidents/{inc}", json={"address": "Teststrasse 21, 9999 Musterdorf"})
    await rueck.tick(after=30)
    await rueck.tick(after=60)
    assert [(a["source_id"], a["address"][:14]) for a in rueck.got] == [(inc, ADDRESS[:14]), (inc, "Teststrasse 21")]
    assert await _rows(db_session) == ["An KP Rück gesendet", "Neue Adresse an KP Rück gesendet"]


async def test_kp_rueck_away_it_waits_longer_each_time_and_arrives(signed_in, db_session, rueck):
    await _open(signed_in)
    for rueck.status, after in ((0, 15), (502, 30), (403, 70)):
        await rueck.tick(after=after)
    row = (await db_session.scalars(select(KpRueckDelivery))).one()
    assert (row.state, row.attempts) == ("pending", 3)
    rueck.status, rueck.got = 200, []
    await rueck.tick(after=100)
    assert rueck.got == []  # not due yet
    await rueck.tick(after=140)
    assert len(rueck.got) == 1


@pytest.mark.parametrize(("status", "after"), [(0, 25 * 3600), (422, 30)])
async def test_it_gives_up_and_the_verlauf_says_so(signed_in, db_session, rueck, status, after):
    await _open(signed_in)
    rueck.status = status
    await rueck.tick()
    await rueck.tick(after=after)
    await rueck.tick(after=after + 600)
    row = (await db_session.scalars(select(KpRueckDelivery))).one()
    assert row.state == "failed"
    (text,) = await _rows(db_session)
    assert "KP Rück" in text


async def test_a_closed_einsatz_is_not_sent_late(signed_in, rueck):
    inc = await _open(signed_in)
    await signed_in.patch(f"/api/incidents/{inc}", json={"is_archived": True})
    await rueck.tick(after=600)
    assert rueck.got == []


async def test_an_attached_divera_alarm_goes_along(signed_in, db_session, rueck):
    inc = await _open(signed_in)
    db_session.add(DiveraEmergency(divera_id=4711, title="Wasser", is_taken=True, taken_incident_id=uuid.UUID(inc)))
    await db_session.commit()
    await rueck.tick()
    assert (rueck.got[0]["upstream_source"], rueck.got[0]["upstream_id"]) == ("divera", "4711")


async def test_it_is_off_unless_configured_and_on_staging(signed_in, db_session, rueck, monkeypatch):
    await _open(signed_in)
    monkeypatch.setenv("ENVIRONMENT", "staging")
    await rueck.tick(after=600)
    assert rueck.got == []
    monkeypatch.delenv("ENVIRONMENT")
    monkeypatch.setattr(settings, "kp_rueck_alarm_url", "")
    await _open(signed_in)
    assert len((await db_session.scalars(select(KpRueckDelivery))).all()) == 1


@pytest.mark.parametrize(
    ("url", "secret", "named"),
    [
        (URL, "", "KP_RUECK_ALARM_SECRET is missing"),
        ("", "x", "KP_RUECK_ALARM_URL is missing"),
        ("http://rueck.example.org/api/alarms", "x", "KP_RUECK_ALARM_URL is no https"),
        ("rueck.example.org", "x", "KP_RUECK_ALARM_URL is no https"),
    ],
)
def test_half_a_pair_or_an_open_address_starts_and_sends_nothing(caplog, url, secret, named):
    half = Settings(kp_rueck_alarm_url=url, kp_rueck_alarm_secret=secret)
    assert (half.kp_rueck_alarm_url, half.kp_rueck_alarm_secret) == ("", "")
    assert named in caplog.text


async def test_a_hand_over_between_two_tries_stops_the_next_one(client, signed_in, db_session, rueck, monkeypatch):
    monkeypatch.setattr(settings, "alarm_webhook_secret", "front-secret")
    inc = await _open(signed_in)
    rueck.status = 0
    await rueck.tick()
    handover = {"source": "kp-rueck", "source_id": str(uuid.uuid4()), "title": "Wasser", "number": "14"}
    handover |= {"upstream_source": "kp-front", "upstream_id": inc}
    assert (await client.post("/api/alarms?secret=front-secret", json=handover)).status_code == 200
    rueck.status = 200
    await rueck.tick(after=600)
    assert rueck.got == []
    assert (await db_session.scalars(select(KpRueckDelivery.state))).one() == "known"


@pytest.mark.parametrize("change", [{"is_archived": True}, {"is_exercise": True}, None])
async def test_a_change_after_the_query_still_stops_it(signed_in, db_session, rueck, monkeypatch, change):
    inc = await _open(signed_in)
    query = kp_rueck_send._next

    async def then_change(db, now):
        found = await query(db, now)
        await db.commit()
        row = await db_session.get(Incident, uuid.UUID(inc))
        if change is None:
            await db_session.delete(row)
        for key, value in (change or {}).items():
            setattr(row, key, value)
        await db_session.commit()
        return found

    monkeypatch.setattr(kp_rueck_send, "_next", then_change)
    await rueck.tick()
    assert rueck.got == []


async def test_the_demo_sends_nothing(signed_in, rueck, monkeypatch):
    await _open(signed_in)

    async def demo(_db) -> bool:
        return True

    monkeypatch.setattr(kp_rueck_send, "is_demo_deployment", demo)
    await rueck.tick(after=60)
    assert rueck.got == []
