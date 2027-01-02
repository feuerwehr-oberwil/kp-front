"""The wall monitor (api/monitor) and the Termine it shows (app/divera_wall)."""

import json
import time
import uuid
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from app import (
    alarm_path,
    connector_state,
    divera_responses,
    divera_wall,
    forecast,
    hydrant_edge,
    routing,
    traccar,
    wall,
    wall_fleet,
)
from app.auth.cookies import TERMINAL_COOKIE
from app.models import (
    DeploymentConfig,
    DiveraEmergency,
    Incident,
    Personnel,
    PersonnelExternalIdentity,
    ReferenceDataset,
)
from app.schemas import FleetVehicle, MonitorConfig

KEY = "terminal-standing-key-0123456789-32-bytes"  # gitleaks:allow
NOW = datetime.now(UTC)


def _event(**kw) -> dict:
    start = int((NOW + timedelta(days=1)).timestamp())
    return {"title": "Übung", "address": "Magazin", "start": start, "end": start + 7200, "notification_type": 2} | kw


@pytest.fixture(autouse=True)
def _divera_by_webhook(monkeypatch):
    """The alerting system of these tests, unless one says otherwise."""
    monkeypatch.setattr(wall, "credential", lambda name: "x" if name == "divera_webhook_secret" else "")


@pytest.fixture(autouse=True)
def _no_events():
    for module in (divera_wall, routing, alarm_path, forecast, wall_fleet):
        module.reset()
    divera_responses.reset_catalogue_cache()
    yield
    for module in (divera_wall, routing, alarm_path, forecast, wall_fleet):
        module.reset()
    divera_responses.reset_catalogue_cache()


@pytest.fixture
async def terminal(client, db_session):
    """A device set up as a Stations-Terminal."""
    db_session.add(DeploymentConfig(id=1, terminal_link_key=KEY))
    await db_session.commit()
    assert (await client.post("/api/incident-link/session", json={"token": f"t{KEY}"})).status_code == 200
    return client


def _answers(coming: list[str], not_coming: list[str]) -> dict:
    return {"coming": coming, "not_coming": not_coming, "unmapped": {"coming": 1, "not_coming": 0}}


async def test_only_a_set_up_terminal_reads_it(client, terminal, db_session):
    assert (await client.get("/api/monitor")).status_code == 200
    client.cookies.delete(TERMINAL_COOKIE)
    assert (await client.get("/api/monitor")).status_code == 401


async def test_the_waiting_terminal_reads_it_after_its_einsatz_closed(client, terminal, db_session):
    """/terminal still holds the link session of the last Einsatz, which may not read this. So the page
    asks as /monitor does (src/lib/monitor.ts): «off» leaves only the device cookie."""
    inc = Incident(title="Brand", source="manual", status="offen", started_at=NOW)
    db_session.add(inc)
    await db_session.commit()
    assert (await client.post("/api/incident-link/terminal-session", json={})).json()["status"] == "ok"
    inc.is_archived = True
    await db_session.commit()
    assert (await client.get("/api/monitor", headers={"X-Incident-Link": "use"})).status_code == 403
    assert (await client.get("/api/monitor", headers={"X-Incident-Link": "off"})).status_code == 200


async def test_a_screen_that_keeps_asking_is_never_signed_out(client, terminal, monkeypatch):
    first = client.cookies.get(TERMINAL_COOKIE)
    assert TERMINAL_COOKIE not in (await client.get("/api/monitor")).cookies  # new: left alone

    later = time.time() + 300 * 86400
    monkeypatch.setattr("app.auth.incident_link.time.time", lambda: later)
    renewed = (await client.get("/api/monitor")).cookies
    assert renewed[TERMINAL_COOKIE] != first
    assert (await client.get("/api/monitor")).status_code == 200


