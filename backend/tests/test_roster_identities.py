"""``roster.snapshotApply: "identities"``: a roster file attaches its ids to the people found here
and changes nothing else (app/roster_identities.py, app/roster_snapshot_sync.py · run_identities).

What it must never do is the point: beside another feed that owns the people, no name, rank or
active flag may move, nobody may be created, and an id once given stays with its person.
"""

from __future__ import annotations

import json
import logging
from typing import Any

import pytest
from sqlalchemy import select

from app import connector_state, personnel, roster_snapshot_sync
from app.models import ConnectorState, DeploymentConfig, Personnel, PersonnelExternalIdentity

PROVIDER = "musterdorf"


@pytest.fixture(autouse=True)
def _memo():
    connector_state.reset_memo()
    yield
    connector_state.reset_memo()


@pytest.fixture
def publish(tmp_path, monkeypatch):
    path = tmp_path / "roster.json"
    monkeypatch.setenv("ROSTER_SNAPSHOT_SOURCE", str(path))
    monkeypatch.delenv("STATION_INDEX_SOURCE", raising=False)

    def write(*people: dict[str, Any], day: int = 1) -> None:
        doc = {
            "schema": "roster-snapshot/1",
            "schema_version": 1,
            "generated_at": f"2026-10-{day:02d}T04:00:00+00:00",
            "provider": PROVIDER,
            "complete": True,
            "count": len(people),
            "people": people,
        }
        path.write_text(json.dumps(doc), encoding="utf-8")

    return write


def entry(key: str, name: str, *, divera: int | None = None, **more: Any) -> dict[str, Any]:
    ids = [{"provider": "divera", "external_id": str(divera)}] if divera else []
    return {"external_id": key, "display_name": name, "identities": ids, **more}


async def configure(db, **roster: Any) -> None:
    row = await db.get(DeploymentConfig, 1)
    if row is None:
        db.add(DeploymentConfig(id=1, config_json={"roster": roster}))
    else:
        row.config_json = {"roster": roster}
    await db.commit()


@pytest.fixture
async def identities_only(db_session):
    await configure(db_session, snapshotApply="identities")


async def add(db, name: str, *, active: bool = True, rank: str | None = None, **ids: str) -> Personnel:
    person = Personnel(display_name=name, is_active=active, rank=rank)
    db.add(person)
    await db.flush()
    for provider, external_id in ids.items():
        db.add(PersonnelExternalIdentity(personnel_id=person.id, provider=provider, external_id=external_id))
    await db.commit()
    return person


async def roster(db) -> dict[Any, tuple]:
    db.expire_all()
    rows = (await db.execute(select(Personnel))).scalars()
    return {p.id: (p.display_name, p.first_name, p.last_name, p.rank, p.is_active, p.updated_at) for p in rows}


async def links(db) -> dict[str, Any]:
    rows = (
        await db.execute(select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.provider == PROVIDER))
    ).scalars()
    return {r.external_id: r.personnel_id for r in rows}


async def run(db, **how: Any) -> dict[str, Any]:
    return await roster_snapshot_sync.run(db, trigger="scheduled", skip_unchanged=True, **how)


def reasons(status: dict[str, Any]) -> dict[str, str]:
    return {u["display_name"]: u["reason"] for u in status["outcome"]["unmatched"]}


