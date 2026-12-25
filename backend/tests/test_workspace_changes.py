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

from app import workspace_changes as wc

CASES = json.loads((Path(__file__).parent / "fixtures" / "workspace_changes.json").read_text(encoding="utf-8"))["cases"]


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
    assert wc.check_of(wc.text_of({"a": 7.0, "b": [1.0, 2.50]})) == wc.check_of('{"a":7,"b":[1,2.5]}')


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


@pytest.mark.skipif(
    not os.environ.get("KPF_TEST_BASE_DATABASE_URL"), reason="needs JSONB's key order: SQLite keeps the client's"
)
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