async def test_a_running_alarm_shows_numbers_and_never_a_person(terminal, db_session):
    inc = Incident(title="Brand mittel", address="Lindenweg 14", source="divera", status="offen")
    db_session.add(inc)
    await db_session.flush()
    db_session.add(
        DiveraEmergency(
            divera_id=1,
            title="B",
            ts_create=int(NOW.timestamp()),
            is_taken=True,
            taken_incident_id=inc.id,
            responses_json=_answers(["person-a", "person-b"], ["person-c"]),
        )
    )
    await db_session.commit()

    r = await terminal.get("/api/monitor")
    (alarm,) = r.json()["alarms"]
    assert (alarm["title"], alarm["coming"], alarm["not_coming"]) == ("Brand mittel", 3, 1)
    assert "person-" not in json.dumps(r.json())


async def test_no_answers_is_not_nobody(terminal, db_session):
    db_session.add(Incident(title="Ölspur", source="manual", status="in_arbeit"))
    await db_session.commit()
    (alarm,) = (await terminal.get("/api/monitor")).json()["alarms"]
    assert alarm["coming"] is None and alarm["not_coming"] is None


async def test_a_waiting_second_alarm_stands_on_the_wall_and_the_newest_real_one_leads(terminal, db_session):
    db_session.add_all(
        [
            Incident(title="Übung", source="manual", status="offen", is_exercise=True, started_at=NOW),
            Incident(title="Erster", source="manual", status="offen", started_at=NOW - timedelta(hours=1)),
            # closed once and reopened: `closed_at` keeps the first close
            Incident(
                title="Wieder offen",
                source="manual",
                status="offen",
                started_at=NOW - timedelta(hours=2),
                closed_at=NOW - timedelta(hours=1),
            ),
            Incident(title="Vorbei", source="manual", status="abgeschlossen"),
            DiveraEmergency(divera_id=2, title="Zweiter", ts_create=int(NOW.timestamp()), received_at=NOW),
            DiveraEmergency(divera_id=3, title="Verworfen", received_at=NOW, is_archived=True),
            DiveraEmergency(divera_id=4, title="Vergessen", received_at=NOW - timedelta(hours=7)),
        ]
    )
    await db_session.commit()
    titles = [a["title"] for a in (await terminal.get("/api/monitor")).json()["alarms"]]
    assert titles == ["Zweiter", "Erster", "Wieder offen", "Übung"]


async def test_the_feed_says_when_divera_stopped_answering(terminal, db_session, monkeypatch):
    assert (await terminal.get("/api/monitor")).json()["feed"] is None  # it only sends: nothing to watch

    monkeypatch.setattr(divera_wall, "credential", lambda _name: "key")
    monkeypatch.setattr(divera_wall, "for_the_wall", lambda _now: ([], []))
    assert (await terminal.get("/api/monitor")).json()["feed"]["ok"] is False
    await connector_state.record(db_session, connector_state.DIVERA_ALARMS, ok=True)
    await db_session.commit()
    assert (await terminal.get("/api/monitor")).json()["feed"]["ok"] is True
    assert (await terminal.get("/api/monitor")).json()["feed"]["source"] == "Divera"


def test_a_termin_for_a_few_people_never_reaches_the_wall():
    data = {
        "data": {
            "items": {
                "1": _event(title="Übung Atemschutz"),
                "2": _event(title="Gespräch", private_mode=True),
                "3": _event(title="Einzeln", notification_type=4, user_cluster_relation=[7]),
                "4": _event(title="Zug 1", notification_type=4, ucr_addressed=list(range(20))),
                "5": _event(title="Kaputt", start=None),
                "6": _event(title="Unklar", notification_type="x"),
            }
        }
    }
    assert [e.title for e in divera_wall.parse_events(data)] == ["Übung Atemschutz", "Zug 1"]
    assert divera_wall.parse_events({"data": []}) == []


