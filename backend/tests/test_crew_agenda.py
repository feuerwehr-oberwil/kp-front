"""Termine, their calendar and messages (docs/crew.md)."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import httpx
import pytest
from sqlalchemy import select

from app.crew import agenda, calendar, dispatch, messages, snapshots
from app.crew.models import CrewMessage, CrewSnapshot
from app.crew.schemas import EventOut
from app.diagnostic_urls import redact_url_credentials
from app.models import PersonnelExternalIdentity
from tests.crew_support import (
    FIXTURES,
    SENDER_KEY,
    bearer,
    person,
    phone,
    publish,
    read_released,
    set_key,
    sign_in,
    switch_on,
)
from tests.ov_support import login

NOTICES_KEY = "notices-key-0123456789-abcdefghi"  # gitleaks:allow
MESSAGES_KEY = "messages-key-0123456789-abcdefgh"  # gitleaks:allow
PDF = b"%PDF-1.4 Musterdorf\n"
ZURICH = ZoneInfo("Europe/Zurich")


@pytest.fixture(autouse=True)
def _full_buckets():
    calendar.limiter.reset()
    messages.write_limiter.reset()


@pytest.fixture
async def crew(client, db_session, tmp_path):
    """Nine people and the example files of an exporter, read as they are."""
    await switch_on(db_session)
    who = {str(n): await person(db_session, f"Muster {n}", str(n)) for n in range(1, 10)}
    files = {k: (FIXTURES / f"{k}.json").read_bytes() for k in ("groups", "agenda")}
    await set_key(db_session, "station_index_source", publish(tmp_path, **files))
    attached = json.loads(files["agenda"])["events"][0]["attachments"][0]["url_path"]
    (tmp_path / attached).write_bytes(PDF)
    assert {v["state"] for k, v in (await snapshots.run(db_session)).items() if k in files} == {"applied"}
    return who


def _event(uid: str, *who: str, days: float = 7, **over: Any) -> dict[str, Any]:
    start = datetime.now(ZURICH) + timedelta(days=days)
    return {
        "uid": uid,
        "title": "Übung",
        "start": start.isoformat(),
        "end": (start + timedelta(hours=2)).isoformat(),
        "all_day": False,
        "place": "Beispielweg 1",
        "text": "",
        "cancelled": False,
        "attachments": [],
        "people": list(who),
        "notes": [],
        **over,
    }


# --- Termine ----------------------------------------------------------------------------------


async def test_a_member_reads_their_own_termine_and_only_their_own_line(crew, db_session):
    one, three, nine = [await sign_in(db_session, crew[n]) for n in ("1", "3", "9")]
    assert [e["title"] for e in (await one.get("/api/crew/events")).json()] == ["Übung"]
    r = await three.get("/api/crew/events")
    assert [(e["title"], e["note"]) for e in r.json()] == [
        ("Übung", None),
        ("Fahrschule", "Fahrlehrer · Fahrzeug 2 · 18:30–19:30"),
    ]
    assert "19:00–19:30" not in r.text  # the line of the other person
    assert "url_path" not in r.text and "people" not in r.json()[0]
    assert (await nine.get("/api/crew/events")).json() == []


async def test_an_attachment_opens_for_who_is_invited(crew, db_session, tmp_path):
    one, four = [await sign_in(db_session, crew[n]) for n in ("1", "4")]
    event = (await one.get("/api/crew/events")).json()[0]
    path = f"/api/crew/events/{event['uid']}/attachments/{event['attachments'][0]}"
    r = await one.get(path)
    assert r.content == PDF and r.headers["content-type"] == "application/pdf"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert (await four.get(path)).status_code == 404
    assert (await one.get(path + "x")).status_code == 404
    next(tmp_path.glob("aufgebot-*")).write_bytes(PDF + b"changed")
    assert (await one.get(path)).status_code == 502


async def test_an_attachment_never_redirects_out_of_the_folder(crew, db_session, monkeypatch):
    one = await sign_in(db_session, crew["1"])
    event = (await one.get("/api/crew/events")).json()[0]
    asked: list[str] = []

    async def _handle(self, request: httpx.Request) -> httpx.Response:
        asked.append(request.url.host)
        if len(asked) > 1:
            return httpx.Response(200, content=PDF, request=request)
        return httpx.Response(302, headers={"location": "https://evil.example.org/x.pdf"}, request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", _handle)
    await set_key(db_session, "station_index_source", "https://data.example.org/station/index.json")
    path = f"/api/crew/events/{event['uid']}/attachments/{event['attachments'][0]}"
    assert (await one.get(path)).status_code == 502 and asked == ["data.example.org"]


@pytest.mark.parametrize("path", ["../secret.pdf", "/etc/passwd", "https://evil.example.org/x.pdf", "a/../../b", ".."])
def test_an_attachment_stays_in_the_stations_folder(path):
    event = _event("a", "1", attachments=[{"name": "x.pdf", "url_path": path, "sha256": "0" * 64}])
    doc = {"schema": "agenda-snapshot/1", "generated_at": "2026-12-01T00:00:00+01:00", "provider": "musterdorf"}
    raw = json.dumps({**doc, "complete": True, "count": 1, "events": [event]}).encode()
    with pytest.raises(snapshots.SnapshotRefusedError):
        snapshots.parse("agenda", raw)


async def test_a_file_that_lost_coming_termine_is_held(client, db_session, tmp_path):
    await switch_on(db_session)
    past, coming = _event("alt", "1", days=-3), [_event(f"neu-{n}", "1", "2") for n in range(10)]

    async def _read(events: list[dict]) -> str:
        await set_key(db_session, "station_index_source", publish(tmp_path, agenda=events))
        return (await snapshots.run(db_session))["agenda"]["state"]

    assert await _read([past, *coming]) == "applied"
    assert await _read(coming) == "applied"  # what is over may go
    assert await _read(coming[:2]) == "held"
    assert await _read([]) == "held"
    assert await _read([{**e, "cancelled": True} for e in coming]) == "applied"


async def test_the_one_page_shows_what_is_next(client, db_session, tmp_path):
    await switch_on(db_session)
    anna = await person(db_session, "Muster Anna", "1")
    events = [_event(f"e{n}", "1", days=n) for n in range(-2, 8) if n]
    await set_key(db_session, "station_index_source", publish(tmp_path, agenda=events))
    await snapshots.run(db_session)
    me = (await (await sign_in(db_session, anna)).get("/api/crew/me")).json()
    assert [e["uid"] for e in me["next_events"]] == ["e1", "e2", "e3", "e4", "e5"]
    assert me["messages"] == [] and me["has_calendar"] is False


# --- the calendar -----------------------------------------------------------------------------


def _unfold(body: str) -> list[str]:
    return body.replace("\r\n ", "").split("\r\n")


async def test_the_calendar_has_the_own_termine_only(crew, db_session):
    three = await sign_in(db_session, crew["3"])
    url = (await three.post("/api/crew/calendar-token")).json()["url"]
    path = url[url.index("/api/") :]
    async with phone() as program:  # no cookie
        r = await program.get(path)
        assert r.headers["content-type"].startswith("text/calendar")
        lines = _unfold(r.text)
        assert [line for line in lines if line.startswith("UID:")] == [
            "UID:00000001-0000-4000-8000-000000000000",
            "UID:00000003-0000-4000-8000-000000000000",
        ]
        assert "DTSTART:20270112T180000Z" in lines
        about = next(line for line in lines if "Fahrlehrer" in line)
        assert about.startswith("DESCRIPTION:Fahrlehrer · Fahrzeug 2 · 18:30–19:30\\n\\nBitte")
        assert "19:00–19:30" not in r.text

        four = await sign_in(db_session, crew["4"])
        other = (await four.post("/api/crew/calendar-token")).json()["url"]
        body = (await program.get(other[other.index("/api/") :])).text
        assert "STATUS:CANCELLED" in body and body.count("BEGIN:VEVENT") == 2

        # the address opens nothing else, a new one ends it, and so does leaving the roster
        secret = path.rsplit("/", 1)[1].removesuffix(".ics")
        assert (await program.get("/api/crew/me", headers={"Cookie": f"crew_session={secret}"})).status_code == 401
        assert (await three.get("/api/crew/me")).json()["has_calendar"] is True
        new = (await three.post("/api/crew/calendar-token")).json()["url"]
        assert (await program.get(path)).status_code == 404
        assert (await program.get(new[new.index("/api/") :])).status_code == 200
        crew["3"].is_active = False
        await db_session.commit()
        assert (await program.get(new[new.index("/api/") :])).status_code == 404


async def test_a_termin_that_is_gone_is_cancelled_in_the_calendar_until_its_day(client, db_session, tmp_path):
    await switch_on(db_session)
    anna, beat = [await person(db_session, f"Muster {n}", str(i)) for i, n in ((1, "Anna"), (2, "Beat"))]
    phones = [await sign_in(db_session, who) for who in (anna, beat)]
    urls = [(await p.post("/api/crew/calendar-token")).json()["url"] for p in phones]
    many = [_event(f"e{n}", "1", "2") for n in range(20)]

    async def _read(events: list[dict]) -> tuple[list[set[str]], list[set[str]]]:
        """Per member: what the list shows, and what the calendar shows as cancelled."""
        await set_key(db_session, "station_index_source", publish(tmp_path, agenda=events))
        assert (await snapshots.run(db_session))["agenda"]["state"] == "applied"
        lists = [{e["uid"] for e in (await p.get("/api/crew/events")).json()} for p in phones]
        cancelled = []
        for url in urls:
            entries = _unfold((await client.get(url[url.index("/api/") :])).text)
            uids = [line[4:] for line in entries if line.startswith("UID:")]
            assert len(uids) == len(set(uids))
            states = [line for line in entries if line.startswith("STATUS:")]
            cancelled.append({u for u, s in zip(uids, states, strict=True) if s == "STATUS:CANCELLED"})
        return lists, cancelled

    everything = {e["uid"] for e in many}
    note = [{"external_id": "2", "text": "Fahrer"}]
    first = [{**many[0], "notes": note, "text": "Geheim"}, *many[1:]]
    assert await _read(first) == ([everything] * 2, [set()] * 2)
    # e0 is gone, and Beat is no longer expected at e1
    fewer = [{**many[1], "people": ["1"]}, *many[2:]]
    expected = ([everything - {"e0"}, everything - {"e0", "e1"}], [{"e0"}, {"e0", "e1"}])
    assert await _read(fewer) == expected
    # it stays so with the next file, and ends when they are expected again
    assert await _read([*fewer[:-1], {**fewer[-1], "title": "Neu"}]) == expected
    assert await _read(many) == ([everything] * 2, [set()] * 2)


async def _calendar_states(client, url: str) -> dict[str, str]:
    lines = _unfold((await client.get(url[url.index("/api/") :])).text)
    uids = [line[4:] for line in lines if line.startswith("UID:")]
    return dict(zip(uids, [line[7:] for line in lines if line.startswith("STATUS:")], strict=True))


async def test_a_new_publisher_cancels_the_old_termine_in_the_calendar(client, db_session, tmp_path):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1", anderswo="a-77"))
    url = (await member.post("/api/crew/calendar-token")).json()["url"]

    async def _read(provider: str, *events: dict) -> dict[str, str]:
        publish(tmp_path, agenda=list(events))
        doc = json.loads((tmp_path / "agenda.json").read_text())
        raw = json.dumps({**doc, "provider": provider}).encode()
        await set_key(db_session, "station_index_source", publish(tmp_path, agenda=raw))
        assert (await read_released(db_session))["agenda"]["state"] == "applied"
        return await _calendar_states(client, url)

    assert await _read("musterdorf", _event("alt", "1")) == {"alt": "CONFIRMED"}
    changed = {"alt": "CANCELLED", "neu": "CONFIRMED"}
    assert await _read("anderswo", _event("neu", "a-77")) == changed
    # it stays so with the next file of the new publisher
    assert await _read("anderswo", _event("neu", "a-77", title="Neu")) == changed


async def test_a_termin_of_two_publishers_is_cancelled_once(client, db_session, tmp_path):
    await switch_on(db_session)
    ids = {"zwei": "b-1", "drei": "c-1"}
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1", **ids))
    url = (await member.post("/api/crew/calendar-token")).json()["url"]
    day = datetime.now(ZURICH).replace(hour=0, minute=0, second=0, microsecond=0)
    # all day today, given as midnight to midnight: it stays until the day is over
    today = _event("gleich", "x", start=day.isoformat(), end=day.isoformat(), all_day=True)
    for provider, events in (
        ("musterdorf", [{**today, "people": ["1"]}, _event("da", "1")]),
        ("zwei", [_event("da", "b-1")]),
        ("musterdorf", [{**today, "people": ["1"]}, _event("da", "1")]),
        ("zwei", [{**today, "people": ["b-1"]}, _event("da", "b-1")]),
        ("drei", [_event("da", "c-1")]),
    ):
        publish(tmp_path, agenda=events)
        doc = json.loads((tmp_path / "agenda.json").read_text())
        raw = json.dumps({**doc, "provider": provider}).encode()
        await set_key(db_session, "station_index_source", publish(tmp_path, agenda=raw))
        assert (await read_released(db_session))["agenda"]["state"] == "applied"
    text = (await client.get(url[url.index("/api/") :])).text
    assert text.count("UID:gleich") == 1 and text.count("UID:da") == 1
    assert await _calendar_states(client, url) == {"gleich": "CANCELLED", "da": "CONFIRMED"}


async def test_a_cancelled_termin_leaves_the_calendar_when_its_day_is_over(client, db_session, tmp_path, monkeypatch):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    url = (await member.post("/api/crew/calendar-token")).json()["url"]
    day = (datetime.now(ZURICH) + timedelta(days=1)).replace(hour=9, minute=0, second=0, microsecond=0)
    gone = _event("weg", "1", start=day.isoformat(), end=(day + timedelta(hours=1)).isoformat())
    for events in ([gone, _event("da", "1")], [_event("da", "1")]):
        await set_key(db_session, "station_index_source", publish(tmp_path, agenda=events))
        await read_released(db_session)

    class Clock(datetime):
        shown = datetime.now(UTC)

        @classmethod
        def now(cls, tz=None):
            return cls.shown.astimezone(tz)

    monkeypatch.setattr(agenda, "datetime", Clock)
    Clock.shown = day + timedelta(hours=5)  # over, but still the same day
    assert await _calendar_states(client, url) == {"weg": "CANCELLED", "da": "CONFIRMED"}
    Clock.shown = day + timedelta(hours=15, minutes=1)
    assert await _calendar_states(client, url) == {"da": "CONFIRMED"}


async def test_the_member_switches_the_calendar_address_off(crew, client, db_session):
    three = await sign_in(db_session, crew["3"])
    url = (await three.post("/api/crew/calendar-token")).json()["url"]
    assert (await three.delete("/api/crew/calendar-token")).status_code == 204
    assert (await client.get(url[url.index("/api/") :])).status_code == 404
    assert (await three.get("/api/crew/me")).json()["has_calendar"] is False
    assert (await three.delete("/api/crew/calendar-token")).status_code == 204


async def test_a_lost_phone_takes_the_calendar_address_with_it(crew, client, db_session, editor):
    three = await sign_in(db_session, crew["3"])
    url = (await three.post("/api/crew/calendar-token")).json()["url"]
    await login(client, editor)
    assert (await client.delete(f"/api/crew/members/{crew['3'].id}/phones")).status_code == 204
    assert (await client.get(url[url.index("/api/") :])).status_code == 404


def test_what_is_over_is_not_kept_as_removed():
    old = {"events": [_event("alt", "1", days=-2), _event("neu", "1")]}
    new: dict[str, Any] = {"events": []}
    snapshots._keep_removed(old, {"1": "anna"}, new, {}, datetime.now(UTC))
    assert [e["uid"] for e in new["removed"]] == ["neu"]


def test_the_calendar_address_never_reaches_a_log():
    line = 'GET /api/crew/calendar/abc-DEF_123.ics HTTP/1.1" 200'
    assert redact_url_credentials(line) == 'GET /api/crew/calendar/<redacted> HTTP/1.1" 200'


def _ics(**over: Any) -> list[str]:
    event = {**_event("a@b", "1"), "note": None, **over}
    body = calendar.render([EventOut.model_validate(event)], datetime(2026, 12, 1, tzinfo=UTC))
    assert body.endswith("END:VCALENDAR\r\n") and "\n" not in body.replace("\r\n", "")
    assert all(len(line.encode()) <= 75 for line in body.split("\r\n"))
    return _unfold(body)


@pytest.mark.parametrize("end", ["2027-03-28T23:59:00+02:00", "2027-03-29T00:00:00+02:00"])
def test_an_all_day_termin_ends_the_day_after(end):
    lines = _ics(all_day=True, start="2027-03-27T00:00:00+01:00", end=end)
    assert "DTSTART;VALUE=DATE:20270327" in lines and "DTEND;VALUE=DATE:20270329" in lines


def test_an_all_day_termin_with_equal_times_is_one_day():
    at = "2027-03-27T00:00:00+01:00"
    lines = _ics(all_day=True, start=at, end=at)
    assert "DTSTART;VALUE=DATE:20270327" in lines and "DTEND;VALUE=DATE:20270328" in lines


def test_the_calendar_text_is_escaped_and_folded():
    lines = _ics(title="A; B, C \\ D", text="Zeile 1\r\nEND:VEVENT\x07", place="Ü" * 200)
    assert "SUMMARY:A\\; B\\, C \\\\ D" in lines
    assert "DESCRIPTION:Zeile 1\\nEND:VEVENT" in lines and lines.count("END:VEVENT") == 1
    assert "LOCATION:" + "Ü" * 200 in lines


# --- messages ---------------------------------------------------------------------------------


@pytest.fixture
def told(monkeypatch) -> list[dict[str, Any]]:
    """What the sender was asked to push."""
    orders: list[dict[str, Any]] = []
    monkeypatch.setattr(dispatch, "configured", lambda: True)
    monkeypatch.setattr(dispatch, "in_background", lambda body, delays: orders.append(body))
    return orders


async def test_only_officers_write_and_only_who_is_addressed_reads(crew, db_session, told):
    officer, two, three = [await sign_in(db_session, crew[n]) for n in ("1", "2", "3")]
    body = {"title": "Kleiderabgabe", "text": "Am Montag", "group_keys": ["group-7"]}
    assert (await two.post("/api/crew/messages", json=body)).status_code == 403
    assert (await two.get("/api/crew/messages/groups")).status_code == 403
    sent = (await officer.post("/api/crew/messages", json=body)).json()
    assert sent["recipients"] == 1
    assert [o["person_ids"] for o in told] == [[str(crew["3"].id)]] and told[0]["kind"] == "message"

    path = f"/api/crew/messages/{sent['id']}"
    got = (await three.get("/api/crew/messages")).json()
    assert [(m["title"], m["author"], m["read"], m["mine"]) for m in got] == [
        ("Kleiderabgabe", "Muster 1", False, False)
    ]
    assert (await officer.get("/api/crew/messages")).json()[0]["mine"] is True
    assert (await two.get("/api/crew/messages")).json() == []
    assert (await two.put(path + "/read")).status_code == 404
    assert (await two.put(path + "/answer", json={"choice": "Ja"})).status_code == 404
    assert (await three.put(path + "/read")).status_code == 204
    assert (await three.get("/api/crew/me")).json()["messages"][0]["read"] is True
    assert (await three.get(path + "/answers")).status_code == 403
    assert [p["read"] for p in (await officer.get(path + "/answers")).json()["people"]] == [True]


async def test_a_question_takes_one_of_its_choices_until_its_end(crew, db_session, told):
    officer, three = await sign_in(db_session, crew["1"]), await sign_in(db_session, crew["3"])
    until = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    ask = {"title": "Kurs", "group_keys": ["group-7"], "choices": ["Ja", "Nein"], "answer_until": until, "quiet": True}
    sent = (await officer.post("/api/crew/messages", json=ask)).json()
    assert told == []  # quiet
    path = f"/api/crew/messages/{sent['id']}/answer"
    assert (await three.put(path, json={"choice": "Vielleicht"})).status_code == 422
    for choice in ("Ja", "Nein"):
        assert (await three.put(path, json={"choice": choice})).status_code == 204
    assert (await three.get("/api/crew/messages")).json()[0]["my_choice"] == "Nein"
    row = (await db_session.execute(select(CrewMessage))).scalar_one()
    row.answer_until = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()
    assert (await three.put(path, json={"choice": "Ja"})).status_code == 409
    assert (await officer.put(path, json={"choice": "Ja"})).status_code == 404  # wrote it, was not asked
    for bad in ({"choices": ["Ja"]}, {"choices": ["Ja", "Ja"]}, {"group_keys": []}, {"group_keys": ["gibt-es-nicht"]}):
        assert (await officer.post("/api/crew/messages", json={**ask, **bad})).status_code == 422


async def test_a_program_writes_with_its_key_and_reads_its_own_answers(crew, client, db_session, told):
    ask = {
        "external_ref": "kurs:2027-1",
        "title": "Kurs",
        "person_external_ids": ["3", "4", "77"],
        "choices": ["Ja", "Nein"],
    }
    assert (await client.post("/api/crew/messages", json=ask, headers=bearer(MESSAGES_KEY))).status_code == 403
    await set_key(db_session, "crew_messages_key", MESSAGES_KEY)
    assert (await client.post("/api/crew/messages", json=ask, headers=bearer("x" * 30))).status_code == 401
    assert (await client.post("/api/crew/messages", json=ask)).status_code == 401
    sent = (await client.post("/api/crew/messages", json=ask, headers=bearer(MESSAGES_KEY))).json()
    assert (sent["recipients"], sent["unknown"]) == (2, ["77"])
    again = (await client.post("/api/crew/messages", json=ask, headers=bearer(MESSAGES_KEY))).json()
    assert again == sent and len(told) == 1

    three, officer = await sign_in(db_session, crew["3"]), await sign_in(db_session, crew["1"])
    await three.put(f"/api/crew/messages/{sent['id']}/answer", json={"choice": "Ja"})
    r = await client.get("/api/crew/messages/kurs:2027-1/answers", headers=bearer(MESSAGES_KEY))
    assert [(p["external_id"], p["choice"]) for p in r.json()["people"]] == [("3", "Ja"), ("4", None)]
    # a wrong key is not saved by an officer's cookie, and an officer writes under no program's name
    bad = await officer.post("/api/crew/messages", json=ask, headers=bearer("x" * 30))
    assert bad.status_code == 401
    assert (await officer.post("/api/crew/messages", json=ask)).status_code == 422
    # each reads the answers to their own side's messages
    assert (await officer.get(f"/api/crew/messages/{sent['id']}/answers")).status_code == 404
    mine = (await officer.post("/api/crew/messages", json={"title": "A", "group_keys": ["group-7"]})).json()
    r = await client.get(f"/api/crew/messages/{mine['id']}/answers", headers=bearer(MESSAGES_KEY))
    assert r.status_code == 404
    # the key opens nothing else
    assert (await client.get("/api/crew/sender/directory", headers=bearer(MESSAGES_KEY))).status_code in (401, 403)


async def test_an_id_that_fits_two_people_asks_nobody(crew, client, db_session, told):
    """The files come from two publishers for a while, and each has its own «3»."""
    await set_key(db_session, "crew_messages_key", MESSAGES_KEY)
    other = {"provider": "neudorf", "generated_at": datetime.now(UTC), "sha256": "0" * 64}
    db_session.add(CrewSnapshot(kind="contacts", doc={"people": []}, people={}, **other))
    db_session.add(PersonnelExternalIdentity(personnel_id=crew["4"].id, provider="neudorf", external_id="3"))
    await db_session.commit()
    ask = {"external_ref": "kurs:1", "title": "Kurs", "person_external_ids": ["3", "4"], "choices": ["Ja", "Nein"]}
    r = await client.post("/api/crew/messages", json=ask, headers=bearer(MESSAGES_KEY))
    assert r.status_code == 422 and r.json()["detail"].endswith(": 3")
    assert (await db_session.execute(select(CrewMessage))).first() is None and told == []
    # who is clear can be asked
    alone = {**ask, "person_external_ids": ["4"]}
    assert (await client.post("/api/crew/messages", json=alone, headers=bearer(MESSAGES_KEY))).status_code == 201


@pytest.mark.parametrize(("name", "secret"), [("crew_notices_key", NOTICES_KEY), ("crew_sender_key", SENDER_KEY)])
async def test_a_key_for_notices_writes_and_reads_nothing(crew, client, db_session, told, name, secret):
    await set_key(db_session, name, secret)
    await set_key(db_session, "crew_messages_key", MESSAGES_KEY)
    notice = {"external_ref": "wache:1", "title": "Störung", "group_keys": ["group-7"]}
    key, polls = bearer(secret), bearer(MESSAGES_KEY)
    sent = await client.post("/api/crew/messages", json=notice, headers=key)
    assert sent.status_code == 201 and len(told) == 1
    asking = await client.post("/api/crew/messages", json={**notice, "choices": ["Ja", "Nein"]}, headers=key)
    assert asking.status_code == 403
    for path in ("/api/crew/messages/groups", "/api/crew/messages/wache:1/answers"):
        assert (await client.get(path, headers=key)).status_code == 403
    # nor does the other key read it, and the same reference there is another message
    assert (await client.get("/api/crew/messages/wache:1/answers", headers=polls)).status_code == 404
    other = await client.post("/api/crew/messages", json=notice, headers=polls)
    assert other.json()["id"] != sent.json()["id"]
    if name == "crew_notices_key":
        assert (await client.get("/api/crew/sender/directory", headers=key)).status_code in (401, 403)


async def test_what_the_sender_pushed_itself_only_stands_in_the_list(crew, client, db_session, told):
    await set_key(db_session, "crew_notices_key", NOTICES_KEY)
    await set_key(db_session)
    notice = {"external_ref": "sms:1", "title": "Einsatzabbruch", "group_keys": ["group-7"], "quiet": True}
    first, again = [(await client.post("/api/crew/messages", json=notice, headers=bearer())).json() for _ in range(2)]
    assert first == again and told == []
    three = await sign_in(db_session, crew["3"])
    assert [m["title"] for m in (await three.get("/api/crew/messages")).json()] == ["Einsatzabbruch"]
    # the same reference of the other writer of notices is another message
    other = (await client.post("/api/crew/messages", json=notice, headers=bearer(NOTICES_KEY))).json()
    assert other["id"] != first["id"]


async def test_two_calls_with_one_reference_at_once_make_one_message(crew, client, db_session, told, monkeypatch):
    await set_key(db_session, "crew_messages_key", MESSAGES_KEY)
    both, recipients = asyncio.Barrier(2), messages._recipients

    async def _together(*args):
        found = await recipients(*args)
        await both.wait()  # neither has written yet
        return found

    monkeypatch.setattr(messages, "_recipients", _together)
    ask = {"external_ref": "kurs:1", "title": "Kurs", "group_keys": ["group-7"], "person_external_ids": ["77"]}
    first, second = await asyncio.gather(
        *(client.post("/api/crew/messages", json=ask, headers=bearer(MESSAGES_KEY)) for _ in range(2))
    )
    assert (first.status_code, second.status_code) == (201, 201)
    assert first.json() == second.json() and first.json()["unknown"] == ["77"] and len(told) == 1


async def test_the_station_and_an_officer_see_all_groups(crew, client, db_session, editor):
    await login(client, editor)
    listed = (await client.get("/api/crew/dispatch/groups")).json()
    assert listed == (await (await sign_in(db_session, crew["1"])).get("/api/crew/messages/groups")).json()
    assert [(g["key"], g["people"]) for g in listed][:2] == [("group-1", 2), ("group-2", 4)] and len(listed) == 12


async def test_old_messages_are_deleted(crew, db_session, told):
    officer = await sign_in(db_session, crew["1"])
    for title in ("alt", "neu"):
        await officer.post("/api/crew/messages", json={"title": title, "group_keys": ["group-7"]})
    row = (await db_session.execute(select(CrewMessage).where(CrewMessage.title == "alt"))).scalar_one()
    row.created_at = datetime.now(UTC) - messages.KEEP - timedelta(days=1)
    await db_session.commit()
    await messages.prune(db_session)
    assert (await db_session.execute(select(CrewMessage.title))).scalars().all() == ["neu"]
