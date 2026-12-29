"""KP Alarm as KP Front reads and asks it (app/alarm_server), against a fake of its station API."""

import json
import uuid
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import func, select

from app.api import alarm_server as api
from app.models import DiveraEmergency, Incident, IncidentEvent, JournalEntry, Personnel, PersonnelExternalIdentity

PIN = "135790"
KEY = "consumer-key-0123456789abcdef"  # gitleaks:allow
A, B, C, D = (str(uuid.uuid4()) for _ in range(4))


def person(pid: str, answer: str | None, *ids: tuple[str, str]) -> dict:
    return {
        "person_id": pid,
        "name": "Muster Anna",
        "answer": answer,
        "received": True,
        "rang": True,
        "identities": [{"provider": p, "external_id": e} for p, e in ids],
    }


def alarm(number: str, people: list[dict] | None, **over) -> dict:
    said = [p["answer"] for p in people or []]
    return {
        "alarm_id": number,
        "kind": "alarm",
        "mode": "live",
        "open": True,
        "counts": {"coming": said.count("coming"), "not_coming": said.count("not_coming"), "open": said.count(None)},
        "groups": None,
        "next_group": None,
        "people": people,
    } | over


def group(key: str, alarmed: bool) -> dict:
    return {"key": key, "name": key, "short": None, "available": 3, "total": 9, "alarmed": alarmed}


class Fake:
    """Door 3 of KP Alarm."""

    def __init__(self) -> None:
        self.mode = "live"
        self.alarms: dict[str, dict] = {}
        self.orders: list[dict] = []
        self.unknown: list[dict] = []
        self.down = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError(f"no route to {request.url}")
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return httpx.Response(401, json={"detail": "The key is missing or wrong"})
        path = request.url.path.removeprefix("/api/station")
        if path == "/state":
            return httpx.Response(200, json={"mode": self.mode})
        if path == "/groups":
            return httpx.Response(
                200, json=[{"key": "g1", "name": "Gruppe 1", "short": None, "kind": "alarm", "people": 9}]
            )
        if path == "/dispatch":
            return self.dispatch(json.loads(request.content))
        found = self.alarms.get(path.split("/")[2])
        return (
            httpx.Response(200, json=found) if found else httpx.Response(404, json={"detail": "Alarm nicht gefunden"})
        )

    def dispatch(self, order: dict) -> httpx.Response:
        if order["expected_mode"] != self.mode:
            detail = {"code": "crew_sender_mode", "message": "anders", "mode": self.mode}
            return httpx.Response(409, json={"detail": detail})
        repeated = any(o["external_ref"] == order["external_ref"] for o in self.orders)
        self.orders.append(order)
        out = {"alarm_id": "hand-1", "mode": self.mode, "phones": 2, "without_phone": 0, "not_on_list": 0}
        return httpx.Response(200, json=out | {"unknown": self.unknown, "repeated": repeated, "outcome": "all"})


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv("ALARM_SERVER_URL", "https://alarm.example.ch")
    monkeypatch.setenv("ALARM_SERVER_KEY", KEY)
    fake = Fake()
    real = httpx.AsyncClient.__init__

    def init(self, *args, **kwargs):
        # the test's own client talks to the app
        kwargs.setdefault("transport", httpx.MockTransport(fake))
        real(self, *args, **kwargs)

    monkeypatch.setattr(httpx.AsyncClient, "__init__", init)
    return fake