def test_a_mitteilung_for_a_few_people_never_reaches_the_wall():
    at = int(NOW.timestamp())
    items = {
        "1": {"title": "Alt", "date": at - 60, "notification_type": 3},
        "2": {"title": "Strassensperrung", "text": "Hohlegasse zu", "date": at, "notification_type": 2},
        "3": {"title": "FWO IT: Störung", "date": at, "notification_type": 3, "private_mode": True},
        "4": {"title": "Nur du", "date": at, "notification_type": 4, "user_cluster_relation": [7]},
    }
    assert [n.title for n in divera_wall.parse_news({"data": {"items": items}})] == ["Strassensperrung", "Alt"]


async def test_the_lists_are_read_in_the_background_and_a_failure_keeps_the_last_ones(monkeypatch):
    monkeypatch.setattr(divera_wall, "credential", lambda _name: "geheim")
    past, now = int((NOW - timedelta(days=20)).timestamp()), int(NOW.timestamp())
    lists = {
        "/events": {
            "1": _event(),
            "2": _event(title="Vorbei", start=past, end=past),
            "3": _event(title="Beginnt", start=now - 600, end=now - 60),
        },
        "/news": {"1": {"title": "Neu", "date": now - 60}, "2": {"title": "Vergessen", "date": past}},
    }
    down = False

    def answer(request: httpx.Request) -> httpx.Response:
        items = next(v for k, v in lists.items() if request.url.path.endswith(k))
        return httpx.Response(500) if down else httpx.Response(200, json={"success": True, "data": {"items": items}})

    init = httpx.AsyncClient.__init__
    monkeypatch.setattr(
        httpx.AsyncClient,
        "__init__",
        lambda self, **kw: init(self, **(kw | {"transport": httpx.MockTransport(answer)})),
    )

    def shown() -> tuple[list[str], list[str]]:
        events, news = divera_wall.for_the_wall(NOW)
        return [e.title for e in events], [n.title for n in news]

    assert shown() == ([], [])  # the wall never waits for Divera
    await divera_wall._running
    assert shown() == (["Beginnt", "Übung"], ["Neu"])
    down = True
    await divera_wall.refresh()
    assert shown() == (["Beginnt", "Übung"], ["Neu"])


# --- any vendor, or none ------------------------------------------------------------------


async def test_without_an_alerting_system_the_monitor_shows_the_einsaetze(terminal, db_session, monkeypatch):
    monkeypatch.setattr(wall, "credential", lambda _name: "")
    db_session.add(Incident(title="Aus der Leitstelle", source="fe2", source_ref="7", status="offen"))
    await db_session.commit()
    body = (await terminal.get("/api/monitor")).json()
    assert [a["title"] for a in body["alarms"]] == ["Aus der Leitstelle"]
    assert (body["feed"], body["events"], body["news"]) == (None, [], [])


async def test_another_alerting_system_needs_no_change_in_the_monitor(terminal, db_session, monkeypatch):
    class Other:
        async def answers(self, _db, _incident_id, _now):
            return wall.Answers(coming=5, not_coming=1, by_category=Counter({"Truppmann": 4}))

        async def waiting(self, _db, now):
            return [wall.WaitingAlarm(uuid.uuid4(), "Wartet", None, None, None, None, now, None)]

        def categories(self):
            return wall.Categories(names=["Truppmann"])

        def board(self, now):
            return [], [wall.MonitorNews(title="Hallo", text=None, at=now)]

        async def feed(self, _db, now):
            return wall.MonitorFeed(source="Anderes System", ok=True, last_success=now)

    monkeypatch.setattr("app.api.monitor.source", Other)
    db_session.add(Incident(title="Läuft", source="fe2", status="offen", started_at=NOW - timedelta(hours=1)))
    await db_session.commit()
    body = (await terminal.get("/api/monitor")).json()
    assert [(a["title"], a["coming"]) for a in body["alarms"]] == [("Wartet", None), ("Läuft", 5)]
    assert body["alarms"][1]["categories"] == [{"name": "Truppmann", "short": None, "count": 4}]
    assert (body["feed"]["source"], body["news"][0]["title"]) == ("Anderes System", "Hallo")


