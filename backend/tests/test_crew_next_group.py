"""Which alarm group an officer sees as the next to call (crew/next_group.py)."""

from datetime import UTC, datetime, timedelta

import pytest
from pydantic import TypeAdapter, ValidationError

from app.crew.next_group import next_group
from app.schemas import CrewConfig, DeploymentConfigIn
from tests.crew_support import bearer, device, group, person, publish, read_released, set_key, sign_in, switch_on
from tests.ov_support import login

WORKDAYS = ["mon", "tue", "wed", "thu", "fri"]
DAY = {"key": "day", "days": WORKDAYS, "from": "07:00", "to": "17:00"}
ORDER = {"system": "order", "order": ["a", "b", "c", "d"], "everybody": "all", "windows": [DAY]}
AVAILABLE = {"a": 3, "b": 0, "c": 5, "d": 5, "day": 2, "all": 13}
#: a Monday evening, outside the window
EVENING = datetime(2026, 12, 28, 20, 0, tzinfo=UTC)
NOON = datetime(2026, 12, 28, 11, 0, tzinfo=UTC)


def _next(rule: dict | None, alarmed: list[str], now: datetime = EVENING, available: dict[str, int] = AVAILABLE):
    return next_group(CrewConfig.model_validate({"nextGroup": rule}).nextGroup, available, alarmed, now)


@pytest.mark.parametrize(
    ("alarmed", "now", "want"),
    [
        # 1. everybody has it, or nothing is left
        (["all"], EVENING, None),
        (["all"], NOON, None),
        (["a", "b", "c", "d", "day", "all"], EVENING, None),
        # 2. inside the window its group goes first, until it has the alarm
        ([], NOON, "day"),
        (["b"], NOON, "day"),
        (["a", "b", "c", "d"], NOON, "day"),
        (["day"], NOON, "a"),
        (["day", "b"], NOON, "c"),
        # 3. the one after the last, around the end, without those that have it
        ([], EVENING, "a"),
        (["day"], EVENING, "a"),
        (["a"], EVENING, "b"),
        (["d"], EVENING, "a"),
        (["d", "a"], EVENING, "b"),
        (["b", "d"], EVENING, "a"),
        (["c", "a"], EVENING, "d"),
        # 4. the whole order has it
        (["a", "b", "c", "d"], EVENING, "all"),
        (["a", "b", "c", "d", "day"], NOON, "all"),
    ],
)
def test_the_groups_take_turns(alarmed, now, want):
    assert _next(ORDER, alarmed, now) == want


def test_without_a_group_of_everybody_the_order_just_ends():
    rule = {"system": "order", "order": ["a", "b"]}
    assert _next(rule, ["b"]) == "a"
    assert _next(rule, ["a", "b"]) is None
    assert _next(None, ["a"]) is None


def test_a_group_the_station_no_longer_has_is_skipped():
    left = {"b": 1, "c": 1}
    assert _next(ORDER, ["b"], NOON, left) == "c"
    assert _next(ORDER, ["c"], NOON, left) == "b"
    assert _next(ORDER, ["b", "c"], NOON, left) is None


@pytest.mark.parametrize(
    ("now", "inside"),
    [
        # winter: local time is UTC+1
        (datetime(2026, 12, 28, 5, 59, 59, tzinfo=UTC), False),
        (datetime(2026, 12, 28, 6, 0, tzinfo=UTC), True),
        (datetime(2026, 12, 28, 15, 59, 59, tzinfo=UTC), True),
        (datetime(2026, 12, 28, 16, 0, tzinfo=UTC), False),
        # summer: UTC+2
        (datetime(2026, 7, 6, 4, 59, 59, tzinfo=UTC), False),
        (datetime(2026, 7, 6, 5, 0, tzinfo=UTC), True),
        (datetime(2026, 7, 6, 15, 0, tzinfo=UTC), False),
        # Saturday
        (datetime(2026, 12, 26, 11, 0, tzinfo=UTC), False),
    ],
)
def test_the_window_has_the_stations_time(now, inside):
    assert _next(ORDER, ["a"], now) == ("day" if inside else "b")


@pytest.mark.parametrize(
    ("now", "inside"),
    [
        (datetime(2026, 12, 25, 20, 59, tzinfo=UTC), False),
        # Friday 23:30 local is still Friday, 23:30 UTC is Saturday morning of the same night
        (datetime(2026, 12, 25, 22, 30, tzinfo=UTC), True),
        (datetime(2026, 12, 25, 23, 30, tzinfo=UTC), True),
        (datetime(2026, 12, 26, 4, 59, tzinfo=UTC), True),
        (datetime(2026, 12, 26, 5, 0, tzinfo=UTC), False),
        # the night from Saturday to Sunday, and from Sunday to Monday
        (datetime(2026, 12, 26, 22, 30, tzinfo=UTC), False),
        (datetime(2026, 12, 28, 2, 0, tzinfo=UTC), False),
    ],
)
def test_a_window_over_midnight_belongs_to_the_day_it_starts_on(now, inside):
    night = {**DAY, "from": "22:00", "to": "06:00"}
    assert _next({**ORDER, "windows": [night]}, ["a"], now) == ("day" if inside else "b")


