"""The live link to KP Rück (app/kp_rueck_link): what goes out, what comes in, and the taps."""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from conftest import TEST_PIN
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import kp_rueck_link, live_link
from app.config import settings
from app.models import (
    Incident,
    JournalEntry,
    KpRueckDelivery,
    KpRueckLink,
    Personnel,
    PersonnelExternalIdentity,
)

CARD = "00000000-0000-4000-8000-0000000000c1"
SECRET = "k" * 32
ALARM_SECRET = "a" * 32
ADDRESS = "Teststrasse 12, 9999 Musterdorf"


class Rueck:
    """KP Rück's end of the link: what reached it, and what it answers."""

    def __init__(self, engine):
        self.got: list[live_link.Envelope] = []
        self.status = 200
        self.answer: dict = {"status": "linked", "incident": CARD, "number": 14}
        #: an answer that is not simply «yes, I have it»: (version, digest)
        self.holds: tuple[int, str] | None = None
        self.factory = async_sessionmaker(engine, expire_on_commit=False)
        self.start = datetime.now(UTC)

    def _answer(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://rueck.example.org/api/alarms/link"
        assert request.headers["X-Webhook-Secret"] == SECRET
        if self.status != 200:
            return httpx.Response(self.status)
        envelope = live_link.Envelope.model_validate(json.loads(request.content))
        self.got.append(envelope)
        have, digest = self.holds or (envelope.version, envelope.digest)
        return httpx.Response(200, json={"have": have, "digest": digest, **self.answer})

    async def tick(self, after: float = 0) -> None:
        now = self.start + timedelta(seconds=after)
        await kp_rueck_link.tick(self.factory, now=now, transport=httpx.MockTransport(self._answer))


@pytest.fixture
def rueck(engine, monkeypatch) -> Rueck:
    monkeypatch.setattr(settings, "kp_rueck_link", SECRET)
    monkeypatch.setattr(settings, "kp_rueck_alarm_url", "https://rueck.example.org/api/alarms")
    monkeypatch.setattr(settings, "kp_rueck_alarm_secret", "s" * 32)
    monkeypatch.setattr(settings, "alarm_webhook_secret", ALARM_SECRET)
    return Rueck(engine)


@pytest.fixture
async def signed_in(client, editor):
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": TEST_PIN})
    assert r.status_code == 200, r.text
    return client


async def _open(client, db, **more) -> str:
    body = {"title": "Wasser im Keller", "address": ADDRESS, "lat": 47.5, "lng": 7.5} | more
    r = await client.post("/api/incidents", json=body)
    assert r.status_code == 201, r.text
    # the card exists in KP Rück already (app/kp_rueck_send)
    await db.execute(update(KpRueckDelivery).values(state="sent"))
    await db.commit()
    return r.json()["id"]


async def _write(db, incident_id: str, **workspace) -> None:
    await db.execute(update(Incident).where(Incident.id == uuid.UUID(incident_id)).values(map_workspace_json=workspace))
    await db.commit()


def _from_rueck(incident_id: str, version: int = 1, **more) -> dict:
    """``digest``: the fingerprint KP Rück computed; here any text that changes with the state."""
    said = {"sender": "kp-rueck", "incident": CARD, "peer": incident_id, "version": version} | more
    return {"digest": str(said.get("state", ""))[:64]} | said


async def _say(client, body: dict) -> dict:
    r = await client.post("/api/alarms/link", json=body, headers={"X-Webhook-Secret": SECRET})
    assert r.status_code == 200, r.text
    return r.json()


async def _seen(client) -> dict | None:
    (row,) = (await client.get("/api/incidents")).json()
    return row["kp_rueck_link"]


async def _rows(db) -> list[str]:
    return [r["text"] for r in (await db.scalars(select(JournalEntry.row_json).order_by(JournalEntry.seq))).all()]


async def test_it_asks_then_says_its_state_once_connected(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _write(
        db_session,
        inc,
        reportMeta={
            "summary": "Keller ausgepumpt.",
            "einsatzleiter": "Muster Anna",
            "fahrzeuge": [{"id": "tlf", "vorOrt": "2026-12-01T19:10:00+00:00"}, {"id": "pio"}],
        },
    )
    await rueck.tick()
    hello = rueck.got[0]
    assert (str(hello.incident), hello.state, hello.place and hello.place.address) == (inc, None, ADDRESS)
    await rueck.tick(3)
    state = rueck.got[1].state
    assert state is not None and state.report is not None and state.leader is not None
    assert (state.report.summary, state.leader.name) == ("Keller ausgepumpt.", "Muster Anna")
    assert state.on_site_since == datetime(2026, 12, 1, 19, 10, tzinfo=UTC)
    await rueck.tick(6)
    assert len(rueck.got) == 2
    await rueck.tick(40)
    assert [e.version for e in rueck.got[1:]] == [1, 1]
    assert "Mit KP Rück verbunden (Einsatz 14)" in await _rows(db_session)


async def test_an_einsatz_nobody_used_here_says_nothing_of_a_rapport(signed_in, db_session, rueck):
    await _open(signed_in, db_session)
    await rueck.tick()
    await rueck.tick(3)
    assert rueck.got[1].state == live_link.State()


async def test_an_arrival_the_vehicles_recorded_goes_without_anybody_here(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _write(db_session, inc, reportMeta={"fahrzeuge": [{"id": "v1", "vorOrt": "2026-07-08T12:10:00Z"}]})
    await rueck.tick()
    await rueck.tick(3)
    assert rueck.got[1].state == live_link.State(on_site_since=datetime(2026, 7, 8, 12, 10, tzinfo=UTC))


async def test_a_leader_with_more_ids_than_the_link_takes_stops_nothing(signed_in, db_session, rueck):
    leader = Personnel(id=uuid.uuid4(), display_name="Muster Anna")
    db_session.add(leader)
    await db_session.flush()
    db_session.add_all(
        PersonnelExternalIdentity(personnel_id=leader.id, provider=f"liste{n:02}", external_id="1") for n in range(21)
    )
    inc = await _open(signed_in, db_session)
    await _write(db_session, inc, reportMeta={"einsatzleiter": "Muster Anna"})
    await rueck.tick()
    await rueck.tick(3)
    state = rueck.got[1].state
    assert state and state.leader and len(state.leader.ids) == live_link.IDS_MAX


async def test_a_card_that_never_speaks_turns_silent(signed_in, db_session, rueck):
    rueck.start = datetime.now(UTC) - timedelta(minutes=5)
    await _open(signed_in, db_session)
    await rueck.tick()
    seen = await _seen(signed_in)
    assert seen and (seen["status"], seen["silent"]) == ("linked", True)


async def test_an_exercise_staging_and_the_switch_off_send_nothing(signed_in, db_session, rueck, monkeypatch):
    inc = await _open(signed_in, db_session, is_exercise=True)
    await rueck.tick()
    assert rueck.got == []
    assert (await _say(signed_in, _from_rueck(inc)))["status"] == "unknown"
    monkeypatch.setattr(settings, "kp_rueck_link", "")
    off = await signed_in.post("/api/alarms/link", json=_from_rueck(inc), headers={"X-Webhook-Secret": SECRET})
    assert off.status_code == 404


async def test_the_alarm_secret_opens_no_link_and_the_links_secret_no_alarm(signed_in, rueck, monkeypatch):
    body = _from_rueck(str(uuid.uuid4()))
    for headers in ({"X-Webhook-Secret": ALARM_SECRET}, {"X-Webhook-Secret": "x"}, {}):
        assert (await signed_in.post("/api/alarms/link", json=body, headers=headers)).status_code == 401
    assert (await signed_in.post(f"/api/alarms/link?secret={SECRET}", json=body)).status_code == 401
    alarm = {"source": "elz", "source_id": "1", "title": "Brand"}
    r = await signed_in.post("/api/alarms", json=alarm, headers={"X-Webhook-Secret": SECRET})
    assert r.status_code == 401
    # The Verwaltung stored the link's secret as the alarm secret: the link stays shut.
    monkeypatch.setattr(settings, "alarm_webhook_secret", SECRET)
    shut = await signed_in.post("/api/alarms/link", json=body, headers={"X-Webhook-Secret": SECRET})
    assert shut.status_code == 403


async def test_the_state_kp_rueck_lost_goes_again_and_above_what_it_holds(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await rueck.tick()
    rueck.status = 502
    await _write(db_session, inc, reportMeta={"summary": "erst"})
    await rueck.tick(3)
    await _write(db_session, inc, reportMeta={"summary": "dann"})
    await rueck.tick(4)
    assert len(rueck.got) == 1  # it waits after a fault
    rueck.status = 200
    rueck.holds = (40, "of another state")
    await rueck.tick(9)
    rueck.holds = None
    await rueck.tick(12)
    last = rueck.got[-1]
    assert last.version == 41 and last.state and last.state.report and last.state.report.summary == "dann"


async def test_the_end_goes_even_when_it_comes_before_the_connection(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _write(db_session, inc, reportMeta={"summary": "Fertig."})
    rueck.status = 502
    await rueck.tick()
    assert (await signed_in.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    rueck.status = 200
    await rueck.tick(60)
    await rueck.tick(63)
    assert rueck.got[-1].state is not None and rueck.got[-1].state.closed_at is not None


async def test_closed_while_the_answer_about_its_card_was_lost_it_still_says_its_end(signed_in, db_session, rueck):
    """The card was made in KP Rück, and nothing here knows: its delivery stays pending."""
    r = await signed_in.post("/api/incidents", json={"title": "Wasser im Keller", "address": ADDRESS})
    inc = r.json()["id"]
    await _write(db_session, inc, reportMeta={"summary": "Fertig."})
    assert (await signed_in.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    assert (await db_session.scalars(select(KpRueckDelivery.state))).all() == ["pending"]
    await rueck.tick()
    await rueck.tick(3)
    state = rueck.got[-1].state
    assert state and state.closed_at and state.report and state.report.summary == "Fertig."


async def test_another_card_decides_nothing_and_an_old_state_changes_no_number(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _say(signed_in, _from_rueck(inc, 2, state={"number": 7}))
    other = {"incident": str(uuid.uuid4())}
    assert (await _say(signed_in, _from_rueck(inc, 3, turn=5, released=True) | other))["status"] == "apart"
    await _say(signed_in, _from_rueck(inc, 1, state={"number": 3}))
    seen = await _seen(signed_in)
    assert seen and (seen["status"], seen["number"]) == ("linked", 7)


async def test_a_refused_card_and_an_answer_of_another_one_carry_no_decision(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await rueck.tick()
    await _say(signed_in, _from_rueck(inc, 1, turn=4))
    other = {"incident": str(uuid.uuid4())}
    refused = await _say(signed_in, _from_rueck(inc, 3, turn=5, released=True) | other)
    assert live_link.Answer.model_validate(refused) == live_link.Answer(status="apart")
    # The same in an answer: its card is asked about afresh, and nobody released this one.
    rueck.answer = {"status": "apart", "turn": 9, "released": True} | other
    await rueck.tick(60)
    rueck.answer = {"status": "linked", "incident": CARD, "number": 14}
    await rueck.tick(120)
    await rueck.tick(121)
    seen = await _seen(signed_in)
    assert seen and seen["status"] == "linked"


async def test_kp_rueck_connects_it_and_only_the_newest_state_counts(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    assert await _seen(signed_in) is None
    assert (await _say(signed_in, _from_rueck(inc, 2, state={"number": 7})))["status"] == "linked"
    assert (await _say(signed_in, _from_rueck(inc, 1, state={"number": 7, "closed_at": None})))["have"] == 2
    seen = await _seen(signed_in)
    assert seen and (seen["status"], seen["number"], seen["silent"]) == ("linked", 7, False)
    unknown = await _say(signed_in, _from_rueck(str(uuid.uuid4())))
    assert unknown["status"] == "unknown"


async def test_release_here_travels_and_an_older_envelope_does_not_undo_it(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _say(signed_in, _from_rueck(inc, state={"number": 7}))
    r = await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link", json={"released": True})
    assert r.status_code == 204, r.text
    assert (await _say(signed_in, _from_rueck(inc, 9, state={"number": 7})))["status"] == "apart"
    rueck.answer = {"status": "apart", "released": True, "turn": 1}
    await rueck.tick()
    await rueck.tick(60)
    assert [(e.released, e.turn) for e in rueck.got] == [(True, 1)]
    assert (await _seen(signed_in) or {})["status"] == "released"
    # «Wieder verbinden» in KP Rück is the later decision.
    assert (await _say(signed_in, _from_rueck(inc, 9, turn=2, state={"number": 7})))["status"] == "linked"
    rows = await _rows(db_session)
    assert rows[-2:] == ["Verbindung zu KP Rück gelöst", "Wieder mit KP Rück verbunden"]


async def test_the_devices_count_goes_along(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _say(signed_in, _from_rueck(inc, state={"number": 7}))
    body = {"report_open": 3, "leader": "Muster Anna"}
    assert (await signed_in.put(f"/api/incidents/{inc}/kp-rueck-link/derived", json=body)).status_code == 204
    await rueck.tick()
    state = rueck.got[-1].state
    assert state and state.report and state.leader
    assert (state.report.open, state.leader.name) == (3, "Muster Anna")
    assert (await _seen(signed_in) or {})["report_open"] == 3


async def test_a_card_that_is_gone_ends_the_connection_and_it_asks_again(signed_in, db_session, rueck):
    await _open(signed_in, db_session)
    await rueck.tick()
    rueck.answer = {"status": "unknown"}
    await rueck.tick(3)
    assert await _seen(signed_in) is None
    await rueck.tick(40)
    assert rueck.got[-1].place is not None and rueck.got[-1].state is None
    assert (await db_session.scalars(select(KpRueckLink.card_id))).all() == [None]


async def test_the_same_version_with_another_content_goes_again_above_it(signed_in, db_session, rueck):
    """KP Rück, or this app, came back from a backup: both count version 1, with different content."""
    inc = await _open(signed_in, db_session)
    await rueck.tick()
    await _write(db_session, inc, reportMeta={"summary": "nach dem Backup"})
    rueck.holds = (1, "of the state before the backup")
    await rueck.tick(3)
    rueck.holds = None
    await rueck.tick(6)
    assert [e.version for e in rueck.got[1:]] == [1, 2]
    await rueck.tick(9)
    assert len(rueck.got) == 3


async def test_it_says_which_content_it_holds_when_kp_rueck_was_restored(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _say(signed_in, _from_rueck(inc, 5, state={"number": 7}))
    answer = await _say(signed_in, _from_rueck(inc, 5, state={"number": 8}, digest="restored"))
    assert (answer["have"], answer["digest"]) != (5, "restored")
    answer = await _say(signed_in, _from_rueck(inc, 6, state={"number": 8}, digest="restored"))
    assert (answer["have"], answer["digest"]) == (6, "restored")


async def test_a_message_from_before_a_release_changes_nothing_after_the_reconnect(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _say(signed_in, _from_rueck(inc, state={"number": 7}))
    for released in (True, False):
        r = await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link", json={"released": released})
        assert r.status_code == 204, r.text
    other = str(uuid.uuid4())
    for card, turn in ((CARD, 2), (other, 0)):  # only the connected card hears what was decided
        late = await _say(signed_in, _from_rueck(inc, 9, incident=card, state={"number": 99}))
        assert (late["status"], late["turn"], late["released"]) == ("apart", turn, False)
    (link,) = (await db_session.scalars(select(KpRueckLink))).all()
    assert (str(link.card_id), link.card_number, link.in_version) == (CARD, 7, 0)
    # Another card than the connected one is refused, in both directions.
    assert (await _say(signed_in, _from_rueck(inc, 9, turn=2, incident=other)))["status"] == "apart"
    rueck.answer |= {"incident": other, "turn": 2}
    await rueck.tick()
    await rueck.tick(3)
    assert rueck.got[0].peer is not None and rueck.got[1].peer is None


async def test_an_exercise_after_all_is_withdrawn_also_after_an_outage_and_comes_back(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await rueck.tick()
    await rueck.tick(3)
    rueck.status = 502

    async def exercise(on: bool) -> None:
        await db_session.execute(update(Incident).values(is_exercise=on))
        await db_session.commit()

    await exercise(True)
    assert await _seen(signed_in) is None
    await rueck.tick(6)
    late = await _say(signed_in, _from_rueck(inc, 3, state={"number": 14}))
    assert (late["status"], late["withdrawn"], late["turn"]) == ("apart", True, 1)
    rueck.status = 200
    rueck.answer = {"status": "apart", "withdrawn": True, "turn": 1}
    await rueck.tick(30)
    await rueck.tick(90)
    assert [(e.withdrawn, e.turn, e.state, e.place) for e in rueck.got[2:]] == [(True, 1, None, None)]
    await exercise(False)
    rueck.answer = {"status": "linked", "incident": CARD, "number": 14, "turn": 2}
    await rueck.tick(93)
    await rueck.tick(96)
    assert [(e.withdrawn, e.turn) for e in rueck.got[3:]] == [(False, 2), (False, 2)]
    assert rueck.got[-1].state is not None


async def test_a_deleted_einsatz_is_withdrawn_and_keeps_no_value_here(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session, is_exercise=True)
    await db_session.execute(update(Incident).values(is_exercise=False))
    await db_session.commit()
    await rueck.tick()
    await _say(signed_in, _from_rueck(inc, state={"number": 14}))
    await db_session.execute(update(Incident).values(is_exercise=True))  # an Übung may be deleted
    await db_session.commit()
    assert (await signed_in.delete(f"/api/incidents/{inc}")).status_code == 204
    (link,) = (await db_session.scalars(select(KpRueckLink).execution_options(populate_existing=True))).all()
    assert (link.withdrawn, link.in_state, link.card_id) == (True, None, None)
    rueck.answer = {"status": "apart", "withdrawn": True, "turn": 1}
    await rueck.tick(3)
    assert (str(rueck.got[-1].incident), rueck.got[-1].withdrawn) == (inc, True)
    assert (await db_session.scalars(select(KpRueckLink.incident_id))).all() == []


@pytest.mark.parametrize(
    ("meta", "used"),
    [
        ({"remarks": "Schlüssel beim Abwart"}, True),
        ({"kontaktpersonNone": True}, True),
        ({"gerettete": {"personen": 0}}, True),
        ({"fahrzeuge": [{"id": "tlf", "manual": True, "ausgerueckt": "2026-12-01T19:01:00+00:00"}]}, True),
        ({"ausgeruecktAt": "2026-12-01T19:04:00+00:00"}, True),
        ({"ausgeruecktAt": "2026-12-01T19:04:00+00:00", "fahrzeuge": [{"id": "tlf"}]}, False),
        ({"alarmiertAt": "2026-12-01T19:00:00+00:00", "gruppen": [{"id": "a", "alarmedAt": "x"}]}, False),
        ({"remarks": " ", "kontaktpersonNone": False, "partnerContacts": []}, False),
    ],
)
async def test_any_field_somebody_filled_starts_the_rapport(signed_in, db_session, rueck, meta, used):
    inc = await _open(signed_in, db_session)
    await _write(db_session, inc, reportMeta=meta)
    await rueck.tick()
    await rueck.tick(3)
    state = rueck.got[1].state
    assert state is not None and (state.report is not None) is used


async def test_a_rapport_finished_after_months_still_goes(signed_in, db_session, rueck):
    inc = await _open(signed_in, db_session)
    await _write(db_session, inc, reportMeta={"summary": "Fertig."})
    await rueck.tick()
    await rueck.tick(3)
    long_ago = rueck.start - timedelta(days=60)
    await _say(signed_in, _from_rueck(inc, state={"number": 14, "closed_at": long_ago.isoformat()}))
    await db_session.execute(
        update(Incident).values(is_archived=True, status="closed", closed_at=long_ago, last_closed_at=long_ago)
    )
    await db_session.commit()
    await rueck.tick(6)
    sent = len(rueck.got)
    await db_session.execute(update(Incident).values(report_done_at=rueck.start))
    await db_session.commit()
    await rueck.tick(10)
    assert len(rueck.got) == sent + 1
    report = rueck.got[-1].state and rueck.got[-1].state.report
    assert report and report.done
    # Complete and long closed: no sign of life any more.
    await rueck.tick(3600)
    assert len(rueck.got) == sent + 1


async def test_many_at_once_go_in_batches_and_a_second_worker_sends_none_twice(signed_in, db_session, rueck):
    for n in range(live_link.BATCH + 3):
        await _open(signed_in, db_session, title=f"Baum {n}")
    answer, entered, go = rueck._answer, asyncio.Event(), asyncio.Event()

    async def slow(request: httpx.Request) -> httpx.Response:
        entered.set()
        await go.wait()
        return answer(request)

    first = asyncio.create_task(kp_rueck_link.tick(rueck.factory, now=rueck.start, transport=httpx.MockTransport(slow)))
    await entered.wait()
    await rueck.tick()  # the second worker, meanwhile: the three that are left
    assert len(rueck.got) == 3
    go.set()
    await first
    assert len({e.incident for e in rueck.got}) == len(rueck.got) == live_link.BATCH + 3


async def test_one_answer_that_cannot_be_kept_holds_back_no_other(signed_in, db_session, rueck, monkeypatch):
    for n in range(3):
        await _open(signed_in, db_session, title=f"Baum {n}")
    settle, failed = kp_rueck_link._settle, []

    async def once(db, sent, result, now):
        if not failed:
            failed.append(sent.incident)
            raise RuntimeError("Muster Anna")
        await settle(db, sent, result, now)

    monkeypatch.setattr(kp_rueck_link, "_settle", once)
    await rueck.tick()
    linked = await db_session.scalars(select(KpRueckLink.incident_id).where(KpRueckLink.card_id.is_not(None)))
    assert len(linked.all()) == 2
    await rueck.tick(live_link.CLAIM.total_seconds())
    assert {e.incident for e in rueck.got[3:]} >= set(failed)