def test_no_vendor_is_named_in_the_monitor():
    root = Path(__file__).resolve().parents[2]
    files = [root / "backend/app/api/monitor.py", *(root / "src/monitor").glob("*"), root / "src/lib/monitor.ts"]
    named = [f.name for f in files if ".test." not in f.name and "divera" in f.read_text().lower()]
    assert named == []


# --- the categories ------------------------------------------------------------------------

PULL_ALL = {
    "data": {
        "cluster": {
            "status": {"1": {"name": "Komme"}},
            "qualification": {
                "5": {"name": "Atemschutz"},
                "6": {"name": "Maschinist", "shortname": "Ma"},
                "7": {"name": "Offizier"},
            },
            "qualificationsorting": [7, 5, 6],
            "consumer": {
                "101": {"qualifications": [5, 7]},
                "102": {"qualifications": [{"id": 5}]},
                "103": {"qualifications": [6]},
            },
        }
    }
}


@pytest.mark.parametrize(
    ("chosen", "shown"),
    [
        ([], [("Offizier", None, 1), ("Atemschutz", None, 2)]),
        # the station's own list, in its order, by short form too; 0 stands, and an unknown name is no 0
        (["MA", "Atemschutz", "Taucher"], [("Maschinist", "Ma", 0), ("Atemschutz", None, 2)]),
    ],
)
async def test_the_categories_count_those_who_are_coming(terminal, db_session, chosen, shown):
    divera_responses.remember_catalogue(PULL_ALL)
    row = await db_session.get(DeploymentConfig, 1)
    row.config_json = {"monitor": {"categories": chosen}}
    people = [Personnel(display_name=f"P{i}") for i in range(3)]
    inc = Incident(title="Brand", source="divera", status="offen")
    db_session.add_all([inc, *people])
    await db_session.flush()
    ids = [str(p.id) for p in people]
    for i, person in enumerate(people):
        db_session.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id=str(101 + i)))
    db_session.add(
        DiveraEmergency(
            divera_id=1,
            title="B",
            ts_create=int(NOW.timestamp()),
            is_taken=True,
            taken_incident_id=inc.id,
            responses_json=_answers(ids[:2], ids[2:]),  # the Maschinist is not coming
        )
    )
    await db_session.commit()
    r = await terminal.get("/api/monitor")
    (alarm,) = r.json()["alarms"]
    assert [(c["name"], c["short"], c["count"]) for c in alarm["categories"]] == shown
    assert not any(i in r.text for i in ids)


def _crew_feed(monkeypatch, statuses: dict[int, int]) -> dict:
    """Divera with three people in two groups; `state["down"]` stops its answers."""
    monkeypatch.setattr(wall, "credential", lambda _name: "geheim")
    monkeypatch.setattr(divera_wall, "credential", lambda _name: "geheim")
    cluster = {
        "status": {
            "1": {"name": "nicht einsatzbereit"},
            "2": {"name": "einsatzbereit"},
            "3": {"name": "ich komme nicht"},
            "4": {"name": "ich komme"},
        },
        "group": {"7": {"name": "Gruppe 2 Rot"}, "8": {"name": "Gruppe 9 Tagespikett"}},
        "consumer": {"101": {"groups": [7, 8]}, "102": {"groups": [7]}, "103": {"groups": [8]}},
    }
    people = [{"user_cluster_relation_id": u, "status_id": s, "lastname": "Muster"} for u, s in statuses.items()]
    state = {"down": False}

    def answer(request: httpx.Request) -> httpx.Response:
        data = {"/api/v2/pull/all": {"cluster": cluster}, "/api/users": people}.get(request.url.path, {"items": {}})
        return httpx.Response(500) if state["down"] else httpx.Response(200, json={"success": True, "data": data})

    init = httpx.AsyncClient.__init__
    monkeypatch.setattr(
        httpx.AsyncClient,
        "__init__",
        lambda self, **kw: init(self, **(kw | {"transport": httpx.MockTransport(answer)})),
    )
    return state