def test_the_group_with_the_most_people_available():
    rule, groups = {"system": "available"}, {"a": 3, "b": 0, "c": 5, "d": 5}
    assert _next(rule, [], available=groups) == "c"
    assert _next(rule, ["c"], available=groups) == "d"
    assert _next(rule, ["c", "d"], available=groups) == "a"
    # nobody there: no hint
    assert _next(rule, ["a", "c", "d"], available=groups) is None


@pytest.mark.parametrize(
    "over",
    [
        {"system": "dice"},
        {"order": []},
        {"order": ["a", "a"]},
        {"everybody": "a"},
        {"windows": [{**DAY, "from": "24:00"}]},
        {"windows": [{**DAY, "days": ["montag"]}]},
        {"windows": [{**DAY, "days": []}]},
    ],
)
def test_a_wrong_rule_is_refused(over):
    with pytest.raises(ValidationError):
        CrewConfig.model_validate({"nextGroup": {**ORDER, **over}})


def test_the_rule_is_stored_as_it_was_written():
    """The admin page writes back the whole document it read."""
    doc = DeploymentConfigIn.model_validate({"crew": {"nextGroup": ORDER}}).model_dump(mode="json")
    assert doc["crew"]["nextGroup"] == ORDER
    assert TypeAdapter(CrewConfig).validate_python(doc["crew"]).nextGroup is not None


async def test_only_an_officer_sees_the_groups_and_the_next_one(client, db_session, tmp_path, editor, admin_login):
    # no window: this test runs at any hour
    rule = {**ORDER, "order": ["a", "b"], "windows": []}
    await switch_on(db_session, nextGroup=rule)
    await set_key(db_session)
    who = {n: await person(db_session, f"Muster {n}", n) for n in ("1", "2", "3")}
    files = [
        group("a", "1", "2"),
        group("b", "2", "3"),
        group("all", "1", "2", "3"),
        group("officers", "1", kind="function"),
    ]
    await set_key(db_session, "station_index_source", publish(tmp_path, groups=files))
    await read_released(db_session)
    officer, crewman = await sign_in(db_session, who["1"]), await sign_in(db_session, who["2"])
    for n, c in enumerate((officer, crewman)):
        await c.put(f"/api/crew/devices/phone-000{n}", json=device())
    now = datetime.now(UTC)
    away = {"available": False, "source": "manual", "at": now.isoformat()}
    assert (await crewman.put("/api/crew/status", json=away)).is_success

    async def _alarm(**over) -> None:
        body = {
            "rev": 1,
            "kind": "alarm",
            "mode": "live",
            "title": "Brand klein",
            "address": "Beispielweg 1",
            "text": "",
            "group_keys": ["a"],
            "person_ids": [str(p.id) for p in who.values()],
            "dispatched_at": (now - timedelta(minutes=1)).isoformat(),
            **over,
        }
        r = await client.put("/api/crew/sender/alarms/ruf-1", json=body, headers=bearer())
        assert r.status_code == 204, r.text

    async def _seen(c) -> list[tuple]:
        """From each route that shows an alarm."""
        press = {"answer": "coming", "at": now.isoformat()}
        bodies = [
            (await c.get("/api/crew/alarms")).json()[0],
            (await c.get("/api/crew/alarms/ruf-1")).json(),
            (await c.put("/api/crew/alarms/ruf-1/answer", json=press)).json(),
            *(await c.get("/api/crew/me")).json()["alarms_open"],
        ]
        return [(b["alarm_groups"], b["next_group"]) for b in bodies]

    await _alarm()
    # Two is away, Three has no phone and never said a word
    want = [
        {"key": "a", "name": "Gruppe a", "short": None, "available": 1, "total": 2, "alarmed": True},
        {"key": "b", "name": "Gruppe b", "short": None, "available": 0, "total": 2, "alarmed": False},
        {"key": "all", "name": "Gruppe all", "short": None, "available": 1, "total": 3, "alarmed": False},
    ]
    assert await _seen(officer) == [(want, "b")] * 4
    assert await _seen(crewman) == [(None, None)] * 4
    await _alarm(rev=2, group_keys=["a", "b"])
    assert (await _seen(officer))[1][1] == "all"
    # over: nobody is called any more
    await _alarm(rev=3, closed_at=now.isoformat())
    assert await _seen(officer) == [(None, None)] * 3

    # The rule itself goes to the admin only.
    async def _rule() -> dict | None:
        return (await client.get("/api/config")).json()["crew"]["nextGroup"]

    await login(client, editor)
    assert await _rule() is None
    await admin_login(client)
    assert await _rule() == rule
