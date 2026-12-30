"""KP Alarm as KP Front reads and asks it (app/alarm_server), against a fake of its station API."""

import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import delete, func, select, update

from app.api import alarm_server as api
from app.credentials import CredentialRefusedError, validate
from app.models import (
    AlarmOrderRef,
    ConnectorState,
    DiveraEmergency,
    Incident,
    IncidentEvent,
    JournalEntry,
    Personnel,
    PersonnelExternalIdentity,
)

PIN = "135790"
#: Words of the other server, which nobody may read here.
SECRET_WORDS = "words of the other server"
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


def refusal(status: int, code: str, **more) -> httpx.Response:
    return httpx.Response(status, json={"detail": {"code": code, "message": SECRET_WORDS, **more}})


class Fake:
    """Door 3 of KP Alarm."""

    def __init__(self) -> None:
        self.mode = "live"
        self.rights: list[str] | None = None
        self.alarms: dict[str, dict] = {}
        self.orders: list[dict] = []
        self.unknown: list[dict] = []
        self.down = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if self.down:
            raise httpx.ConnectError(f"no route to {request.url}")
        if request.headers.get("authorization") != f"Bearer {KEY}":
            return refusal(401, "key_wrong")
        path = request.url.path.removeprefix("/api/station")
        if path == "/state":
            return httpx.Response(200, json={"mode": self.mode} | ({"rights": self.rights} if self.rights else {}))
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
            return refusal(409, "crew_sender_mode", mode=self.mode)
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


def order_of(inc, *people, **over) -> dict:
    return {
        "incident_id": str(inc.id),
        "expected_mode": "live",
        "title": "Nachalarm",
        "group_keys": ["g2"],
        "personnel_ids": [str(p.id) for p in people],
    } | over


async def test_an_alarm_by_hand_belongs_to_the_einsatz(client, server, incident, db_session):
    inc, ours = incident
    stranger = Personnel(display_name="Ohne Kennung")
    db_session.add(stranger)
    await db_session.commit()
    for repeated in (False, True):
        sent = (await client.post("/api/alarm-server/dispatch", json=order_of(inc, ours, stranger))).json()
        assert (sent["outcome"], sent["unlinked"], sent["repeated"]) == ("partial", 1, repeated)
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


async def test_answers_to_an_alarm_by_hand_are_added_to_those_of_divera(client, server, incident, db_session):
    """Divera rang the first alarm; one person is called once more through KP Alarm."""
    inc, ours = incident
    assert (await client.post("/api/alarm-server/dispatch", json=order_of(inc, ours))).status_code == 200
    server.alarms["hand-1"] = alarm(
        "hand-1",
        [person(A, "not_coming", ("roster", "7")), person(B, "coming"), person(C, None)],
        groups=[group("g1", False)],
        next_group="g1",
    )
    got = await read(client, inc)
    # five came by Divera: ours now says no, four are not on the list, and B is new
    assert got["counts"] == {"coming": 5, "not_coming": 1, "open": 1, "unmapped": 5}
    assert (got["coming"], got["not_coming"]) == ([], [str(ours.id)])
    assert "source" not in got and "next_group" not in got


@pytest.mark.parametrize(("roster", "sent"), [("roster", "7"), (None, "1")])
async def test_a_person_is_named_by_one_id_that_of_the_roster(
    client, server, incident, db_session, monkeypatch, roster, sent
):
    """Two ids can belong to two people of the alarm server: both would ring."""
    inc, ours = incident
    only_other = Personnel(display_name="Beispiel Beat")
    db_session.add(only_other)
    await db_session.flush()
    db_session.add(PersonnelExternalIdentity(personnel_id=ours.id, provider="divera", external_id="1"))
    db_session.add(PersonnelExternalIdentity(personnel_id=only_other.id, provider="hr", external_id="9"))
    if roster:
        monkeypatch.setenv("ROSTER_SNAPSHOT_SOURCE", "https://example.ch/roster.json")
        db_session.add(ConnectorState(name="roster_snapshot", detail={"lastGood": {"provider": roster}}))
    await db_session.commit()
    assert (await client.post("/api/alarm-server/dispatch", json=order_of(inc, ours, only_other))).status_code == 200
    assert [i["external_id"] for i in server.orders[0]["identities"]] == [sent, "9"]


ORDER = {"expected_mode": "live", "title": "Probe", "group_keys": ["g1"]}


async def test_an_order_in_another_mode_sends_nothing_and_names_the_present_one(client, server, incident):
    server.mode = "shadow"
    r = await client.post("/api/alarm-server/dispatch", json=ORDER)
    assert (r.status_code, r.json()["detail"]["code"], r.json()["detail"]["mode"]) == (409, "alarm_mode", "shadow")
    r = await client.post("/api/alarm-server/dispatch", json=ORDER | {"expected_mode": "shadow"})
    assert r.json()["outcome"] == "none"


async def ring(client, **over) -> httpx.Response:
    return await client.post("/api/alarm-server/dispatch", json=ORDER | over)


@pytest.mark.parametrize(
    "answer",
    [
        httpx.Response(200, html="<h1>Welcome</h1>"),
        httpx.Response(200, json={"ok": True}),
        httpx.Response(302, headers={"location": "https://example.ch"}),
        httpx.Response(403, html="Forbidden"),
        httpx.Response(502, json={"message": "Application failed to respond"}),
        httpx.Response(503, json={"detail": "Service unavailable"}),
        httpx.Response(503, json={"detail": {"code": "maintenance", "message": "Later"}}),
        refusal(503, "unknown"),
        httpx.ReadTimeout("late"),
        httpx.RemoteProtocolError("cut"),
    ],
    ids=str,
)
async def test_what_is_not_the_servers_own_answer_is_perhaps_sent(client, server, incident, answer):
    def dispatch(_order):
        if isinstance(answer, Exception):
            raise answer
        return answer

    server.dispatch = dispatch
    r = await ring(client)
    assert (r.status_code, r.json()["detail"]["code"]) == (502, "alarm_no_answer")