async def test_the_waiting_wall_counts_who_is_ready_per_group(terminal, db_session, monkeypatch):
    _crew_feed(monkeypatch, {101: 2, 102: 1, 103: 2})
    assert (await terminal.get("/api/monitor")).json()["ready"] is None
    assert divera_wall._crew_running is None  # a station without groups reads nobody's status

    (await db_session.get(DeploymentConfig, 1)).config_json = {
        "monitor": {
            "groups": [
                {"group": "gruppe 9 tagespikett", "label": "TgP (9)"},
                {"group": "Gruppe 2 Rot", "label": "Rot (2)", "color": "red"},
                {"group": "Gibt es nicht"},
            ]
        }
    }
    await db_session.commit()
    assert (await terminal.get("/api/monitor")).json()["ready"] is None  # the wall never waits for Divera
    await divera_wall._crew_running
    r = await terminal.get("/api/monitor")
    assert r.json()["ready"] == {
        "ready": 2,
        "total": 3,
        "groups": [
            {"label": "TgP (9)", "color": None, "ready": 2, "total": 2},
            {"label": "Rot (2)", "color": "red", "ready": 1, "total": 2},
        ],
    }
    assert "Muster" not in r.text


async def test_old_ready_numbers_leave_the_wall(monkeypatch):
    state = _crew_feed(monkeypatch, {101: 2})
    await divera_wall.refresh_crew()
    state["down"] = True
    await divera_wall.refresh_crew()
    assert divera_wall.ready_now({}).ready == 1
    for kept, age in (("_crew", divera_wall.CREW_MAX_AGE_SECONDS), ("_groups", divera_wall.MAX_AGE_SECONDS)):
        with monkeypatch.context() as m:
            at, value = getattr(divera_wall, kept)
            m.setattr(divera_wall, kept, (at - age - 1, value))
            assert divera_wall.ready_now({}) is None


async def test_who_is_on_the_way_counts_as_ready(monkeypatch):
    _crew_feed(monkeypatch, {101: 1, 102: 2, 103: 3, 104: 4})
    await divera_wall.refresh_crew()
    ready = divera_wall.ready_now({})
    assert (ready.ready, ready.total) == (2, 4)


def test_a_key_that_may_not_see_the_qualifications_says_nothing():
    blind = {"data": {"cluster": {"qualification": {}, "consumer": {"101": {"qualifications": []}}}}}
    assert divera_responses.parse_qualifications(blind) is None


# --- the route -----------------------------------------------------------------------------


async def test_the_route_is_asked_once_and_never_waited_for(monkeypatch):
    monkeypatch.setattr(routing.settings, "routing_url", "https://osrm.example")
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        line = [[7.55, 47.51], [7.56, 47.52]]
        return httpx.Response(200, json={"routes": [{"distance": 1688.7, "geometry": {"coordinates": line}}]})

    init = httpx.AsyncClient.__init__
    monkeypatch.setattr(
        httpx.AsyncClient,
        "__init__",
        lambda self, **kw: init(self, **(kw | {"transport": httpx.MockTransport(answer)})),
    )
    here, there = (7.55, 47.51), (7.56, 47.52)
    assert routing.route(here, there) is None
    assert routing.route(here, there) is None
    await next(iter(routing._running.values()))
    way = routing.route(here, there)
    assert way is not None and len(way.line) == 2
    assert asked == ["/route/v1/driving/7.55,47.51;7.56,47.52"]
    assert routing.route(None, there) is None


async def test_the_route_ends_on_the_street_of_the_address(monkeypatch):
    """A house beside the Magazin: the lane behind it is closer to the pin than its own street."""
    monkeypatch.setattr(routing.settings, "routing_url", "https://osrm.example")
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        if "/nearest/" in request.url.path:
            near = [("Langegasse", 11, [7.1, 47.1]), ("Bottmingerstrasse", 12, [7.2, 47.2])]
            return httpx.Response(
                200, json={"waypoints": [{"name": n, "distance": d, "location": p} for n, d, p in near]}
            )
        return httpx.Response(
            200, json={"routes": [{"distance": 60, "geometry": {"coordinates": [[7, 47], [7.2, 47.2]]}}]}
        )

    init = httpx.AsyncClient.__init__
    monkeypatch.setattr(
        httpx.AsyncClient,
        "__init__",
        lambda self, **kw: init(self, **(kw | {"transport": httpx.MockTransport(answer)})),
    )
    routing.route((7.0, 47.0), (7.15, 47.15), "Bottmingerstr. 51, 4104 Oberwil")
    await next(iter(routing._running.values()))
    assert asked[-1] == "/route/v1/driving/7.0,47.0;7.2,47.2"


