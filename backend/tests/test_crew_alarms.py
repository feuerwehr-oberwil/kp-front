"""Alarms, answers, receipts, availability and ringing by hand (docs/crew.md)."""

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

from app import credentials
from app.crew import alarms, availability, dispatch, snapshots
from app.crew.models import CrewAbsence, CrewAlarm, CrewMember, CrewReceipt, CrewSnapshot, CrewStatus
from app.models import Incident
from app.schemas import CrewConfig
from tests.crew_support import (
    GOOD_CHECKS,
    PROVIDER,
    bearer,
    device,
    group,
    person,
    set_key,
    sign_in,
    switch_on,
)
from tests.ov_support import login

URL = "/api/crew/sender/alarms/ruf-1"
ANSWERS_KEY = "answers-key-0123456789-abcdefghi"  # gitleaks:allow
#: what the page showed
LIVE = {"expected_mode": "live"}
DISPATCH_KEY = "dispatch-key-0123456789-abcdefgh"  # gitleaks:allow
NOW = datetime.now(UTC)


def _at(minutes: float) -> str:
    return (datetime.now(UTC) + timedelta(minutes=minutes)).isoformat()


def _alarm(*who: Any, **over: Any) -> dict[str, Any]:
    return {
        "rev": 1_800_000_000,
        "kind": "alarm",
        "mode": "live",
        "title": "Brand klein",
        "address": "Beispielweg 1",
        "text": "Rauch aus dem Keller",
        "lat": 47.5,
        "lng": 7.5,
        "group_keys": ["ag1"],
        "person_ids": [str(p.id) for p in who],
        "dispatched_at": _at(-1),
        **over,
    }


@pytest.fixture
async def crew(client, db_session):
    await switch_on(db_session)
    await set_key(db_session)
    return {n: await person(db_session, f"Muster {n.title()}", str(i)) for i, n in enumerate(("anna", "beat", "cleo"))}


async def _groups(db_session) -> None:
    """Anna is an officer; one alarm group of Anna and Beat, one of Cleo."""
    groups = [group("ag1", "0", "1"), group("ag2", "2"), group("officers", "0", kind="function")]
    doc = {"groups": [{"short": None, **g} for g in groups]}
    db_session.add(
        CrewSnapshot(kind="groups", provider=PROVIDER, generated_at=NOW, sha256="0" * 64, doc=doc, people={})
    )
    await db_session.flush()
    await snapshots.complete(db_session)
    await db_session.commit()


async def _put(client, body, url: str = URL) -> None:
    r = await client.put(url, json=body, headers=bearer())
    assert r.status_code == 204, r.text


# --- who sees an alarm ------------------------------------------------------------------------


async def test_a_member_never_reads_or_answers_somebody_elses_alarm(crew, client, db_session):
    anna, cleo = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["cleo"])
    await _put(client, _alarm(crew["anna"], crew["beat"]))
    assert [a["id"] for a in (await anna.get("/api/crew/alarms")).json()] == ["ruf-1"]
    assert (await cleo.get("/api/crew/alarms")).json() == []
    assert (await cleo.get("/api/crew/me")).json()["alarms_open"] == []
    for method, path, body in (
        ("GET", "/api/crew/alarms/ruf-1", None),
        ("PUT", "/api/crew/alarms/ruf-1/answer", {"answer": "coming", "at": _at(0)}),
    ):
        r = await cleo.request(method, path, json=body)
        assert (r.status_code, r.json()) == (404, {"detail": "Alarm nicht gefunden"})
    for path in ("/api/crew/alarms/ruf-1/answers", URL + "/answers"):
        assert (await anna.get(path)).status_code in (401, 403)