@pytest.mark.parametrize(
    ("status", "code", "ours"),
    [
        (503, "not_sent", "alarm_refused"),
        (503, "sending_off", "alarm_refused"),
        (422, "nobody", "alarm_refused"),
        (401, "key_wrong", "alarm_key"),
    ],
)
async def test_a_refusal_of_the_server_sent_nothing_and_speaks_our_words(
    client, server, incident, caplog, status, code, ours
):
    server.dispatch = lambda order: refusal(status, code)
    r = await ring(client)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, ours)
    assert SECRET_WORDS not in r.text and SECRET_WORDS not in caplog.text


async def test_without_a_connection_nothing_was_sent(client, server, incident):
    server.down = True
    r = await ring(client)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "alarm_not_reached")


async def test_every_device_gets_the_same_reference_for_the_same_order(client, server, incident, db_session, viewer):
    """The reference is made here: the page of another device knows nothing of the first try."""
    real = server.dispatch

    async def refs(*orders: dict) -> list[str]:
        server.orders.clear()
        for o in orders:
            await ring(client, **o)
        return [o["external_ref"] for o in server.orders]

    def lost(order: dict) -> httpx.Response:
        server.orders.append(order)
        return httpx.Response(504)

    async def age(**by) -> None:
        past = timedelta(**by)
        await db_session.execute(
            update(AlarmOrderRef).values(
                created_at=AlarmOrderRef.created_at - past, rang_at=AlarmOrderRef.rang_at - past
            )
        )
        await db_session.commit()

    server.dispatch = lost
    first, again = await refs({}, {})
    assert first == again
    # hours later, on another device, by another person: still open
    await age(hours=5)
    viewer.role = "editor"
    await db_session.commit()
    await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": PIN})
    server.dispatch = real
    answered, second_press = await refs({}, {})
    assert answered == second_press == first
    other_text, other_group = await refs({"text": "Magazin"}, {"group_keys": ["g2"]})
    assert len({first, other_text, other_group}) == 3
    await age(minutes=11)
    assert (await refs({}))[0] != first


async def test_a_trial_run_or_a_refusal_does_not_hold_the_reference(client, server, incident, db_session):
    """⚠️ Else the first real alarm after the trial would be a repeat of it, and ring nobody."""
    server.mode = "shadow"
    await ring(client, expected_mode="shadow")
    await ring(client)
    assert await db_session.scalar(select(func.count()).select_from(AlarmOrderRef)) == 0
    server.mode = "live"
    assert (await ring(client)).json()["repeated"] is False


@pytest.mark.parametrize("answer", [refusal(503, "not_sent"), refusal(409, "crew_sender_mode", mode="off"), None])
async def test_a_refusal_after_a_lost_answer_does_not_say_that_nothing_went_out(
    client, server, incident, db_session, answer
):
    server.dispatch = lambda order: httpx.Response(504)
    await ring(client)
    ref = await db_session.scalar(select(AlarmOrderRef.ref))
    server.dispatch, server.down = lambda order: answer, answer is None
    r = await ring(client)
    assert (r.status_code, r.json()["detail"]["code"]) == (502, "alarm_no_answer")
    assert await db_session.scalar(select(AlarmOrderRef.ref)) == ref


async def test_our_own_refusal_after_a_lost_answer_does_not_say_that_nothing_went_out(
    client, server, incident, db_session
):
    """Their only id goes between the two tries."""
    ours = await db_session.scalar(select(Personnel.id))
    to = {"group_keys": [], "personnel_ids": [str(ours)]}
    server.dispatch = lambda order: httpx.Response(504)
    await ring(client, **to)
    await db_session.execute(delete(PersonnelExternalIdentity))
    await db_session.commit()
    r = await ring(client, **to)
    assert (r.status_code, r.json()["detail"]["code"]) == (502, "alarm_no_answer")
    r = await ring(client, **to, title="Anderer Alarm")
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "alarm_unlinked")


@pytest.mark.parametrize(
    ("rights", "missing"),
    [(["read", "names"], ["dispatch"]), (["read", "names", "dispatch", "messages"], []), (None, None)],
)
async def test_the_connection_check_names_the_rights_that_the_key_lacks(client, server, incident, rights, missing):
    server.rights = rights
    assert (await client.get("/api/alarm-server")).json()["missing_rights"] == missing


@pytest.mark.parametrize("url", ["http://alarm.example.ch", "http://10.0.0.5:8000", "http://localhost.example.ch"])
async def test_the_key_travels_over_https_only(client, server, incident, monkeypatch, url):
    with pytest.raises(CredentialRefusedError):
        validate("alarm_server_url", url)
    monkeypatch.setenv("ALARM_SERVER_URL", url)
    assert (await client.get("/api/alarm-server")).json()["problem"] == "insecure"
    assert (await ring(client)).json()["detail"]["code"] == "alarm_insecure"
    assert server.orders == []


def test_a_test_server_on_this_machine_needs_no_https():
    assert validate("alarm_server_url", "http://localhost:8080/") == "http://localhost:8080"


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
        "missing_rights": None,
        "groups": [],
    }
    assert "source" not in await read(client, incident[0])