async def test_a_failed_route_rests_before_it_is_asked_again(monkeypatch):
    monkeypatch.setattr(routing.settings, "routing_url", "https://osrm.example")
    init = httpx.AsyncClient.__init__
    down = httpx.MockTransport(lambda _request: httpx.Response(503))
    monkeypatch.setattr(httpx.AsyncClient, "__init__", lambda self, **kw: init(self, **(kw | {"transport": down})))
    assert routing.route((7.55, 47.51), (7.56, 47.52)) is None
    await next(iter(routing._running.values()))
    assert routing.route((7.55, 47.51), (7.56, 47.52)) is None
    assert not routing._running


async def test_a_page_of_the_station_is_handed_to_the_screen_and_only_over_https(terminal, db_session):
    row = await db_session.get(DeploymentConfig, 1)
    row.config_json = {"monitor": {"embed": "https://weather.example/"}}
    await db_session.commit()
    assert (await terminal.get("/api/monitor")).json()["embed"] == "https://weather.example/"
    with pytest.raises(ValueError, match="https"):
        MonitorConfig(embed="javascript:alert(1)")


# --- the way in ----------------------------------------------------------------------------


async def test_a_broken_way_in_is_on_the_wall_and_a_silent_status_page_is_not_fine(terminal, monkeypatch):
    async def shown() -> dict | None:
        body = (await terminal.get("/api/monitor")).json()["alarm_path"]
        if alarm_path._running:
            await alarm_path._running
        return body

    assert await shown() is None  # no status page, no word about it

    monkeypatch.setattr(alarm_path.settings, "alarm_status_url", "https://status.example")
    answers = [
        httpx.Response(200, json={"overall": "down", "reason": "Kein Modem empfängt.", "path": []}),
        httpx.Response(200, json={"overall": "great"}),
        httpx.Response(503),
    ]
    transport = httpx.MockTransport(lambda _request: answers.pop(0))
    ask = httpx.AsyncClient
    monkeypatch.setattr(alarm_path.httpx, "AsyncClient", lambda **kw: ask(**kw, transport=transport))
    clock = [1000.0]
    monkeypatch.setattr(alarm_path.time, "monotonic", lambda: clock[0])
    broken = {"state": "down", "reason": "Kein Modem empfängt."}
    assert await shown() is None  # asked in the background
    assert await shown() == broken
    clock[0] += alarm_path.REFRESH_SECONDS  # an answer nobody understands keeps the last one
    await shown()
    assert await shown() == broken
    clock[0] += alarm_path.UNKNOWN_AFTER_SECONDS
    assert (await shown())["state"] == "unknown"


# --- the weather ---------------------------------------------------------------------------