async def test_a_shadow_alarm_is_kept_but_no_phone_sees_it(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    await _put(client, _alarm(crew["anna"], mode="shadow"))
    assert (await anna.get("/api/crew/alarms")).json() == []
    assert (await anna.get("/api/crew/alarms/ruf-1")).status_code == 404
    r = await anna.put("/api/crew/alarms/ruf-1/answer", json={"answer": "coming", "at": _at(0)})
    assert r.status_code == 404
    kept = (await client.get(URL + "/answers", headers=bearer())).json()
    assert kept["mode"] == "shadow" and kept["counts"] == {"coming": 0, "not_coming": 0, "open": 1}


async def test_an_alarm_opens_no_einsatz(crew, client, db_session):
    await _put(client, _alarm(crew["anna"]))
    assert (await db_session.execute(select(func.count()).select_from(Incident))).scalar_one() == 0


# --- the revisions ----------------------------------------------------------------------------


async def test_the_higher_revision_wins_and_nobody_loses_an_alarm(crew, client, db_session):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await _put(client, _alarm(crew["anna"], title="Zuerst"))
    # a restarted sender names the later group only
    await _put(client, _alarm(crew["beat"], rev=1_800_000_005, title="Danach"))
    await _put(client, _alarm(crew["anna"], rev=1_800_000_003, title="Zu spät"))
    await _put(client, _alarm(crew["anna"], rev=1_800_000_005, title="Nochmals"))
    for phone in (anna, beat):
        got = (await phone.get("/api/crew/alarms/ruf-1")).json()
        assert (got["title"], got["rev"], got["counts"]["open"]) == ("Danach", 1_800_000_005, 2)


async def test_a_shadow_copy_and_a_late_revision_add_nobody(crew, client, db_session):
    anna, beat, cleo = [await sign_in(db_session, crew[n]) for n in ("anna", "beat", "cleo")]
    await _put(client, _alarm(crew["anna"]))
    await _put(client, _alarm(crew["beat"], rev=1_800_000_009, mode="shadow", title="Probe"))
    await _put(client, _alarm(crew["cleo"], rev=1_799_999_999, title="Zu spät"))
    got = (await anna.get("/api/crew/alarms/ruf-1")).json()
    assert (got["title"], got["counts"]["open"]) == ("Brand klein", 1)
    assert [(await p.get("/api/crew/alarms/ruf-1")).status_code for p in (beat, cleo)] == [404, 404]


async def test_from_shadow_to_live_is_a_new_list(crew, client, db_session):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await _put(client, _alarm(crew["anna"], crew["cleo"], mode="shadow"))
    await _put(client, _alarm(crew["beat"], rev=1_800_000_001))
    assert (await anna.get("/api/crew/alarms/ruf-1")).status_code == 404
    assert (await beat.get("/api/crew/alarms/ruf-1")).json()["counts"]["open"] == 1


@pytest.mark.parametrize("order", [("shadow", "live"), ("live", "shadow")])
async def test_live_wins_over_a_shadow_copy_of_the_same_revision(crew, client, db_session, order):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    copies = {"shadow": _alarm(crew["beat"], mode="shadow", title="Probe"), "live": _alarm(crew["anna"])}
    for mode in order:
        await _put(client, copies[mode])
    assert (await anna.get("/api/crew/alarms/ruf-1")).json()["title"] == "Brand klein"
    assert (await beat.get("/api/crew/alarms/ruf-1")).status_code == 404


async def test_only_a_running_alarm_waits_for_an_answer(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    await _put(client, _alarm(crew["anna"]))
    await _put(client, _alarm(crew["anna"], kind="test", dispatched_at=_at(-30)), URL + "-test")
    await _put(client, _alarm(crew["anna"], dispatched_at=_at(-60 * 24)), URL + "-gestern")

    async def _open() -> list[str]:
        return [a["id"] for a in (await anna.get("/api/crew/me")).json()["alarms_open"]]

    assert await _open() == ["ruf-1"]
    await _put(client, _alarm(crew["anna"], rev=1_800_000_009, kind="standdown", closed_at=_at(0)))
    assert await _open() == []
    assert len((await anna.get("/api/crew/alarms")).json()) == 3


async def test_a_long_message_and_an_unknown_person_do_not_stop_an_alarm(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    body = _alarm(crew["anna"], text="x" * 20_000, title="T" * 500, group_keys=["gibt-es-nicht"])
    await _put(client, {**body, "person_ids": [*body["person_ids"], str(uuid.uuid4())]})
    got = (await anna.get("/api/crew/alarms/ruf-1")).json()
    assert len(got["text"]) == 20_000 and got["groups"] == []


# --- answers ----------------------------------------------------------------------------------


async def test_the_newest_press_wins_in_any_order(crew, client, db_session):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await _put(client, _alarm(crew["anna"], crew["beat"], crew["cleo"]))

    async def _answer(phone, answer: str, minutes: float) -> dict:
        return (await phone.put("/api/crew/alarms/ruf-1/answer", json={"answer": answer, "at": _at(minutes)})).json()

    assert (await _answer(anna, "coming", -2))["my_answer"] == "coming"
    assert (await _answer(anna, "not_coming", -5))["my_answer"] == "coming"  # out of an offline queue
    got = await _answer(beat, "coming", -1)
    assert got["counts"] == {"coming": 2, "not_coming": 0, "open": 1}
    # a clock one day ahead must not hold the answer
    await _answer(anna, "coming", 60 * 24)
    assert (await _answer(anna, "not_coming", 1))["my_answer"] == "not_coming"
    # after the end it still counts
    await _put(client, _alarm(crew["anna"], rev=1_800_000_009, closed_at=_at(0)))
    assert (await _answer(anna, "coming", 0))["my_answer"] == "coming"


async def test_a_repeated_answer_from_a_clock_ahead_does_not_beat_a_newer_one(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    await _put(client, _alarm(crew["anna"]))
    first = {"answer": "coming", "at": _at(60 * 24)}

    async def _press(body: dict) -> str:
        return (await anna.put("/api/crew/alarms/ruf-1/answer", json=body)).json()["my_answer"]

    assert await _press(first) == "coming"
    assert await _press({"answer": "not_coming", "at": _at(0)}) == "not_coming"
    assert await _press(first) == "not_coming"  # the phone did not hear that it was stored


@pytest.mark.parametrize("order", [("coming", "not_coming"), ("not_coming", "coming")])
async def test_two_answers_of_the_same_moment_end_the_same_in_any_order(crew, client, db_session, order):
    anna = await sign_in(db_session, crew["anna"])
    await _put(client, _alarm(crew["anna"]))
    at = _at(-1)
    for answer in order:
        r = await anna.put("/api/crew/alarms/ruf-1/answer", json={"answer": answer, "at": at})
    assert r.json()["my_answer"] == "not_coming"


async def test_only_an_officer_reads_the_names_of_who_comes(crew, client, db_session):
    await _groups(db_session)
    officer, crewman = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await _put(client, _alarm(*crew.values()))
    press = {"answer": "coming", "at": _at(0)}
    assert (await officer.put("/api/crew/alarms/ruf-1/answer", json=press)).json()["coming"] == ["Muster Anna"]
    answered = await crewman.put("/api/crew/alarms/ruf-1/answer", json=press)
    for r in (
        answered,
        await crewman.get("/api/crew/alarms"),
        await crewman.get("/api/crew/alarms/ruf-1"),
        await crewman.get("/api/crew/me"),
    ):
        body = r.json()
        alarm = body[0] if isinstance(body, list) else body.get("alarms_open", [body])[0]
        assert alarm["coming"] is None
        assert alarm["counts"] == {"coming": 2, "not_coming": 0, "open": 1}
        assert "Muster Anna" not in r.text and "Muster Cleo" not in r.text
    for path in ("/api/crew/alarms", "/api/crew/alarms/ruf-1"):
        body = (await officer.get(path)).json()
        assert (body[0] if isinstance(body, list) else body)["coming"] == ["Muster Anna", "Muster Beat"]


async def test_the_station_and_its_machines_read_the_answers(crew, client, db_session, editor):
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    await _put(client, _alarm(crew["anna"], crew["beat"]))
    await anna.put("/api/crew/alarms/ruf-1/answer", json={"answer": "coming", "at": _at(0)})
    receipt = {
        "alarm_id": "ruf-1",
        "rev": 1_800_000_000,
        "device_id": "phone-0001",
        "received_at": _at(0),
        "rang": True,
    }
    assert (await anna.post("/api/crew/receipts", json=[receipt])).json() == {"stored": 1, "unknown": [], "refused": []}

    assert (await client.get(URL + "/answers", headers=bearer(ANSWERS_KEY))).status_code == 403
    await set_key(db_session, "crew_answers_key", ANSWERS_KEY)
    assert (await client.get(URL + "/answers")).status_code == 401
    by_key = (await client.get(URL + "/answers", headers=bearer(ANSWERS_KEY))).json()
    # the key for the answers opens nothing else
    assert (await client.get("/api/crew/sender/directory", headers=bearer(ANSWERS_KEY))).status_code == 401
    assert (await client.put(URL, json=_alarm(), headers=bearer(ANSWERS_KEY))).status_code == 401
    await login(client, editor)
    assert (await client.get("/api/crew/alarms/ruf-1/answers")).json() == by_key
    rows = [(p["name"], p["answer"], p["received"], p["rev"], p["rang"]) for p in by_key["people"]]
    assert rows == [("Muster Anna", "coming", True, 1_800_000_000, True), ("Muster Beat", None, False, None, False)]


async def test_an_operator_sees_the_last_alarms_and_the_senders_mode(crew, client, db_session, editor):
    station, directory = "/api/crew/station/alarms", "/api/crew/sender/directory"
    anna = await sign_in(db_session, crew["anna"])
    await _put(client, _alarm(crew["anna"], crew["beat"]))
    await _put(client, _alarm(crew["cleo"], mode="shadow", dispatched_at=_at(-5)), URL + "-probe")
    await _put(client, _alarm(crew["anna"], dispatched_at=_at(-60 * 24 * 20)), URL + "-alt")
    await anna.put("/api/crew/alarms/ruf-1/answer", json={"answer": "coming", "at": _at(0)})
    assert (await anna.get(station)).status_code == 401
    assert [a["id"] for a in (await anna.get("/api/crew/alarms")).json()] == ["ruf-1", "ruf-1-alt"]

    await login(client, editor)
    assert (await client.get(directory, headers=bearer())).status_code == 200
    r = await client.get(station)
    assert "Muster" not in r.text and r.json()["sender"] is None
    assert [(a["id"], a["mode"], a["counts"]) for a in r.json()["alarms"]] == [
        ("ruf-1", "live", {"coming": 1, "not_coming": 0, "open": 1}),
        ("ruf-1-probe", "shadow", {"coming": 0, "not_coming": 0, "open": 1}),
    ]
    assert len((await client.get(station, params={"days": 30})).json()["alarms"]) == 3
    etag = None
    for said, mode in (("shadow", "shadow"), ("live", "live"), (None, "live"), ("nonsense", "live")):
        headers = {**bearer(), **({"X-Crew-Mode": said} if said else {}), **({"If-None-Match": etag} if etag else {})}
        r = await client.get(directory, headers=headers)
        assert r.status_code == (304 if etag else 200)
        etag = r.headers["etag"]
        sender = (await client.get(station)).json()["sender"]
        assert sender["mode"] == mode and sender["at"]


async def test_the_sender_counts_confirmed_phones_without_names(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    for n in (1, 2):
        await anna.put(f"/api/crew/devices/phone-000{n}", json=device())
    for rev in (1, 2, 3):
        await _put(client, _alarm(crew["anna"], crew["beat"], rev=rev))
    receipt = {"alarm_id": "ruf-1", "received_at": _at(0)}
    rows = [("phone-0001", 1, True), ("phone-0002", 2, False)]
    body = [{**receipt, "device_id": d, "rev": rev, "rang": rang} for d, rev, rang in rows]
    assert (await anna.post("/api/crew/receipts", json=body)).json()["stored"] == 2
    r = await client.get(URL + "/answers", headers=bearer())
    assert "Muster" not in r.text
    got = {p["person_id"]: (p["name"], p["received"], p["rev"], p["rang"], p["rang_rev"]) for p in r.json()["people"]}
    assert got == {
        str(crew["anna"].id): (None, True, 2, True, 1),
        str(crew["beat"].id): (None, False, None, False, None),
    }


async def test_a_receipt_counts_for_the_own_phone_and_waits_for_its_alarm(crew, client, db_session):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    await _put(client, _alarm(crew["anna"], crew["beat"]))
    receipt = {
        "alarm_id": "ruf-1",
        "rev": 1_800_000_000,
        "device_id": "phone-0001",
        "received_at": _at(0),
        "rang": True,
    }
    assert (await beat.post("/api/crew/receipts", json=[receipt])).json()["stored"] == 0
    r = await anna.post("/api/crew/receipts", json=[receipt, receipt, {**receipt, "alarm_id": "ruf-2"}])
    assert r.json()["unknown"] == ["ruf-2"]
    assert (await db_session.execute(select(func.count()).select_from(CrewReceipt))).scalar_one() == 1


@pytest.mark.parametrize("order", [(False, True), (True, False)])
@pytest.mark.parametrize("together", [True, False])
async def test_a_phone_that_rang_after_all_is_counted(crew, client, db_session, order, together):
    """The same phone and revision reports twice: that it rang holds, in either order."""
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    await _put(client, _alarm(crew["anna"]))
    first, second = (
        {"alarm_id": "ruf-1", "rev": 1_800_000_000, "device_id": "phone-0001", "received_at": _at(n - 5), "rang": rang}
        for n, rang in enumerate(order)
    )
    for body in ([first, second],) if together else ([first], [second]):
        r = await anna.post("/api/crew/receipts", json=body)
        assert r.json() == {"stored": len(body), "unknown": [], "refused": []}
    seen = (await client.get(URL + "/answers", headers=bearer())).json()["people"][0]
    assert (seen["rang"], seen["rang_rev"]) == (True, 1_800_000_000)
    # the time stays the one of the first word
    assert datetime.fromisoformat(seen["received_at"]) == datetime.fromisoformat(first["received_at"])


async def test_a_receipt_of_an_unknown_revision_or_phone_is_no_ringing(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    await _put(client, _alarm(crew["anna"]))
    receipt = {"alarm_id": "ruf-1", "device_id": "phone-0001", "received_at": _at(0), "rang": True}
    r = await anna.post(
        "/api/crew/receipts",
        json=[{**receipt, "rev": 7}, {**receipt, "rev": 1_800_000_000, "device_id": "phone-0009"}],
    )
    assert r.json() == {"stored": 0, "unknown": ["ruf-1"], "refused": ["phone-0009"]}
    answers = (await client.get(URL + "/answers", headers=bearer())).json()
    assert answers["people"][0]["rang"] is False
    # an earlier revision of this alarm still counts
    await _put(client, _alarm(crew["anna"], rev=1_800_000_002))
    r = await anna.post("/api/crew/receipts", json=[{**receipt, "rev": 1_800_000_000}])
    assert r.json() == {"stored": 1, "unknown": [], "refused": []}
    assert (await client.get(URL + "/answers", headers=bearer())).json()["people"][0]["rang"] is True


async def test_old_alarms_and_past_absences_are_deleted(crew, client, db_session):
    await _put(client, _alarm(crew["anna"]))
    await _put(client, _alarm(crew["anna"], dispatched_at=_at(-60 * 24 * 401)), URL + "-alt")
    for start, end in ((-3, -1), (-3, 1)):
        db_session.add(
            CrewAbsence(
                person_id=crew["anna"].id, starts_at=NOW + timedelta(days=start), ends_at=NOW + timedelta(days=end)
            )
        )
    await db_session.commit()
    await alarms.prune(db_session)
    await availability.prune(db_session)
    assert (await db_session.execute(select(CrewAlarm.id))).scalars().all() == ["ruf-1"]
    assert (await db_session.execute(select(func.count()).select_from(CrewAbsence))).scalar_one() == 1


# --- availability -----------------------------------------------------------------------------

H = timedelta(hours=1)


@pytest.mark.parametrize(
    ("row", "away", "fence", "want"),
    [
        (None, None, True, (True, "default")),
        ({"location": False, "location_at": NOW}, None, True, (False, "location")),
        # the phone no longer watches: its last «out» must not stand for ever
        ({"location": False, "location_at": NOW}, None, False, (True, "default")),
        # by hand with an end beats a newer fence, until it ends
        (
            {"manual": False, "manual_until": NOW + H, "manual_at": NOW - H, "location": True, "location_at": NOW},
            None,
            True,
            (False, "manual"),
        ),
        (
            {"manual": False, "manual_until": NOW - H, "manual_at": NOW - H, "location": True, "location_at": NOW},
            None,
            True,
            (True, "location"),
        ),
        # by hand without an end: the newer word holds
        (
            {"manual": True, "manual_at": NOW, "location": False, "location_at": NOW - H},
            None,
            True,
            (True, "manual"),
        ),
        (
            {"manual": True, "manual_at": NOW - H, "location": False, "location_at": NOW},
            None,
            True,
            (False, "location"),
        ),
        # a planned absence beats everything, but only while it runs
        ({"manual": True, "manual_until": NOW + H, "manual_at": NOW}, (-H, H), True, (False, "absence")),
        (None, (H, 2 * H), True, (True, "default")),
    ],
)
def test_which_word_on_availability_holds(row, away, fence, want):
    absences = [CrewAbsence(id=uuid.uuid4(), starts_at=NOW + away[0], ends_at=NOW + away[1])] if away else []
    got = availability.resolve(CrewStatus(**row) if row else None, absences, fence=fence, now=NOW)
    assert (got.available, got.source) == want


async def test_availability_over_the_api(crew, client, db_session, editor):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await anna.put("/api/crew/devices/phone-0001", json=device(checks={**GOOD_CHECKS, "location": True}))

    async def _say(available: bool, source: str, minutes: float, **more: Any) -> tuple[bool, str]:
        r = await anna.put(
            "/api/crew/status", json={"available": available, "source": source, "at": _at(minutes), **more}
        )
        return r.json()["available"], r.json()["source"]

    assert await _say(False, "location", -5) == (False, "location")
    assert await _say(True, "location", -9) == (False, "location")  # late
    assert await _say(True, "manual", -1) == (True, "manual")
    r = await anna.put("/api/crew/status", json={"available": True, "source": "location", "at": _at(0), "lat": 47.5})
    assert r.status_code == 422  # a place is refused, not dropped in silence

    status = (await anna.post("/api/crew/absences", json={"from": _at(-1), "to": _at(60)})).json()
    assert (status["available"], status["source"]) == (False, "absence")
    absence = status["absences"][0]["id"]
    assert (await beat.delete(f"/api/crew/absences/{absence}")).status_code == 404
    assert (await beat.get("/api/crew/me")).json()["status"]["available"] is True
    await login(client, editor)
    listed = {m["name"]: m["available"] for m in (await client.get("/api/crew/members")).json()}
    assert listed == {"Muster Anna": False, "Muster Beat": True, "Muster Cleo": True}
    assert (await anna.delete(f"/api/crew/absences/{absence}")).json()["source"] == "manual"
    for bad in ({"from": _at(5), "to": _at(1)}, {"from": _at(-9), "to": _at(-1)}):
        assert (await anna.post("/api/crew/absences", json=bad)).status_code == 422


async def test_a_repeated_status_from_a_clock_ahead_does_not_beat_a_newer_one(crew, client, db_session):
    anna = await sign_in(db_session, crew["anna"])
    first = {"available": False, "source": "manual", "at": _at(60 * 24)}

    async def _say(body: dict) -> bool:
        return (await anna.put("/api/crew/status", json=body)).json()["available"]

    assert await _say(first) is False
    assert await _say({**first, "available": True, "at": _at(0)}) is True
    assert await _say(first) is True
    at = _at(0)
    for order in ((True, False), (False, True)):
        assert [await _say({**first, "available": a, "at": at}) for a in order][-1] is False


async def test_who_is_there_names_for_officers_and_numbers_for_everybody(crew, client, db_session):
    await _groups(db_session)
    officer, crewman = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    await officer.put("/api/crew/devices/phone-0001", json=device())
    until = _at(60)
    say = {"available": False, "source": "manual", "at": _at(-5), "until": until}
    await crewman.put("/api/crew/status", json=say)

    r = await crewman.get("/api/crew/availability")
    assert r.json()["people"] is None and "Muster" not in r.text
    # Cleo has no phone and never said a word: not «available»
    assert [(g["key"], g["available"], g["away"], g["unknown"]) for g in r.json()["groups"]] == [
        ("ag1", 1, 1, 0),
        ("ag2", 0, 0, 1),
    ]
    got = (await officer.get("/api/crew/availability")).json()
    assert got["groups"] == r.json()["groups"]
    people = {p["name"]: p for p in got["people"]}
    assert {n: p["available"] for n, p in people.items()} == {
        "Muster Anna": True,
        "Muster Beat": False,
        "Muster Cleo": None,
    }
    beat = people["Muster Beat"]
    assert datetime.fromisoformat(beat["until"]) == datetime.fromisoformat(until) and beat["since"]


# --- the station's home area ------------------------------------------------------------------

SQUARE = [[7.0, 47.0], [7.1, 47.0], [7.1, 47.1], [7.0, 47.1], [7.0, 47.0]]


async def test_a_phone_reads_the_home_area_once(crew, client, db_session, editor):
    anna = await sign_in(db_session, crew["anna"])
    assert (await anna.get("/api/crew/me")).json()["home_area_version"] is None
    assert (await anna.get("/api/crew/home-area")).status_code == 404
    area = {"type": "MultiPolygon", "coordinates": [[SQUARE]]}
    await switch_on(db_session, homeArea=area)
    r = await anna.get("/api/crew/home-area")
    assert r.json()["area"] == area
    assert (await anna.get("/api/crew/me")).json()["home_area_version"] == r.json()["version"]
    same = await anna.get("/api/crew/home-area", headers={"If-None-Match": r.headers["etag"]})
    assert same.status_code == 304
    # The tablets of the station do not carry it with every start.
    await login(client, editor)
    assert (await client.get("/api/config")).json()["crew"] == {
        "enabled": True,
        "homeArea": None,
        "nextGroup": None,
    }


@pytest.mark.parametrize(
    ("area", "why"),
    [
        ({"type": "Polygon", "coordinates": [SQUARE[:-1]]}, "end where it starts"),
        ({"type": "Polygon", "coordinates": [[[7, 47], [7, 48], [7, 47]]]}, "at least 4"),
        ({"type": "Polygon", "coordinates": [[[2611000, 1262000]] * 4]}, "longitude, latitude"),
        ({"type": "Polygon", "coordinates": [[[7, 47]] * 4]}, "must have a size"),
        ({"type": "Polygon", "coordinates": [[[5, 45], [9, 45], [9, 47], [5, 45]]]}, "at most 1 degree"),
        ({"type": "Polygon", "coordinates": [[*SQUARE[:-1], *[[7.0, 47.05]] * 5000, SQUARE[0]]]}, "simplify"),
        ({"type": "Point", "coordinates": [7, 47]}, "Polygon"),
        ({"type": "Polygon", "coordinates": []}, "at least 1"),
    ],
)
def test_a_wrong_home_area_is_refused(area, why):
    with pytest.raises(ValidationError, match=why):
        CrewConfig.model_validate({"homeArea": area})


# --- ringing by hand --------------------------------------------------------------------------


@pytest.fixture
async def sender(crew, db_session, session_factory, monkeypatch):
    """The station's sender, as an answer from memory. Set ``answer`` to change it."""

    class Sender:
        answer = httpx.Response(
            200, json={"alarm_id": "crew-1", "rev": 1, "mode": "live", "phones": 2, "without_phone": 0}
        )
        got: list[httpx.Request] = []

    Sender.got = []

    def _handle(request: httpx.Request) -> httpx.Response:
        Sender.got.append(request)
        return Sender.answer

    real = httpx.AsyncClient
    monkeypatch.setattr(dispatch.httpx, "AsyncClient", lambda **kw: real(**kw, transport=httpx.MockTransport(_handle)))
    monkeypatch.setattr(dispatch, "TEST_DELAY_S", 0)
    dispatch.test_limiter.reset()
    monkeypatch.setattr(dispatch, "async_session_maker", session_factory, raising=False)
    await set_key(db_session, "crew_dispatch_url", "https://sender.example.org/api/crew/dispatch")
    await set_key(db_session, "crew_dispatch_key", DISPATCH_KEY)
    return Sender


async def test_a_test_alarm_rings_the_own_phone_only(crew, client, db_session, sender):
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    test = "/api/crew/devices/phone-0001/test"
    await anna.put("/api/crew/devices/phone-0001", json=device(push_token=None))
    assert (await anna.post(test, json=LIVE)).status_code == 409
    await anna.put("/api/crew/devices/phone-0001", json=device())
    assert (await beat.post(test, json=LIVE)).status_code == 404
    assert (await anna.post(test, json=LIVE)).status_code == 202
    for task in list(dispatch._inflight):
        await task
    (request,) = sender.got
    body = json.loads(request.content)
    assert request.headers["authorization"] == f"Bearer {DISPATCH_KEY}"
    assert body["kind"] == "test" and body["device_ids"] == ["phone-0001"]
    assert body["person_id"] == str(crew["anna"].id)  # the sender refuses when it knows another owner
    assert body["expected_mode"] == "live"
    assert "person_ids" not in body and "group_keys" not in body
    assert [(await anna.post(test, json=LIVE)).status_code for _ in range(3)] == [202, 202, 429]


@pytest.mark.parametrize("change", ["ended", "handed_on", "off", "no_token", "muted"])
async def test_a_test_alarm_checks_again_before_it_rings(crew, client, db_session, editor, sender, monkeypatch, change):
    monkeypatch.setattr(dispatch, "TEST_DELAY_S", 1)
    anna, beat = await sign_in(db_session, crew["anna"]), await sign_in(db_session, crew["beat"])
    mine = device()
    await anna.put("/api/crew/devices/phone-0001", json=mine)
    assert (await anna.post("/api/crew/devices/phone-0001/test", json=LIVE)).status_code == 202
    (task,) = dispatch._inflight
    if change == "ended":
        await login(client, editor)
        await client.delete(f"/api/crew/members/{crew['anna'].id}/phones")
    elif change == "handed_on":
        assert (await beat.put("/api/crew/devices/phone-0001", json=mine)).status_code == 200
    elif change == "off":
        await switch_on(db_session, enabled=False)
    elif change == "muted":
        await anna.put("/api/crew/devices/phone-0001", json={**mine, "muted": True})
        assert (await anna.post("/api/crew/devices/phone-0001/test", json=LIVE)).status_code == 409
    else:
        dead = {"devices": [{"device_id": "phone-0001", "push_token": mine["push_token"]}]}
        assert (await client.post("/api/crew/sender/dead-tokens", json=dead, headers=bearer())).is_success
    await task
    assert sender.got == []


@pytest.mark.parametrize(
    ("answer", "outcome"),
    [
        ({"phones": 2, "without_phone": 0}, "all"),
        ({"phones": 2, "without_phone": 1}, "partial"),
        ({"phones": 0, "without_phone": 3}, "none"),
        ({"phones": 0, "without_phone": 0}, "none"),
        ({"phones": 2, "without_phone": 0, "mode": "shadow"}, "none"),
    ],
)
async def test_an_alarm_by_hand_says_to_whom_it_was_not_sent(crew, client, db_session, editor, sender, answer, outcome):
    await _groups(db_session)
    await _on_the_list(db_session, crew["cleo"])
    sender.answer = httpx.Response(200, json={"alarm_id": "crew-1", "rev": 1, "mode": "live", **answer})
    await login(client, editor)
    order = {"expected_mode": "live", "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag2"]}
    got = (await client.post("/api/crew/dispatch", json=order)).json()
    assert (got["outcome"], got["without_phone"]) == (outcome, answer["without_phone"])
    assert got["not_on_list"] == 0


async def _on_the_list(db_session, *who: Any) -> None:
    db_session.add_all(CrewMember(person_id=p.id, rings=True) for p in who)
    await db_session.commit()


async def test_an_alarm_by_hand_counts_who_is_not_on_the_list(crew, client, db_session, editor, sender):
    await _groups(db_session)
    await _on_the_list(db_session, crew["anna"])
    await login(client, editor)
    order = {"expected_mode": "live", "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag1"]}
    beat, cleo = str(crew["beat"].id), str(crew["cleo"].id)
    for n, (who, missing) in enumerate((([], 1), ([beat], 1), ([beat, cleo], 2))):
        body = {**order, "external_ref": f"nachalarm-x{n}", "person_ids": who}
        got = (await client.post("/api/crew/dispatch", json=body)).json()
        assert (got["outcome"], got["not_on_list"]) == ("partial", missing)
    # switched off by the member: counted like the others
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device(muted=True))
    assert (await client.post("/api/crew/dispatch", json=order)).json()["not_on_list"] == 2
    await anna.put("/api/crew/devices/phone-0001", json=device(muted=False))
    # a member the file names and the roster does not have
    row = await db_session.get(CrewSnapshot, "groups")
    row.doc = {"groups": [{"short": None, **group("ag1", "0", "77")}]}
    await db_session.commit()
    got = (await client.post("/api/crew/dispatch", json=order)).json()
    assert (got["outcome"], got["not_on_list"]) == ("partial", 1)


async def test_whom_the_sender_left_out_stays_counted(crew, client, db_session, editor, sender):
    """It may still ring by an older list than ours."""
    await _groups(db_session)
    await _on_the_list(db_session, crew["anna"], crew["beat"])
    await login(client, editor)
    order = {**LIVE, "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag1"]}
    result = {"alarm_id": "crew-1", "rev": 1, "mode": "live", "phones": 1, "without_phone": 0}
    sender.answer = httpx.Response(200, json={**result, "not_on_list": 1})
    got = (await client.post("/api/crew/dispatch", json=order)).json()
    assert (got["outcome"], got["not_on_list"]) == ("partial", 1)


@pytest.mark.parametrize("answer", [{"mode": "shadow"}, {"detail": {"mode": "shadow"}}])
async def test_a_sender_in_another_mode_sends_nothing_and_the_page_learns_it(
    crew, client, db_session, editor, sender, answer
):
    await _groups(db_session)
    await login(client, editor)
    order = {"external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag2"]}
    assert (await client.post("/api/crew/dispatch", json=order)).status_code == 422
    assert sender.got == []
    sender.answer = httpx.Response(409, json=answer)
    r = await client.post("/api/crew/dispatch", json={**order, **LIVE})
    assert r.status_code == 409
    assert (r.json()["detail"]["code"], r.json()["detail"]["mode"]) == ("crew_sender_mode", "shadow")


async def test_one_reference_is_one_set_of_people(crew, client, db_session, editor, sender):
    """The sender would answer with the first result, and the further group would hear nothing."""
    await _groups(db_session)
    await login(client, editor)
    anna, beat = str(crew["anna"].id), str(crew["beat"].id)
    order = {**LIVE, "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag1", "ag2"]}
    order["person_ids"] = [anna]
    sender.answer = httpx.Response(500)  # the answer got lost, it may have rung
    assert (await client.post("/api/crew/dispatch", json=order)).status_code == 502
    for other in ({"group_keys": ["ag1"]}, {"person_ids": [anna, beat]}):
        r = await client.post("/api/crew/dispatch", json={**order, **other})
        assert (r.status_code, r.json()["detail"]["code"]) == (409, "crew_other_target")
    assert len(sender.got) == 1
    sender.answer = httpx.Response(200, json={"alarm_id": "crew-1", "mode": "live", "phones": 1, "without_phone": 0})
    again = {**order, "group_keys": ["ag2", "ag1"], "title": "Nachalarm 2"}
    assert (await client.post("/api/crew/dispatch", json=again)).status_code == 200
    further = {**order, "external_ref": "nachalarm-2", "group_keys": ["ag1"]}
    assert (await client.post("/api/crew/dispatch", json=further)).status_code == 200