async def test_beside_a_divera_sync_nothing_but_the_ids_changes(db_session, publish, identities_only, monkeypatch):
    """The file disagrees with Divera about everything it could write; Divera's roster stands."""
    hans = await add(db_session, "Muster Hans", rank="fwm", divera="11")
    left = await add(db_session, "Beispiel Anna", active=False, divera="12")
    hand = await add(db_session, "Dorfmatt Peter", rank="wm")

    async def members(_order=None):
        return [{"divera_id": 11, "name": "Muster Hans", "first_name": "Hans", "last_name": "Muster", "rank": "fwm"}]

    monkeypatch.setattr(personnel, "fetch_divera_members", members)
    await personnel.execute_sync(db_session, deactivate_stale=False)
    await db_session.commit()
    before = await roster(db_session)
    publish(
        entry("m1", "Hans Umbenannt", divera=11, rank="maj"),
        entry("m2", "Beispiel Anna", divera=12),
        entry("m3", "Dorfmatt Peter", rank="maj", first_name="Peter", last_name="Dorfmatt"),
        entry("m4", "Neu Nora"),
    )

    status = await run(db_session)

    assert await roster(db_session) == before
    assert await links(db_session) == {"m1": hans.id, "m2": left.id, "m3": hand.id}
    assert status["mode"] == "identities" and status["listed"] == 4
    assert status["nameOnly"] == ["Dorfmatt Peter"]
    assert status["inactiveHere"] == ["Beispiel Anna"]
    assert reasons(status) == {"Neu Nora": "no_identity_match"}

    result = await personnel.execute_sync(db_session, deactivate_stale=False)
    await db_session.commit()
    assert (result["created"], result["updated"], result["deactivated"]) == (0, 0, 0)
    assert {k: v[:5] for k, v in (await roster(db_session)).items()} == {k: v[:5] for k, v in before.items()}


async def test_an_unchanged_file_links_somebody_who_came_later(db_session, publish, identities_only):
    publish(entry("m1", "Muster Hans", divera=11), entry("m2", "Neu Nora", divera=12))
    await add(db_session, "Muster Hans", divera="11")
    assert reasons(await run(db_session)) == {"Neu Nora": "no_identity_match"}

    nora = await add(db_session, "Neu Nora", divera="12")
    status = await run(db_session)

    assert (await links(db_session))["m2"] == nora.id
    assert (status["outcome"]["matched"], status["outcome"]["updated"], reasons(status)) == (2, 1, {})
    assert status["nameOnly"] == []


async def test_a_name_counts_only_when_one_active_person_and_one_entry_have_it(db_session, publish, identities_only):
    await add(db_session, "Zweimal Toni")
    await add(db_session, "Toni Zweimal", **{PROVIDER: "m1"})  # linked already, still a namesake
    await add(db_session, "Einmal Rita")  # two entries of the file have this name
    await add(db_session, "Weg Willi", active=False)
    karl = await add(db_session, "Alt Karl")
    await add(db_session, "Alt Karl", active=False)  # a former namesake is no doubt
    publish(
        entry("m1", "Toni Zweimal"),
        entry("m2", "Zweimal Toni", first_name="Toni", last_name="Zweimal"),
        entry("m3", "Einmal Rita"),
        entry("m4", "Einmal Rita"),
        entry("m5", "Weg Willi"),
        entry("m6", "Alt Karl"),
    )

    status = await run(db_session)

    assert set(await links(db_session)) == {"m1", "m6"}
    assert (await links(db_session))["m6"] == karl.id
    assert reasons(status) == {
        "Zweimal Toni": "ambiguous_name",
        "Einmal Rita": "ambiguous_name",
        "Weg Willi": "no_identity_match",
    }


async def test_a_link_is_never_moved(db_session, publish, identities_only):
    hans = await add(db_session, "Muster Hans", divera="11", **{PROVIDER: "m1"})
    anna = await add(db_session, "Beispiel Anna", divera="12", **{PROVIDER: "m2"})
    peter = await add(db_session, "Dorfmatt Peter", **{PROVIDER: "m3"})
    before = await links(db_session)
    publish(
        entry("m1", "Muster Hans", divera=12),  # the id of one, the Divera id of the other
        entry("m9", "Beispiel Anna", divera=11),  # a new id for somebody who has one
        entry("m8", "Dorfmatt Peter"),  # the same, found by name
    )

    status = await run(db_session)

    assert await links(db_session) == before == {"m1": hans.id, "m2": anna.id, "m3": peter.id}
    assert [u["reason"] for u in status["outcome"]["unmatched"]] == ["conflicting_identity"] * 3 + [
        "absent_from_snapshot"
    ] * 2


async def test_two_entries_for_one_person_link_neither(db_session, publish, identities_only):
    await add(db_session, "Muster Hans", divera="11", alarmierung="7")
    publish(
        entry("m1", "Muster Hans", divera=11),
        {
            "external_id": "m2",
            "display_name": "Anders",
            "identities": [{"provider": "alarmierung", "external_id": "7"}],
        },
    )

    status = await run(db_session)

    assert await links(db_session) == {}
    assert set(reasons(status).values()) == {"conflicting_identity"}