def _open_meteo() -> dict:
    """Five days in Swiss winter time, asked at 22:15 local time."""
    midnight = int(datetime(2026, 12, 26, 23, tzinfo=UTC).timestamp())
    n = 5 * 24
    hourly = {
        "time": [midnight + i * 3600 for i in range(n)],
        "temperature_2m": [float(i) for i in range(n)],
        "precipitation": [0.0] * n,
        "weather_code": [3] * n,
        "wind_gusts_10m": [float(i) for i in range(n)],
        "wind_direction_10m": [200] * n,
        "is_day": [0] * n,
    }
    hourly["precipitation"][28] = 1.2  # fell between 03:00 and 04:00 on the 28th
    hourly["weather_code"][27] = 61
    hourly["weather_code"][31] = 61  # drizzle in the forecast, and no millimetre of it
    return {
        "utc_offset_seconds": 3600,
        "current": {
            "time": midnight + 22 * 3600 + 900,
            "temperature_2m": 6.1,
            "wind_speed_10m": 3,
            "wind_gusts_10m": 7,
            "wind_direction_10m": 203,
            "weather_code": 3,
            "is_day": 0,
        },
        "hourly": hourly,
        "daily": {
            "time": [midnight + i * 86400 for i in range(5)],
            "temperature_2m_max": [1, 2, 3, 4, 5],
            "temperature_2m_min": [0, 0, 0, 0, 0],
            "precipitation_sum": [0, 0, 0, 0, 0],
            "weather_code": [61, 3, 3, 3, 3],
            "wind_gusts_10m_max": [9, 9, 9, 9, 9],
        },
    }


def test_the_forecast_runs_in_steps_of_the_stations_own_clock():
    seen = forecast.parse(_open_meteo())
    assert [h.at.hour for h in seen.hours] == [23, 2, 5, 8, 11, 14]  # 00, 03, 06 … local time
    assert [(h.rain, h.code) for h in seen.hours[:3]] == [(0.0, 3), (1.2, 61), (0.0, 3)]
    assert seen.hours[0].gust == 27  # the strongest of the three hours that follow
    # the day ahead from the running hour on, the strongest of each two hours
    assert [(g.at.hour, g.gust) for g in seen.gusts[:3]] == [(21, 24), (23, 26), (1, 28)] and len(seen.gusts) == 12
    assert [d.day.isoformat() for d in seen.days] == ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31"]


async def test_the_weather_is_off_until_a_station_wants_it_and_an_old_one_is_not_shown(
    terminal, db_session, monkeypatch
):
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.params["latitude"])
        return httpx.Response(200, json=_open_meteo()) if len(asked) == 1 else httpx.Response(503)

    ask = httpx.AsyncClient
    monkeypatch.setattr(forecast.httpx, "AsyncClient", lambda **kw: ask(**kw, transport=httpx.MockTransport(answer)))
    monkeypatch.setattr(forecast.settings, "open_meteo_url", "https://weather.example")
    clock = [1000.0]
    monkeypatch.setattr(forecast.time, "monotonic", lambda: clock[0])

    async def shown() -> dict | None:
        body = (await terminal.get("/api/monitor")).json()["weather"]
        if forecast._running:
            await forecast._running
        return body

    row = await db_session.get(DeploymentConfig, 1)
    row.config_json = {"monitor": {"station": [7.5618, 47.5164]}}
    await db_session.commit()
    assert await shown() is None and asked == []
    row.config_json = {"monitor": {"station": [7.5618, 47.5164], "weather": True}}
    await db_session.commit()
    assert await shown() is None
    assert (await shown())["now"]["temp"] == 6.1
    assert asked == ["47.52"]  # the place is rounded before it leaves
    clock[0] += forecast.MAX_AGE_SECONDS
    assert await shown() is None


# --- the vehicles and the hydrants ----------------------------------------------------------


def _tracker(name: str, status: str, lat: float, age: timedelta = timedelta()) -> traccar.VehiclePosition:
    return traccar.VehiclePosition(
        device_id=1,
        device_name=name,
        unique_id=name,
        status=status,
        latitude=lat,
        longitude=7.55,
        last_update=datetime.now(UTC) - age,
    )