async def test_a_repeated_alarm_by_hand_says_so(crew, client, db_session, editor, sender):
    await _groups(db_session)
    await login(client, editor)
    first = {"alarm_id": "crew-1", "rev": 1, "mode": "live", "phones": 2, "without_phone": 0}
    sender.answer = httpx.Response(200, json={**first, "repeated": True})
    order = {**LIVE, "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag2"]}
    got = (await client.post("/api/crew/dispatch", json=order)).json()
    assert (got["repeated"], got["phones"]) == (True, 2)


async def test_a_test_alarm_is_refused_when_the_sender_runs_differently(crew, client, db_session, sender):
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    test = "/api/crew/devices/phone-0001/test"
    assert (await anna.post(test, json={})).status_code == 422
    await client.get("/api/crew/sender/directory", headers={**bearer(), "X-Crew-Mode": "shadow"})
    r = await anna.post(test, json=LIVE)
    assert (r.status_code, r.json()["detail"]["mode"]) == (409, "shadow")
    assert not dispatch._inflight and sender.got == []
    assert (await anna.post(test, json={"expected_mode": "shadow"})).status_code == 202
    for task in list(dispatch._inflight):
        await task
    assert json.loads(sender.got[0].content)["expected_mode"] == "shadow"


@pytest.mark.parametrize(
    ("url", "environment", "allowed"),
    [
        ("https://sender.example.org/dispatch", "production", True),
        ("http://10.0.0.5:8000/dispatch", "development", False),
        ("http://sender.local/dispatch", "development", False),
        ("http://localhost:8000/dispatch", "development", True),
        ("http://127.0.0.1:8000/dispatch", "development", True),
        ("http://localhost:8000/dispatch", "production", False),
    ],
)
def test_the_dispatch_key_goes_over_https_only(monkeypatch, url, environment, allowed):
    monkeypatch.setenv("ENVIRONMENT", environment)
    # as from the environment, where no value is checked when it is set
    monkeypatch.setattr(dispatch, "credential", {"crew_dispatch_url": url, "crew_dispatch_key": DISPATCH_KEY}.get)
    assert dispatch.configured() is allowed
    if allowed:
        assert credentials.validate("crew_dispatch_url", url) == url
    else:
        with pytest.raises(credentials.CredentialRefusedError):
            credentials.validate("crew_dispatch_url", url)


