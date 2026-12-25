"""The difference instead of the blob (app/workspace_changes, 25.12.2026).

What every test holds: whatever the server answers to a device that says which copy it has, the
device ends with the blob a download gives – and when the server is not sure, it sends the blob.
The client half is src/lib/api/workspaceChanges.test.ts, on the same fixture file.
"""

import copy
import json
import os
import random
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select

from app import workspace_changes as wc
from app.models import Incident, IncidentEvent

SHARED = json.loads((Path(__file__).parent / "fixtures" / "workspace_changes.json").read_text(encoding="utf-8"))
CASES = SHARED["cases"]


pg_only = pytest.mark.skipif(
    not os.environ.get("KPF_TEST_BASE_DATABASE_URL"), reason="needs JSONB's key order: SQLite keeps the client's"
)


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _incident(client) -> str:
    r = await client.post("/api/incidents", json={"title": "Differenz Test"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _save(client, inc: str, rev: int, ws: dict, writer: str = "a", route: str = "") -> None:
    body = {"trupps": ws["trupps"]} if route == "/trupps" else {"workspace": ws}
    r = await client.put(
        f"/api/incidents/{inc}/workspace{route}", json={**body, "base_rev": rev}, headers={"X-Workspace-Writer": writer}
    )
    assert r.status_code == 200, r.text
    assert r.json()["workspace_rev"] == rev + 1


async def _read(client, inc: str, query: str = "") -> dict:
    r = await client.get(f"/api/incidents/{inc}/workspace{query}")
    assert r.status_code == 200, r.text
    return r.json()


def _follow(held: dict, answer: dict) -> dict:
    """What the device makes of a changes answer – refused when it is not the server's blob."""
    for steps in answer["changes"]:
        held = wc.apply(held, steps)
    assert wc.check_of(wc.text_of(held)) == answer["check"]
    return held


def _row(rid: str, **more) -> dict:
    return {"id": rid, **more}


# ── the difference itself ──────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_both_halves_write_apply_and_check_a_difference_alike(case):
    before, after = wc._as_stored(case["before"]), wc._as_stored(case["after"])
    untouched = copy.deepcopy(before)
    got = wc.apply(before, case["steps"])
    assert wc.text_of(got) == wc.text_of(after)
    assert wc.check_of(wc.text_of(got)) == case["check"]
    assert before == untouched
    assert wc.diff(case["before"], case["after"]) == case["steps"]


@pytest.mark.parametrize(
    "steps",
    [
        [["=", ["rows", "gone", "n"], 1]],
        [["-", ["nokey"]]],
        [["-", []]],
        [["+", ["rows"], 9, {"id": "x"}]],
        [["+", ["rows"], True, {"id": "x"}]],
        [["+", ["n"], 0, {"id": "x"}]],
        [["=", ["n", "deeper"], 1]],
        [["=", ["rows", 0], 1]],
        [["=", "rows", 1]],
        [["=", ["n"]]],
        [["?", ["n"], 1]],
        [[]],
        [7],
    ],
)
def test_steps_that_do_not_fit_are_refused(steps):
    with pytest.raises(ValueError):
        wc.apply({"n": 1, "rows": [{"id": "a"}]}, steps)


def test_a_number_that_postgres_keeps_with_its_scale_is_the_same_number():
    assert wc.text_of({"a": 7.0, "b": [1.0, 2.50, -0.0, 1e16, 1e21]}) == '{"a":7,"b":[1,2.5,0,10000000000000000,1e+21]}'


def test_a_text_that_reads_like_a_number_is_not_one():
    """Two texts that differ by «.0» are two texts: the check must not call them the same."""
    assert wc.text_of({"n": 7.0, "t": "1.0, Einheit"}) == '{"n":7,"t":"1.0, Einheit"}'
    assert wc.check_of(wc.text_of({"t": "1.0, Einheit"})) != wc.check_of(wc.text_of({"t": "1, Einheit"}))


# ── the read with `have` ───────────────────────────────────────────────────────────────────────


async def test_a_follower_gets_what_another_device_changed(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    first = {"trupps": [_row("t1", n=1), _row("t2", n=1)], "objects": [_row(f"o{i}", x=i / 7) for i in range(50)]}
    await _save(client, inc, 0, first)
    held = (await _read(client, inc))["workspace"]
    await _save(client, inc, 1, {**first, "trupps": [_row("t1", n=1), _row("t2", n=2)]}, writer="b")

    answer = await _read(client, inc, "?since=1&writer=a&have=1")
    assert answer["workspace_rev"] == 2
    assert "workspace" not in answer
    assert answer["changes"] == [[["=", ["trupps", "t2", "n"], 2]]]
    assert _follow(held, answer) == (await _read(client, inc))["workspace"]


async def test_a_device_that_holds_the_current_copy_gets_no_blob_after_a_restart_either(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    held = (await _read(client, inc))["workspace"]
    wc._changes.clear()  # the process is new, its record empty

    answer = await _read(client, inc, "?have=1")
    assert answer["changes"] == []
    assert _follow(held, answer) == {"a": 1}


async def test_after_a_restart_a_follower_behind_gets_the_blob(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    await _save(client, inc, 1, {"a": 2})
    wc._changes.clear()

    answer = await _read(client, inc, "?since=1&have=1")
    assert answer == {"workspace": {"a": 2}, "workspace_rev": 2, "changes": None}


@pytest.mark.parametrize("have", [-1, 9])
async def test_a_copy_the_server_does_not_know_is_answered_with_the_blob(client, editor, have):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    assert await _read(client, inc, f"?have={have}") == {"workspace": {"a": 1}, "workspace_rev": 1, "changes": None}


async def test_an_older_client_gets_the_answer_it_was_built_for(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    await _save(client, inc, 1, {"a": 2})
    assert await _read(client, inc, "?since=1") == {"workspace": {"a": 2}, "workspace_rev": 2}
    assert await _read(client, inc) == {"workspace": {"a": 2}, "workspace_rev": 2}


async def test_own_saves_are_still_the_bodyless_304(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1}, writer="a")
    r = await client.get(f"/api/incidents/{inc}/workspace?since=0&writer=a&have=0")
    assert (r.status_code, r.headers["X-Workspace-Rev"]) == (304, "1")


async def test_the_question_which_save_landed_is_answered_beside_the_changes(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    save = "sv1760800000000-1abc"
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": {"a": 2}, "base_rev": 1, "save": save})
    assert r.status_code == 200
    answer = await _read(client, inc, "?after=1&have=1")
    assert (answer["next_save"], answer["changes"]) == (save, [[["=", ["a"], 2]]])


async def test_a_wrong_record_never_passes_for_the_blob(client, editor):
    """A revision number given twice (the demo reset sets it back): the record says what the OLD
    revision 2 changed. The check is of the blob in the database, so the device sees the doubt."""
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    held = (await _read(client, inc))["workspace"]
    await _save(client, inc, 1, {"a": 2})
    wc._record(uuid.UUID(inc), 2, '[["=",["a"],99]]')
    with pytest.raises(AssertionError):
        _follow(held, await _read(client, inc, "?have=1"))


async def test_a_refused_save_records_nothing(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": {"a": 9}, "base_rev": 0})
    assert r.status_code == 409
    assert list(wc._changes[uuid.UUID(inc)]) == [1]


async def test_the_memory_is_bounded(client, editor, monkeypatch):
    monkeypatch.setattr(wc, "_REVS_KEPT", 3)
    monkeypatch.setattr(wc, "_INCIDENTS_KEPT", 2)
    await _login(client, editor)
    incs = [await _incident(client) for _ in range(3)]
    for inc in incs:
        for rev in range(5):
            await _save(client, inc, rev, {"n": rev})
    assert [str(i) for i in wc._changes] == incs[1:]
    assert list(wc._changes[uuid.UUID(incs[2])]) == [3, 4, 5]
    assert (await _read(client, incs[2], "?have=2"))["changes"] == [[["=", ["n"], n]] for n in (2, 3, 4)]
    assert (await _read(client, incs[2], "?have=1"))["changes"] is None


async def test_a_change_too_large_to_keep_is_the_blob(client, editor, monkeypatch):
    monkeypatch.setattr(wc, "_MAX_CHARS", 50)
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    await _save(client, inc, 1, {"a": "x" * 60})
    assert (await _read(client, inc, "?have=1"))["changes"] is None


async def test_the_servers_own_write_is_on_record_too(client, editor, db_session):
    """The milestone webhook and the vehicles' GPS presence write past the save path."""
    from app.api.alarms import cas_workspace

    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1, "reportMeta": {"fahrzeuge": []}})
    held = (await _read(client, inc))["workspace"]
    row = {"id": "tlf", "vorOrt": "2026-12-24T20:00:00+00:00"}
    assert await cas_workspace(
        db_session, uuid.UUID(inc), lambda ws: ({**(ws or {}), "reportMeta": {"fahrzeuge": [row]}}, True)
    )
    await db_session.commit()
    answer = await _read(client, inc, "?since=1&writer=a&have=1")
    assert answer["changes"] == [[["+", ["reportMeta", "fahrzeuge"], 0, row]]]
    assert _follow(held, answer) == (await _read(client, inc))["workspace"]


@pg_only
async def test_any_run_of_saves_leads_every_follower_to_the_blob(client, editor):
    """Random edits by two devices on every route; followers that are any number of revisions
    behind. Each one ends with the blob a download gives, and none of them had to download it."""
    rng = random.Random(25122026)
    await _login(client, editor)
    inc = await _incident(client)
    numbers = [0, 1, 7.0, 0.5, 1e-7, 0.00001234, 47.5123456, 0.1 + 0.2, None, True, "Tür", "7.0,", "😀"]
    fresh = iter(range(10_000))

    def row() -> dict:
        return {"id": f"r{next(fresh)}", rng.choice(["x", "zz", "ä", "note"]): rng.choice(numbers), "sub": []}

    def edited(rows: list) -> list:
        rows = [copy.deepcopy(r) for r in rows if rng.random() > 0.1]
        for r in rows:
            if rng.random() < 0.3:
                r[rng.choice(["x", "zz", "ä", "note"])] = rng.choice(numbers)
            if rng.random() < 0.2:
                r["sub"].insert(rng.randint(0, len(r["sub"])), {"id": f"s{next(fresh)}", "v": rng.choice(numbers)})
        if rng.random() < 0.6:
            rows.insert(rng.randint(0, len(rows)), row())
        if rng.random() < 0.05:
            rng.shuffle(rows)
        return rows

    ws: dict = {"trupps": [], "objects": [], "board": {}}
    held: dict[int, dict] = {}
    for rev in range(40):
        ws = {**ws, "trupps": edited(ws["trupps"])}
        route = rng.choice(["", "", "/trupps"])
        if route == "":
            plan = rng.choice(["eg", "1.OG", "Übersicht"])
            ws = {**ws, "objects": edited(ws["objects"])}
            ws = {**ws, "board": {**ws["board"], plan: edited(ws["board"].get(plan, []))}}
        await _save(client, inc, rev, ws, writer=rng.choice("ab"), route=route)
        whole = (await _read(client, inc))["workspace"]
        for behind in (0, 1, rng.randint(2, 12)):
            have = rev + 1 - behind
            if have in held or behind == 0:
                answer = await _read(client, inc, f"?have={have}")
                assert answer["changes"] is not None and len(answer["changes"]) == behind
                assert wc.text_of(_follow(held.get(have, whole), answer)) == wc.text_of(whole)
        held[rev + 1] = whole


# ── the save as changes ────────────────────────────────────────────────────────────────────────


async def _save_changes(client, inc: str, rev: int, before: dict, after: dict, **more):
    body = {"changes": wc.diff(before, after), "check": wc.check_of(wc.text_of(wc._as_stored(after))), "base_rev": rev}
    return await client.put(
        f"/api/incidents/{inc}/workspace/changes", json={**body, **more}, headers={"X-Workspace-Writer": "a"}
    )


async def _record(db, inc: str) -> list:
    """What the audit says about the saves of an Einsatz, without what every Einsatz has of its own."""
    rows = await db.execute(
        select(IncidentEvent.op_type, IncidentEvent.source, IncidentEvent.user_id, IncidentEvent.payload_json)
        .where(IncidentEvent.incident_id == uuid.UUID(inc), IncidentEvent.op_type.like("workspace.%"))
        .order_by(IncidentEvent.seq)
    )
    return [tuple(row) for row in rows]


@pg_only
async def test_a_save_as_changes_is_the_full_save(client, editor, db_session):
    """The same saves on two Einsätze, whole on one and as changes on the other: the same blob, the
    same audit. With what the server itself does to a blob: a hostile colour is scrubbed, the
    vehicles' `gps` stands, a check-in is noted."""
    await _login(client, editor)
    whole, changes = await _incident(client), await _incident(client)
    gps = {"id": "tlf", "gps": {"zone": "vorOrt", "at": "2026-12-24T20:00:00Z"}}
    states = [
        {"schemaVersion": 4, "objects": [_row(f"o{i}", x=i / 7) for i in range(9)], "attendance": {}},
        {
            "schemaVersion": 4,
            "objects": [_row(f"o{i}", x=i / 7) for i in range(9)],
            "attendance": {"p1": {"in": "20:00"}},
        },
        {
            "schemaVersion": 4,
            "objects": [_row("o1", x=1 / 7, color='red" onload="x')],
            "attendance": {"p1": {"in": "20:00"}},
        },
        {"schemaVersion": 4, "objects": [], "attendance": {}, "reportMeta": {"fahrzeuge": [gps], "note": "ü"}},
        {
            "schemaVersion": 4,
            "objects": [],
            "attendance": {},
            "reportMeta": {"fahrzeuge": [{"id": "tlf"}], "note": "ü"},
        },
    ]
    for rev, state in enumerate(states):
        save = f"sv176080000000{rev}-1abc"
        r = await client.put(
            f"/api/incidents/{whole}/workspace", json={"workspace": state, "base_rev": rev, "save": save}
        )
        assert r.status_code == 200, r.text
        held = (await _read(client, changes))["workspace"] or {}
        r = await _save_changes(client, changes, rev, held, state, save=save)
        if held:
            assert (r.status_code, r.json()) == (200, {"workspace": None, "workspace_rev": rev + 1})
        else:  # an Einsatz nobody saved yet has no blob to change
            assert r.status_code == 422
            await _save(client, changes, rev, state)
        one, other = await _read(client, whole), await _read(client, changes)
        assert wc.text_of(one["workspace"]) == wc.text_of(other["workspace"])
    assert (await _record(db_session, whole))[1:] == (await _record(db_session, changes))[1:]


async def test_a_whole_number_stored_as_a_fraction_is_whole_again_after_either_save(client, editor):
    """A stamp some import stored as `4.0`: a browser reads and saves 4, in both forms."""
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"n": 1, "schemaVersion": 4.0})
    r = await _save_changes(client, inc, 1, {"n": 1, "schemaVersion": 4}, {"n": 2, "schemaVersion": 4})
    assert r.status_code == 200, r.text
    assert type((await _read(client, inc))["workspace"]["schemaVersion"]) is int


@pg_only
async def test_a_save_of_too_many_steps_is_refused_before_it_holds_the_row(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    rows = {"rows": [_row(f"o{i}", n=0) for i in range(wc.MAX_STEPS + 1)]}
    await _save(client, inc, 0, rows)
    changed = [_row(f"o{i}", n=1) for i in range(wc.MAX_STEPS + 1)]
    r = await _save_changes(client, inc, 1, rows, {"rows": changed})
    assert (r.status_code, (await _read(client, inc))["workspace_rev"]) == (422, 1)
    one_less = {"rows": [*changed[:-1], rows["rows"][-1]]}
    assert (await _save_changes(client, inc, 1, rows, one_less)).status_code == 200


def test_both_halves_allow_the_same_number_of_steps():
    assert SHARED["max_steps"] == wc.MAX_STEPS


@pytest.mark.parametrize("spoil", ["check", "steps", "path"])
async def test_changes_that_do_not_lead_to_the_devices_blob_store_nothing(client, editor, spoil):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    body = {"changes": [["=", ["a"], 2]], "check": wc.check_of('{"a":2}'), "base_rev": 1}
    if spoil == "check":
        body["check"] = wc.check_of('{"a":3}')
    elif spoil == "steps":
        body["changes"] = [["=", ["a"], 3]]
    else:
        body["changes"] = [["=", ["b", "c"], 2]]
    r = await client.put(f"/api/incidents/{inc}/workspace/changes", json=body)
    assert (r.status_code, r.json()["detail"]["code"]) == (422, "workspace_changes_mismatch")
    assert await _read(client, inc) == {"workspace": {"a": 1}, "workspace_rev": 1}


async def test_a_stale_save_as_changes_is_the_same_conflict(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    await _save(client, inc, 1, {"a": 2})
    r = await _save_changes(client, inc, 1, {"a": 1}, {"a": 3})
    full = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": {"a": 3}, "base_rev": 1})
    assert r.status_code == full.status_code == 409
    assert r.json() == full.json()
    assert (await _read(client, inc))["workspace"] == {"a": 2}


@pg_only
async def test_a_closed_einsatz_refuses_and_takes_the_same_as_from_a_full_save(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    first = {"objects": [_row("o1", x=1)], "reportMeta": {"note": "a"}}
    await _save(client, inc, 0, first)
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200

    moved = {**first, "objects": [_row("o1", x=2)]}
    r = await _save_changes(client, inc, 1, first, moved)
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "incident_closed")
    r = await _save_changes(client, inc, 1, first, {**first, "reportMeta": {"note": "b"}})
    assert r.status_code == 200  # the record stays open to a late correction
    before = {**first, "reportMeta": {"note": "b"}}
    r = await _save_changes(
        client, inc, 2, before, {**moved, "reportMeta": {"note": "b"}}, edited_at="2020-01-01T00:00:00Z"
    )
    assert r.status_code == 200  # made before the close, arrived after it
    assert (await _read(client, inc))["workspace"] == {**moved, "reportMeta": {"note": "b"}}


@pg_only
async def test_an_older_builds_save_as_changes_is_refused_like_its_full_save(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"schemaVersion": 99, "a": 1})
    r = await _save_changes(client, inc, 1, {"schemaVersion": 99, "a": 1}, {"schemaVersion": 3, "a": 1})
    assert (r.status_code, r.json()["detail"]["code"]) == (409, "workspace_older_build")


async def test_a_trupp_the_full_save_refuses_is_refused(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    trupp = {"id": "t1", "name": "Trupp 1", "status": "aktiv", "entryTime": "2026-09-25T12:00:00Z"}
    await _save(client, inc, 0, {"trupps": [trupp]})
    r = await _save_changes(client, inc, 1, {"trupps": [trupp]}, {"trupps": [{**trupp, "status": "erfunden"}]})
    assert r.status_code == 422
    assert (await _read(client, inc))["workspace"] == {"trupps": [trupp]}


async def test_the_route_is_the_editors(client, editor, viewer):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    await client.post("/api/auth/logout")
    await _login(client, viewer)
    assert (await _save_changes(client, inc, 1, {"a": 1}, {"a": 2})).status_code == 403


async def test_a_save_as_changes_is_followed_like_any_other(client, editor):
    """Its device is told «only your own saves», the others get the change, and a device whose
    answer was lost hears which save landed."""
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"a": 1})
    save = "sv1760800000000-1abc"
    assert (await _save_changes(client, inc, 1, {"a": 1}, {"a": 2}, save=save)).status_code == 200
    own = await client.get(f"/api/incidents/{inc}/workspace?since=1&writer=a&have=1")
    assert (own.status_code, own.headers["X-Workspace-Rev"]) == (304, "2")
    assert (await _read(client, inc, "?since=1&writer=b&have=1"))["changes"] == [[["=", ["a"], 2]]]
    assert (await _read(client, inc, "?after=1"))["next_save"] == save


async def test_the_stored_row_is_not_touched_by_a_refused_rebuild(client, editor, db_session):
    await _login(client, editor)
    inc = await _incident(client)
    await _save(client, inc, 0, {"rows": [_row("a", n=[1, 2])]})
    stored = (await db_session.get(Incident, uuid.UUID(inc))).map_workspace_json
    blob = wc.rebuild(stored, [["=", ["rows", "a", "x"], 1]], wc.check_of('{"rows":[{"n":[1,2],"x":1,"id":"a"}]}'))
    assert blob is not None and blob["rows"][0]["n"] is not stored["rows"][0]["n"]
    assert stored == {"rows": [_row("a", n=[1, 2])]}