async def test_who_leaves_the_file_keeps_the_link_and_stays_active(db_session, publish, identities_only):
    people = [await add(db_session, name) for name in ("Muster Hans", "Beispiel Anna", "Dorfmatt Peter")]
    publish(entry("m1", "Muster Hans"), entry("m2", "Beispiel Anna"), entry("m3", "Dorfmatt Peter"))
    await run(db_session)
    before = await roster(db_session)
    publish(entry("m1", "Muster Hans"), day=2)  # two of three gone: the full run would hold this

    status = await run(db_session)

    assert await roster(db_session) == before
    assert set((await links(db_session)).values()) == {p.id for p in people}
    assert status["held"] is False and status["outcome"]["refused"] is None
    assert set(reasons(status).values()) == {"absent_from_snapshot"}


async def test_a_link_by_name_is_named_until_an_id_confirms_it(db_session, publish, identities_only):
    hans = await add(db_session, "Muster Hans", divera="11")
    publish(entry("m1", "Muster Hans"))
    assert (await run(db_session))["nameOnly"] == ["Muster Hans"]
    assert (await run(db_session))["nameOnly"] == ["Muster Hans"]

    publish(entry("m1", "Muster Hans", divera=11), day=2)
    assert (await run(db_session))["nameOnly"] == []
    assert await links(db_session) == {"m1": hans.id}


async def test_an_older_or_broken_file_links_nobody(db_session, publish, identities_only):
    await add(db_session, "Muster Hans")
    publish(entry("m0", "Fremd Fritz"), day=2)
    await run(db_session)
    publish(entry("m1", "Muster Hans"), day=1)
    assert "older" in (await run(db_session))["outcome"]["refused"]
    publish(entry("m1", "Muster Hans", tauglichkeit="ja"), day=3)
    assert "medical" in (await run(db_session))["outcome"]["refused"]
    assert await links(db_session) == {}


async def test_the_switch_back_applies_the_same_file_in_full(db_session, publish, identities_only):
    """Also held: a run waiting for its release must not read as «unchanged» at the next poll."""
    people = [await add(db_session, n) for n in ("Muster Hans", "Beispiel Anna", "Dorfmatt Peter")]
    publish(*(entry(f"m{i}", p.display_name) for i, p in enumerate(people)))
    await run(db_session)
    publish(entry("m0", "Muster Hans", rank="maj"), entry("m7", "Neu Nora"), day=2)
    await run(db_session)

    ranks = [{"key": "maj", "label": "Major", "abbr": "Maj", "tier": "officer"}]
    await configure(db_session, snapshotApply="full", ranks=ranks)
    for _ in range(2):
        status = await run(db_session)
        assert status["held"] and "mode" not in status
    status = await run(db_session, force=True)

    assert {v[0]: (v[3], v[4]) for v in (await roster(db_session)).values()} == {
        "Muster Hans": ("maj", True),
        "Beispiel Anna": (None, False),
        "Dorfmatt Peter": (None, False),
        "Neu Nora": (None, True),
    }
    assert (await run(db_session))["unchanged"]


async def test_a_setting_it_cannot_read_writes_nothing(db_session, publish):
    await configure(db_session, snapshotApply="ids")
    await add(db_session, "Muster Hans")
    publish(entry("m1", "Muster Hans"), entry("m2", "Neu Nora"))

    await run(db_session)

    state = (await db_session.execute(select(ConnectorState))).scalar_one()
    assert "(roster.snapshotApply)" in state.last_error
    assert await links(db_session) == {} and len(await roster(db_session)) == 1


async def test_the_log_carries_no_name(db_session, publish, identities_only, caplog):
    await add(db_session, "Muster Hans")
    publish(entry("m1", "Muster Hans"), entry("m2", "Neu Nora"))
    with caplog.at_level(logging.DEBUG, logger="app"):
        await run(db_session)
    assert "1 updated" in caplog.text
    assert "Muster" not in caplog.text and "Nora" not in caplog.text