async def test_an_alarm_by_hand_goes_to_the_sender(crew, client, db_session, editor, sender, caplog):
    order = {
        "expected_mode": "live",
        "external_ref": "nachalarm-1",
        "title": "Nachalarm",
        "address": "Beispielweg 1",
        "group_keys": ["ag2"],
    }
    assert (await client.post("/api/crew/dispatch", json=order)).status_code == 401
    await login(client, editor)
    await _groups(db_session)
    await _on_the_list(db_session, crew["cleo"])
    r = await client.post("/api/crew/dispatch", json=order)
    assert r.json() == {
        "alarm_id": "crew-1",
        "mode": "live",
        "phones": 2,
        "without_phone": 0,
        "not_on_list": 0,
        "repeated": False,
        "outcome": "all",
    }
    body = json.loads(sender.got[0].content)
    assert (body["kind"], body["external_ref"], body["group_keys"]) == ("alarm", "nachalarm-1", ["ag2"])
    assert body["expected_mode"] == "live"
    for answer, status in (
        (httpx.Response(422, json={"detail": "Not in the directory: ag2"}), 422),
        (httpx.Response(500), 502),
        (httpx.Response(409, json={"detail": "something else"}), 502),
        (httpx.Response(302, headers={"location": "https://evil.example.org"}), 502),
        (httpx.Response(200, text="<html>"), 502),
    ):
        sender.answer = answer
        assert (await client.post("/api/crew/dispatch", json=order)).status_code == status
    assert len(sender.got) == 6  # the redirect was not followed
    assert DISPATCH_KEY not in caplog.text and "Beispielweg" not in caplog.text
    assert (await client.post("/api/crew/dispatch", json={**order, "group_keys": []})).status_code == 422


async def test_without_a_sender_nobody_can_ring(crew, client, db_session, editor):
    anna = await sign_in(db_session, crew["anna"])
    await anna.put("/api/crew/devices/phone-0001", json=device())
    assert (await anna.post("/api/crew/devices/phone-0001/test", json=LIVE)).status_code == 503
    await login(client, editor)
    order = {"expected_mode": "live", "external_ref": "nachalarm-1", "title": "Nachalarm", "group_keys": ["ag2"]}
    assert (await client.post("/api/crew/dispatch", json=order)).status_code == 503