@pytest.fixture
async def incident(client, db_session, editor):
    """An Einsatz from a Divera alarm with the number F1, and one of ours known as roster:7."""
    inc = Incident(title="Brand", source="divera", source_ref="4711", divera_id=4711)
    ours = Personnel(display_name="Muster Anna")
    db_session.add_all([inc, ours])
    await db_session.flush()
    db_session.add_all(
        [
            PersonnelExternalIdentity(personnel_id=ours.id, provider="roster", external_id="7"),
            DiveraEmergency(
                divera_id=4711,
                divera_number="F1",
                title="Brand",
                is_taken=True,
                taken_incident_id=inc.id,
                ts_create=int(datetime.now(UTC).timestamp()),
                responses_json={"coming": [str(ours.id)], "not_coming": [], "unmapped": {"coming": 4, "not_coming": 0}},
            ),
        ]
    )
    await db_session.commit()
    assert (await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": PIN})).status_code == 200
    return inc, ours


async def read(client, inc) -> dict:
    r = await client.get(f"/api/divera/responses/{inc.id}")
    assert r.status_code == 200
    return r.json()


async def test_answers_come_by_the_number_and_people_by_a_shared_id_never_by_name(client, server, incident):
    inc, ours = incident
    server.alarms["F1"] = alarm(
        "F1",
        # B has the name of ours, but no id that we know
        [person(A, "coming", ("other", "1"), ("roster", "7")), person(B, "coming", ("roster", "8")), person(C, None)],
        groups=[group("g1", True), group("g2", False)],
        next_group="g2",
    )
    got = await read(client, inc)
    assert (got["source"], got["coming"], got["next_group"]) == ("alarm_server", [str(ours.id)], "g2")
    assert got["counts"] == {"coming": 2, "not_coming": 0, "open": 1, "unmapped": 1}


@pytest.mark.parametrize("over", [{"mode": "shadow"}, {"open": False}, {"kind": "test"}, None])
async def test_divera_stands_while_no_phone_of_the_alarm_server_rings_for_it(client, server, incident, over):
    if over is not None:
        server.alarms["F1"] = alarm("F1", [person(A, None)], **over)
    got = await read(client, incident[0])
    assert got["counts"]["coming"] == 5
    assert "source" not in got and "unreachable" not in got


async def test_a_server_that_is_away_leaves_divera_and_says_so(client, server, incident, caplog):
    server.down = True
    got = await read(client, incident[0])
    assert got["counts"]["coming"] == 5 and got["unreachable"] is True
    assert (await client.get("/api/alarm-server")).json()["problem"] == "unreachable"
    assert "example.ch" not in caplog.text and KEY not in caplog.text


async def test_an_alarm_by_hand_belongs_to_the_einsatz_and_its_answers_count(client, server, incident, db_session):
    inc, ours = incident
    server.unknown = [{"provider": "divera", "external_id": "1"}]
    db_session.add(PersonnelExternalIdentity(personnel_id=ours.id, provider="divera", external_id="1"))
    stranger = Personnel(display_name="Ohne Kennung")
    db_session.add(stranger)
    await db_session.commit()
    order = {
        "incident_id": str(inc.id),
        "external_ref": "order-0001",
        "expected_mode": "live",
        "title": "Nachalarm",
        "group_keys": ["g2"],
        "personnel_ids": [str(ours.id), str(stranger.id)],
    }
    for repeated in (False, True):
        sent = (await client.post("/api/alarm-server/dispatch", json=order)).json()
        # one unknown id of ours is no gap: the server found them by the other one
        assert (sent["outcome"], sent["unlinked"], sent["repeated"]) == ("partial", 1, repeated)
    assert {i["external_id"] for i in server.orders[0]["identities"]} == {"7", "1"}
    events = select(func.count()).select_from(IncidentEvent).where(IncidentEvent.op_type == "alarm.dispatch")
    rows = select(func.count()).select_from(JournalEntry).where(JournalEntry.incident_id == inc.id)
    assert (await db_session.scalar(events), await db_session.scalar(rows)) == (1, 1)

    # A said no to the first alarm and comes to the second; B did not answer the second: the first stands
    server.alarms["F1"] = alarm(
        "F1",
        [person(A, "not_coming"), person(B, "coming")],
        groups=[group("g1", True), group("g2", False)],
        next_group="g2",
    )
    server.alarms["hand-1"] = alarm(
        "hand-1",
        [person(A, "coming"), person(B, None)],
        groups=[group("g1", False), group("g2", True)],
        next_group="g1",
    )
    got = await read(client, inc)
    assert got["counts"] == {"coming": 2, "not_coming": 0, "open": 0, "unmapped": 2}
    # both groups were called, so neither is the next one
    assert [g["alarmed"] for g in got["groups"]] == [True, True] and got["next_group"] is None


ORDER = {"external_ref": "order-0002", "expected_mode": "live", "title": "Probe", "group_keys": ["g1"]}


async def test_an_order_in_another_mode_sends_nothing_and_names_the_present_one(client, server, incident):
    server.mode = "shadow"
    r = await client.post("/api/alarm-server/dispatch", json=ORDER)
    assert (r.status_code, r.json()["detail"]["code"], r.json()["detail"]["mode"]) == (409, "alarm_mode", "shadow")
    r = await client.post("/api/alarm-server/dispatch", json=ORDER | {"expected_mode": "shadow"})
    assert r.json()["outcome"] == "none"


@pytest.mark.parametrize(
    ("status", "body", "code"),
    [
        (None, None, "alarm_no_answer"),
        (502, {"message": "Application failed to respond"}, "alarm_no_answer"),
        (503, {"detail": {"code": "unknown", "message": "Vielleicht gesendet"}}, "alarm_no_answer"),
        (503, {"detail": "Nichts gesendet"}, "alarm_refused"),
    ],
)
async def test_only_the_servers_own_word_says_that_nothing_went_out(client, server, incident, status, body, code):
    server.down = status is None
    server.dispatch = lambda order: httpx.Response(status, json=body)
    r = await client.post("/api/alarm-server/dispatch", json=ORDER)
    assert (r.status_code, r.json()["detail"]["code"]) == (502 if code == "alarm_no_answer" else 409, code)


async def test_a_staging_copy_and_a_viewer_ring_nobody(client, server, incident, viewer, monkeypatch):
    monkeypatch.setattr(api, "is_staging", lambda: True)
    assert (await client.post("/api/alarm-server/dispatch", json=ORDER)).status_code == 403
    monkeypatch.undo()
    await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": PIN})
    assert (await client.post("/api/alarm-server/dispatch", json=ORDER)).status_code == 403
    assert (await client.get("/api/alarm-server")).status_code == 403
    assert server.orders == []


async def test_without_address_and_key_nothing_is_asked(client, incident, monkeypatch):
    monkeypatch.delenv("ALARM_SERVER_URL", raising=False)
    assert (await client.get("/api/alarm-server")).json() == {
        "configured": False,
        "mode": None,
        "problem": None,
        "groups": [],
    }
    assert "source" not in await read(client, incident[0])