async def test_each_vehicle_shows_the_last_thing_known_and_silence_is_not_known(terminal, db_session, monkeypatch):
    fleet = [{"id": i.lower(), "label": i} for i in ("TLF", "Pio", "MoWa", "MaWa", "TraWa")]
    row = await db_session.get(DeploymentConfig, 1)
    row.config_json = {"monitor": {"station": [7.55, 47.51]}, "fleet": {"vehicles": fleet}}
    left, there = "2026-12-29T18:04:10+00:00", "2026-12-29T18:09:00+00:00"
    times = [
        {"id": "tlf", "ausgerueckt": left, "vorOrt": there},
        {"id": "pio", "ausgerueckt": left, "vorOrt": left},  # both in one breath
    ]
    db_session.add(
        Incident(
            title="Brand", source="manual", status="offen", map_workspace_json={"reportMeta": {"fahrzeuge": times}}
        )
    )
    await db_session.commit()
    monkeypatch.setattr(wall_fleet, "fleet_source", lambda: "fake")
    # a parked tracker sleeps between its hourly reports (MoWa). The MaWa's is silent for longer: its last
    # place is no proof. The TraWa is somewhere else.
    trackers = [
        _tracker("mowa", "offline", 47.5102, timedelta(minutes=55)),
        _tracker("mawa", "online", 47.51, wall_fleet.MAX_FIX_AGE),
        _tracker("trawa", "online", 47.52),
    ]
    monkeypatch.setattr(wall_fleet, "fake_positions", trackers)
    wall = (await terminal.get("/api/monitor")).json()
    (alarm,) = wall["alarms"]
    assert [(p["label"], p["lat"]) for p in wall["positions"]] == [("TraWa", 47.52)]
    assert [(v["label"], v["state"]) for v in alarm["vehicles"]] == [
        ("TLF", "on_scene"),
        ("Pio", "on_scene"),
        ("MoWa", "station"),
        ("MaWa", None),
        ("TraWa", None),
    ]
    assert datetime.fromisoformat(alarm["vehicles"][0]["at"]) == datetime.fromisoformat(there)


async def test_the_wall_does_not_wait_for_the_trackers(monkeypatch):
    asked = []

    async def positions():
        asked.append(1)
        return [_tracker("tlf", "online", 47.51)]

    monkeypatch.setattr(wall_fleet, "fleet_source", lambda: "traccar")
    monkeypatch.setattr(wall_fleet, "cached_vehicle_positions", positions)
    clock = [1000.0]
    monkeypatch.setattr(wall_fleet.time, "monotonic", lambda: clock[0])
    fleet = [FleetVehicle(id="tlf", label="TLF")]
    assert wall_fleet.at_station((7.55, 47.51), fleet) == set()
    await wall_fleet._running
    assert wall_fleet.at_station((7.55, 47.51), fleet) == {"tlf"} and len(asked) == 1
    wall_fleet._last = (clock[0], [_tracker("tlf", "online", 47.51, wall_fleet.MAX_FIX_AGE)])
    assert wall_fleet.at_station((7.55, 47.51), fleet) == set()
    clock[0] += wall_fleet.MAX_AGE_SECONDS
    assert wall_fleet.at_station((7.55, 47.51), fleet) == set()
    await wall_fleet._running


async def test_the_close_up_gets_the_hydrants_around_the_place(terminal, db_session, monkeypatch):
    async def datasets(_db):
        return [ReferenceDataset(id="h", storage_key="h.json")]

    monkeypatch.setattr(hydrant_edge, "_hydrant_datasets", datasets)
    monkeypatch.setattr(hydrant_edge, "_points", lambda _keys: [(7.5501, 47.51), (7.56, 47.51)])
    monkeypatch.setattr(hydrant_edge, "_near_points", None)
    db_session.add_all(
        [
            Incident(title="Brand", source="manual", status="offen", lat=47.51, lng=7.55, started_at=NOW),
            Incident(title="Ohne Ort", source="manual", status="offen", started_at=NOW - timedelta(minutes=5)),
        ]
    )
    await db_session.commit()
    alarms = (await terminal.get("/api/monitor")).json()["alarms"]
    assert [a["hydrants"] for a in alarms] == [[[7.5501, 47.51]], []]

    def broken(_keys):
        raise ValueError

    monkeypatch.setattr(hydrant_edge, "_points", broken)
    monkeypatch.setattr(hydrant_edge, "_near_points", None)
    alarms = (await terminal.get("/api/monitor")).json()["alarms"]
    assert [a["hydrants"] for a in alarms] == [[], []]
