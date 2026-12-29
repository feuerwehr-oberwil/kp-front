"""Groups, contacts, phones and the sender's directory (docs/crew.md)."""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import connector_state, credentials, scheduler
from app.config import settings
from app.crew import auth, devices, mail, people, snapshots
from app.crew.auth import hash_secret, mint_invite
from app.crew.models import CrewDevice, CrewInvite, CrewSession, CrewSnapshot
from app.models import PersonnelExternalIdentity
from tests.crew_support import (
    FIXTURES,
    GOOD_CHECKS,
    PAYLOAD_KEY,
    PROVIDER,
    bearer,
    device,
    group,
    invitation,
    person,
    phone,
    publish,
    read_released,
    set_key,
    sign_in,
    statements,
    switch_on,
)
from tests.ov_support import login

MAIL_KEY = "mail-key-0123456789-abcdefghijk"  # gitleaks:allow


@pytest.fixture
async def station(client, db_session, tmp_path):
    """Three people, two alarm groups, the officers – published and read."""
    await switch_on(db_session)
    crew = {
        "anna": await person(db_session, "Muster Anna", "1", divera="4711"),
        "beat": await person(db_session, "Muster Beat", "2"),
        "cleo": await person(db_session, "Muster Cleo", "3"),
    }
    source = publish(
        tmp_path,
        groups=[
            group("ag1", "1", "2", codes=["RIC-A"]),
            group("ag2", "2", "3", "99"),
            group("officers", "3", kind="function"),
        ],
        contacts=[{"external_id": e, "email": f"p{e}@example.org"} for e in ("1", "2", "3")],
    )
    await set_key(db_session, "station_index_source", source)
    assert {k: v["state"] for k, v in (await snapshots.run(db_session)).items()} == {
        "groups": "applied",
        "contacts": "applied",
        "agenda": "not_listed",
    }
    return crew


async def _groups(db) -> dict[str, set]:
    for row in (await db.execute(select(CrewSnapshot))).scalars():
        await db.refresh(row)
    return {g.key: set(g.members) for g in await people.groups(db)}


async def test_me_shows_the_own_groups(station, db_session):
    cleo = await sign_in(db_session, station["cleo"])
    me = (await cleo.get("/api/crew/me")).json()
    assert [g["key"] for g in me["groups"]] == ["ag2", "officers"] and me["officer"] is True
    beat = (await (await sign_in(db_session, station["beat"])).get("/api/crew/me")).json()
    assert [g["key"] for g in beat["groups"]] == ["ag1", "ag2"] and beat["officer"] is False
    assert "example.org" not in json.dumps(me) + json.dumps(beat)


async def test_a_person_joins_the_groups_with_the_roster(station, db_session):
    assert await _groups(db_session) == {
        "ag1": {station["anna"].id, station["beat"].id},
        "ag2": {station["beat"].id, station["cleo"].id},
        "officers": {station["cleo"].id},
    }
    late = await person(db_session, "Muster Dora", "99")
    assert (await snapshots.compare_with_roster(db_session))["groups"].unknown == 1
    await snapshots.complete(db_session)
    assert late.id in (await _groups(db_session))["ag2"]
    assert (await snapshots.compare_with_roster(db_session))["groups"].unknown == 0


@pytest.mark.parametrize(
    ("files", "why"),
    [
        ({"groups": b"{"}, "not valid"),
        ({"groups": []}, "held"),
        ({"groups": [group("ag1", "1", "2"), group("ag2"), group("officers", "3", kind="function")]}, "held"),
        # 1 of 6 memberships is below the limit, but the group is gone
        ({"groups": [group("ag1", "1", "2"), group("ag2", "2", "3", "99")]}, "held"),
        # a group of people nobody on the roster is
        (
            {
                "groups": [
                    group("ag1", "1", "2"),
                    group("ag2", "2", "3", "99"),
                    group("officers", "77", kind="function"),
                ]
            },
            "held",
        ),
        ({"groups": [group("ag1", "1"), group("ag2", "2", "3", "99"), group("officers")]}, "held"),
        ({"at": datetime(2020, 1, 1, tzinfo=UTC), "groups": [group("ag1", "1", "2")]}, "older"),
        ({"at": datetime.now(UTC) + timedelta(days=2), "groups": [group("ag1", "1", "2")]}, "future"),
        ({"groups": [group("ag1", "1")], "schemas": {"groups": "groups-snapshot/2"}}, "this version reads"),
        ({"contacts": [{"external_id": "1", "email": "not-an-address"}]}, "not valid"),
        ({"contacts": [{"external_id": "1", "email": "p1@example.org"}]}, "held"),
    ],
)
async def test_a_broken_or_short_file_changes_nothing(station, db_session, tmp_path, files, why):
    groups, mails = await _groups(db_session), await people.emails(db_session)
    publish(tmp_path, **files)
    detail = await snapshots.run(db_session)
    assert why in json.dumps(detail)
    assert "not-an-address" not in json.dumps(detail)
    assert await _groups(db_session) == groups and await people.emails(db_session) == mails
    state = (await connector_state.states(db_session, (snapshots.CONNECTOR,)))[snapshots.CONNECTOR]
    assert why in state["lastError"] and state["lastSuccess"]


async def test_a_group_without_members_waits_for_an_admin_and_is_named(station, db_session, tmp_path):
    before = await _groups(db_session)
    officers = {**group("officers", kind="function"), "name": "Offiziere"}
    publish(tmp_path, groups=[{**group("ag1"), "name": "Gruppe 1"}, group("ag2", "2", "3", "99"), officers])
    detail = (await snapshots.run(db_session))["groups"]
    assert detail["state"] == "held" and "«Gruppe ag1» (ag1)" in detail["reason"]
    assert await _groups(db_session) == before
    detail = await read_released(db_session)
    assert detail["groups"]["state"] == "applied" and "(ag1)" in detail["groups"]["released"]
    assert (await _groups(db_session))["ag1"] == set()


async def test_a_file_of_another_publisher_does_not_empty_the_groups(station, db_session, tmp_path):
    before = await _groups(db_session)
    publish(
        tmp_path, groups=[group("ag1", "1", "2"), group("ag2", "2", "3", "99"), group("officers", "3", kind="function")]
    )
    doc = json.loads((tmp_path / "groups.json").read_text())
    publish(tmp_path, groups=json.dumps({**doc, "provider": "anderswo"}).encode())
    assert (await snapshots.run(db_session))["groups"]["state"] == "held"
    assert await _groups(db_session) == before


@pytest.mark.parametrize(
    ("target", "taken"),
    [
        ("https://data.example.org/station/v2/groups.json", True),
        ("https://evil.example.org/station/groups.json", False),
        ("http://data.example.org/station/groups.json", False),
        ("https://data.example.org/other/groups.json", False),
        ("https://data.example.org/station/%2e%2e/other/groups.json", False),
        ("https://data.example.org/station-old/groups.json", False),
    ],
)
async def test_a_station_file_never_redirects_out_of_its_folder(
    client, db_session, tmp_path, monkeypatch, target, taken
):
    await switch_on(db_session)
    await person(db_session, "Muster Anna", "1")
    publish(tmp_path, groups=[group("ag1", "1")])
    got: list[str] = []

    async def _handle(self, request: httpx.Request) -> httpx.Response:
        got.append(str(request.url))
        if request.url.path == "/station/groups.json" and len(got) == 2:
            return httpx.Response(302, headers={"location": target}, request=request)
        name = request.url.path.rsplit("/", 1)[1]
        return httpx.Response(200, content=(tmp_path / name).read_bytes(), request=request)

    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", _handle)
    await set_key(db_session, "station_index_source", "https://data.example.org/station/index.json")
    state = (await snapshots.run(db_session))["groups"]["state"]
    assert (state == "applied", len(got)) == ((True, 3) if taken else (False, 2))


async def test_the_reader_takes_an_exporters_files_as_they_are(client, db_session, tmp_path):
    """The fixtures have an old ``generated_at``, groups without codes or a short name, and a member
    without an address."""
    await switch_on(db_session)
    crew = {str(n): await person(db_session, f"Muster {n}", str(n)) for n in range(1, 10)}
    files = {k: (FIXTURES / f"{k}.json").read_bytes() for k in ("groups", "contacts")}
    await set_key(db_session, "station_index_source", publish(tmp_path, **files))
    states = await snapshots.run(db_session)
    assert [states[k]["state"] for k in files] == ["applied", "applied"]
    groups = {g.key: g for g in await people.groups(db_session)}
    assert groups["group-1"].codes == ["code-1"] and groups["group-3"].codes == []
    assert groups["group-1"].short == "Gr. 1" and groups["drivers"].short is None
    assert groups["officers"].officers and groups["officers"].members == {crew["1"].id}
    mails = await people.emails(db_session)
    assert mails[crew["1"].id] == "Person1@example.org" and crew["8"].id not in mails


async def test_a_partial_or_miscounted_file_is_refused(station, db_session, tmp_path):
    before = await _groups(db_session)
    for change in ({"complete": False}, {"count": 7}):
        publish(tmp_path, groups=[group("ag1", "1", "2")])
        doc = json.loads((tmp_path / "groups.json").read_text())
        publish(tmp_path, groups=json.dumps({**doc, **change}).encode())
        assert (await snapshots.run(db_session))["groups"]["state"] == "refused"
    assert await _groups(db_session) == before


async def test_one_bad_file_does_not_stop_the_other_and_a_person_releases_a_held_one(
    station, client, db_session, tmp_path, admin_login
):
    await admin_login(client)
    publish(
        tmp_path,
        groups=[group("ag1", "1")],
        contacts=[{"external_id": e, "email": f"new{e}@example.org"} for e in ("1", "2", "3")],
    )
    files = (await client.post("/api/crew/sync", json={})).json()["files"]
    assert (files["groups"]["state"], files["contacts"]["state"]) == ("held", "applied")
    held = files["groups"]["sha256"]
    # an admin releases the file they looked at, not a newer one and not another kind
    for release in ({"kind": "contacts", "sha256": held}, {"kind": "groups", "sha256": "0" * 64}):
        r = (await client.post("/api/crew/sync", json={"release": release})).json()
        assert r["files"]["groups"]["state"] == "held"
    publish(tmp_path, groups=[group("ag1", "1")], contacts=[{"external_id": "1", "email": "p1@example.org"}])
    held = (await client.post("/api/crew/sync", json={})).json()["files"]["groups"]["sha256"]
    r = (await client.post("/api/crew/sync", json={"release": {"kind": "groups", "sha256": held}})).json()
    assert r["files"]["groups"]["state"] == "applied" and r["files"]["groups"]["released"].startswith("held: ")
    assert r["files"]["contacts"]["state"] == "held"
    assert await _groups(db_session) == {"ag1": {station["anna"].id}}
    assert len(await people.emails(db_session)) == 3


async def _new_ids(db, crew, **ids: str) -> None:
    for name, external_id in ids.items():
        row = (
            await db.execute(
                select(PersonnelExternalIdentity).where(
                    PersonnelExternalIdentity.personnel_id == crew[name].id,
                    PersonnelExternalIdentity.provider == PROVIDER,
                )
            )
        ).scalar_one()
        row.external_id = external_id
    await db.commit()


async def test_other_ids_on_the_roster_take_nobody_out_of_a_group(station, client, db_session, admin_login):
    """Also not when the person's old id is somebody else's by then."""
    await admin_login(client)
    before = await _groups(db_session)
    await _new_ids(db_session, station, beat="502")
    await _new_ids(db_session, station, cleo="2")
    await snapshots.complete(db_session)
    await db_session.commit()
    assert await _groups(db_session) == before
    assert (await people.emails(db_session))[station["beat"].id] == "p2@example.org"
    state = (await client.get("/api/crew/sync")).json()
    assert state["roster"]["groups"] == {"changed": 2, "unknown": 1}
    r = (await client.post("/api/crew/sync", json={})).json()
    assert r["files"]["groups"]["state"] == "unchanged" and "other ids" in r["last_error"]
    # only who left the roster falls out
    station["beat"].is_active = False
    await db_session.commit()
    assert await _groups(db_session) == {k: v - {station["beat"].id} for k, v in before.items()}


async def test_a_new_file_during_a_half_import_keeps_everybody(station, db_session, tmp_path):
    before = await _groups(db_session)
    await _new_ids(db_session, station, beat="502")
    files = [group("ag1", "1", "2"), group("ag2", "2", "3"), group("officers", "3", kind="function")]
    publish(tmp_path, groups=files)
    assert (await snapshots.run(db_session))["groups"]["state"] == "applied"
    assert await _groups(db_session) == before
    # and the file with the new ids is the same people
    files = [group("ag1", "1", "502"), group("ag2", "502", "3"), group("officers", "3", kind="function")]
    publish(tmp_path, groups=files)
    assert (await snapshots.run(db_session))["groups"]["state"] == "applied"
    assert await _groups(db_session) == before
    assert (await snapshots.compare_with_roster(db_session))["groups"].changed == 0


async def test_the_tick_does_nothing_while_the_module_is_off(
    client, db_session, session_factory, engine, tmp_path, monkeypatch
):
    monkeypatch.setattr(scheduler, "async_session_maker", session_factory)
    monkeypatch.setattr(auth, "maybe_on", True)
    await set_key(db_session, "station_index_source", publish(tmp_path, groups=[group("ag1", "1")]))
    await scheduler._crew_tick()
    assert (await db_session.execute(select(CrewSnapshot))).first() is None
    # it looked once after the start; from then on not even that
    with statements(engine) as seen:
        await scheduler._crew_tick()
    assert seen == []
    await switch_on(db_session)
    await client.get("/api/crew/me")  # any request of the module wakes it
    await scheduler._crew_tick()
    assert (await db_session.execute(select(CrewSnapshot.kind))).scalars().all() == ["groups"]


# --- phones -----------------------------------------------------------------------------------


async def test_a_phone_says_whether_it_rings_and_hides_its_secrets(station, db_session):
    member = await sign_in(db_session, station["anna"])
    r = await member.put("/api/crew/devices/phone-0001", json=device())
    assert r.status_code == 200 and r.json()["rings"] is True
    mute = {**GOOD_CHECKS, "loud": False}
    assert (await member.put("/api/crew/devices/phone-0001", json=device(checks=mute))).json()["rings"] is False
    assert (await member.put("/api/crew/devices/phone-0002", json=device(push_token=None))).json()["rings"] is False
    assert (await member.put("/api/crew/devices/phone-0001", json=device(push_token="secret-token"))).status_code == 200
    me = await member.get("/api/crew/me")
    assert len(me.json()["devices"]) == 2
    assert "secret-token" not in me.text and PAYLOAD_KEY not in me.text


@pytest.mark.parametrize("key", ["", "AAAA", "not base64!", PAYLOAD_KEY + "AAAA"])
async def test_a_payload_key_is_32_bytes(station, db_session, key):
    member = await sign_in(db_session, station["anna"])
    r = await member.put("/api/crew/devices/phone-0001", json=device(payload_key=key))
    assert r.status_code == 422


async def test_another_member_cannot_take_a_phone_by_its_id(station, db_session):
    anna = await sign_in(db_session, station["anna"])
    beat = await sign_in(db_session, station["beat"])
    mine = device()
    await anna.put("/api/crew/devices/phone-0001", json=mine)
    assert (await beat.put("/api/crew/devices/phone-0001", json=device())).status_code == 409
    assert (await beat.put("/api/crew/devices/phone-0001", json=device(push_token=None))).status_code == 409
    # the phone itself, handed on: it holds the token
    assert (await beat.put("/api/crew/devices/phone-0001", json=mine)).status_code == 200
    assert (await anna.get("/api/crew/me")).json()["devices"] == []


async def test_a_call_without_a_token_keeps_the_one_that_works(station, client, db_session):
    await set_key(db_session)

    async def _tokens() -> list[str]:
        doc = (await client.get("/api/crew/sender/directory", headers=bearer())).json()
        return [d["push_token"] for d in doc["devices"]]

    member = await sign_in(db_session, station["anna"])
    mine = device()
    await member.put("/api/crew/devices/phone-0001", json=mine)
    without = {k: v for k, v in mine.items() if k != "push_token"}
    for body in ({**mine, "push_token": None}, without):
        assert (await member.put("/api/crew/devices/phone-0001", json=body)).json()["rings"] is True
        assert await _tokens() == [mine["push_token"]]
    # a refused one does not come back
    dead = {"devices": [{"device_id": "phone-0001", "push_token": mine["push_token"]}]}
    await client.post("/api/crew/sender/dead-tokens", json=dead, headers=bearer())
    assert (await member.put("/api/crew/devices/phone-0001", json=without)).json()["rings"] is False
    await member.put("/api/crew/devices/phone-0001", json=mine)
    await member.delete("/api/crew/session")
    assert await _tokens() == []


async def test_a_phone_without_a_token_cannot_be_taken_either(station, db_session):
    anna, beat = await sign_in(db_session, station["anna"]), await sign_in(db_session, station["beat"])
    mute = device(push_token=None)
    assert (await anna.put("/api/crew/devices/phone-0001", json=mute)).status_code == 200
    assert (await beat.put("/api/crew/devices/phone-0001", json=mute)).status_code == 409
    assert (await anna.put("/api/crew/devices/phone-0001", json=device())).status_code == 200


async def test_the_tenth_phone_can_still_be_installed_again(station, db_session):
    member = await sign_in(db_session, station["anna"])
    phones = [device() for _ in range(10)]
    for n, body in enumerate(phones):
        assert (await member.put(f"/api/crew/devices/phone-000{n}", json=body)).status_code == 200
    assert (await member.put("/api/crew/devices/phone-new1", json=device())).status_code == 409
    assert (await member.put("/api/crew/devices/phone-new1", json=phones[0])).status_code == 200


async def test_a_new_install_replaces_the_old_entry_of_the_same_token(station, db_session):
    member = await sign_in(db_session, station["anna"])
    mine = device()
    await member.put("/api/crew/devices/phone-0001", json=mine)
    await member.put("/api/crew/devices/phone-0002", json=mine)
    assert [d["id"] for d in (await member.get("/api/crew/me")).json()["devices"]] == ["phone-0002"]


# --- the sender's directory -------------------------------------------------------------------


async def test_the_directory_names_nobody(station, client, db_session, editor):
    await set_key(db_session)
    await login(client, editor)
    member = await sign_in(db_session, station["anna"])
    mine = device()
    await member.put("/api/crew/devices/phone-0001", json=mine)
    r = await client.put(f"/api/crew/members/{station['anna'].id}", json={"rings": True})
    assert r.status_code == 204

    r = await client.get("/api/crew/sender/directory", headers=bearer())
    doc = r.json()
    assert "Muster" not in r.text and "@" not in r.text
    assert [g["codes"] for g in doc["groups"]] == [["RIC-A"], [], []]
    people_by_id = {p["id"]: p for p in doc["people"]}
    assert people_by_id[str(station["anna"].id)] == {
        "id": str(station["anna"].id),
        "rings": True,
        "identities": {"musterdorf": "1", "divera": "4711"},
    }
    assert people_by_id[str(station["beat"].id)]["rings"] is False
    assert doc["devices"] == [
        {
            "device_id": "phone-0001",
            "person_id": str(station["anna"].id),
            "platform": "android",
            "push_token": mine["push_token"],
            "payload_key": PAYLOAD_KEY,
        }
    ]


async def test_a_muted_phone_is_not_in_the_directory(station, client, db_session, editor):
    await set_key(db_session)
    await login(client, editor)
    anna = station["anna"]
    assert (await client.put(f"/api/crew/members/{anna.id}", json={"rings": True})).status_code == 204
    member = await sign_in(db_session, anna)
    first, second, tokenless = device(), device(), device(push_token=None)

    async def _put(name: str, body: dict, **over) -> dict:
        r = await member.put(f"/api/crew/devices/{name}", json={**body, **over})
        assert r.status_code == 200, r.text
        return r.json()

    async def _seen() -> tuple:
        """The directory's phones and switch; the operator's switch, ready and muted."""
        doc = (await client.get("/api/crew/sender/directory", headers=bearer())).json()
        row = next(m for m in (await client.get("/api/crew/members")).json() if m["person_id"] == str(anna.id))
        rings = next(p["rings"] for p in doc["people"] if p["id"] == str(anna.id))
        return [d["device_id"] for d in doc["devices"]], rings, row["rings"], row["phone_ready"], row["muted"]

    await _put("phone-0001", first)
    await _put("phone-0002", second)
    await _put("phone-0003", tokenless)
    off = await _put("phone-0001", first, muted=True)
    assert (off["muted"], off["rings"]) == (True, False)
    assert await _seen() == (["phone-0002"], True, True, True, False)
    # the phone without a token could not ring anyway
    await _put("phone-0002", second, muted=True)
    assert await _seen() == ([], False, True, False, True)
    # an app that says nothing about it changes nothing
    assert (await _put("phone-0001", first))["muted"] is True
    assert await _seen() == ([], False, True, False, True)
    assert (await _put("phone-0001", first, muted=False))["muted"] is False
    assert await _seen() == (["phone-0001"], True, True, True, False)


async def test_the_directory_looks_at_the_phones_once(station, db_session, engine):
    """Two looks could show a phone beside ``rings: false`` when its member switches it on in between."""
    with statements(engine) as seen:
        await devices.directory(db_session)
    assert len([s for s in seen if "FROM crew_devices" in s]) == 1


async def test_a_phone_handed_on_does_not_stay_muted(station, db_session):
    anna, beat = await sign_in(db_session, station["anna"]), await sign_in(db_session, station["beat"])
    mine = device()
    assert (await anna.put("/api/crew/devices/phone-0001", json={**mine, "muted": True})).json()["muted"] is True
    assert (await beat.put("/api/crew/devices/phone-0001", json=mine)).json()["muted"] is False


async def test_a_phone_says_whether_it_is_registered(station, client, db_session, editor):
    """An iPhone that is not loud is registered and does not «ring»."""
    await login(client, editor)
    member = await sign_in(db_session, station["anna"])
    quiet = device(platform="ios", checks={**GOOD_CHECKS, "loud": False})
    await member.put("/api/crew/devices/phone-0001", json=quiet)
    await member.put("/api/crew/devices/phone-0002", json=device(push_token=None))
    want = {"phone-0001": (True, False), "phone-0002": (False, False)}
    row = next(m for m in (await client.get("/api/crew/members")).json() if m["name"] == "Muster Anna")
    for phones in (row["devices"], (await member.get("/api/crew/me")).json()["devices"]):
        assert {d["id"]: (d["registered"], d["rings"]) for d in phones} == want


async def test_the_directory_answers_304_until_something_changes(station, client, db_session):
    await set_key(db_session)
    etag = (await client.get("/api/crew/sender/directory", headers=bearer())).headers["etag"]
    same = await client.get("/api/crew/sender/directory", headers={**bearer(), "If-None-Match": f"W/{etag}"})
    assert same.status_code == 304 and same.content == b""
    station["anna"].is_active = False
    await db_session.commit()
    r = await client.get("/api/crew/sender/directory", headers={**bearer(), "If-None-Match": etag})
    assert r.status_code == 200 and str(station["anna"].id) not in r.text


async def test_the_directory_needs_its_key(station, client, db_session):
    assert (await client.get("/api/crew/sender/directory", headers=bearer())).status_code == 403
    await set_key(db_session)
    assert (await client.get("/api/crew/sender/directory")).status_code == 401
    assert (await client.get("/api/crew/sender/directory", headers=bearer("x" * 30))).status_code == 401


async def test_a_dead_token_goes_and_a_newer_one_stays(station, client, db_session):
    await set_key(db_session)
    member = await sign_in(db_session, station["anna"])
    old, new = device(), device()
    await member.put("/api/crew/devices/phone-0001", json=new)
    for token, left in ((old["push_token"], new["push_token"]), (new["push_token"], None)):
        r = await client.post(
            "/api/crew/sender/dead-tokens",
            json={"devices": [{"device_id": "phone-0001", "push_token": token}]},
            headers=bearer(),
        )
        assert r.status_code == 204
        assert (await db_session.execute(select(CrewDevice.push_token))).scalar_one() == left
    assert (await client.get("/api/crew/sender/directory", headers=bearer())).json()["devices"] == []


async def test_the_directory_leaves_out_a_phone_whose_session_is_over(station, client, db_session, editor):
    await set_key(db_session)
    member = await sign_in(db_session, station["anna"])
    await member.put("/api/crew/devices/phone-0001", json=device())
    session = (await db_session.execute(select(CrewSession))).scalar_one()
    session.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()
    assert (await client.get("/api/crew/sender/directory", headers=bearer())).json()["devices"] == []
    await login(client, editor)
    anna = next(m for m in (await client.get("/api/crew/members")).json() if m["name"] == "Muster Anna")
    assert anna["devices"] == [] and anna["phone_ready"] is False
    # and they are invited with everybody who has no phone
    made = (await client.post("/api/crew/invites", json=invitation())).json()
    assert "Muster Anna" in [m["name"] for m in made]


# --- the operator -----------------------------------------------------------------------------


async def test_the_list_says_who_has_a_phone_that_rings(station, client, db_session, editor):
    await login(client, editor)
    member = await sign_in(db_session, station["anna"])
    await member.put("/api/crew/devices/phone-0001", json=device())
    rows = {r["name"]: r for r in (await client.get("/api/crew/members")).json()}
    anna, beat = rows["Muster Anna"], rows["Muster Beat"]
    assert anna["phone_ready"] and anna["last_contact_at"] and anna["groups"] == ["ag1"]
    assert anna["rings"] is False  # nobody is on the pilot list until a person puts them there
    assert not beat["phone_ready"] and beat["last_contact_at"] is None and beat["has_email"]


async def test_inviting_everybody_skips_who_has_a_phone(station, client, db_session, editor):
    await login(client, editor)
    member = await sign_in(db_session, station["anna"])
    await member.put("/api/crew/devices/phone-0001", json=device())
    made = (await client.post("/api/crew/invites", json=invitation())).json()
    assert [(m["name"], m["mail"]) for m in made] == [("Muster Beat", "off"), ("Muster Cleo", "off")]
    assert all(m["url"] for m in made)
    beat, op = str(station["beat"].id), str(uuid.uuid4())
    for body in (
        {"operation_id": op},
        {"operation_id": op, "person_id": beat, "all_without_phone": True},
        {"person_id": beat},
        {"operation_id": op, "all_without_phone": True, "replaces": op},
    ):
        assert (await client.post("/api/crew/invites", json=body)).status_code == 422
    assert len((await db_session.execute(select(CrewSession.id))).all()) == 1


async def test_the_operator_ends_a_lost_phone_or_all_of_them(station, client, db_session, editor):
    await set_key(db_session)
    lost, kept = await sign_in(db_session, station["anna"]), await sign_in(db_session, station["anna"])
    beat = await sign_in(db_session, station["beat"])
    for n, who in enumerate((lost, kept, beat)):
        assert (await who.put(f"/api/crew/devices/phone-000{n}", json=device())).status_code == 200
    unused = (await mint_invite(db_session, station["anna"].id)).secret
    await db_session.commit()
    path = f"/api/crew/members/{station['anna'].id}/phones"

    async def _phones() -> list[str]:
        return [
            d["device_id"] for d in (await client.get("/api/crew/sender/directory", headers=bearer())).json()["devices"]
        ]

    assert (await kept.delete(f"{path}/phone-0000")).status_code == 401  # a member is no operator
    await login(client, editor)
    assert (await client.delete(f"{path}/phone-0002")).status_code == 404  # somebody else's
    assert (await client.delete(f"{path}/phone-0000")).status_code == 204
    assert (await lost.get("/api/crew/me")).status_code == 401
    assert (await lost.put("/api/crew/devices/phone-0000", json=device())).status_code == 401
    assert (await kept.get("/api/crew/me")).status_code == 200
    assert await _phones() == ["phone-0001", "phone-0002"]
    assert (await lost.post("/api/crew/session", json={"invite": unused})).status_code == 401

    # a browser that is signed in without a phone goes too
    page = await sign_in(db_session, station["anna"])
    assert (await client.delete(path)).status_code == 204
    assert [(await who.get("/api/crew/me")).status_code for who in (kept, page, beat)] == [401, 401, 200]
    assert await _phones() == ["phone-0002"]


async def _click(client, body: dict) -> dict:
    r = await client.post("/api/crew/invites", json=body)
    assert r.status_code == 200, r.text
    (made,) = r.json()
    return made


def _target(who) -> dict:
    return {"person_id": str(who.id)}


async def _opens(who, made: dict) -> int:
    return (await who.post("/api/crew/session", json={"invite": made["url"].partition("#")[2]})).status_code


async def test_the_same_click_again_gives_the_same_link(station, client, editor):
    await login(client, editor)
    click = invitation(station["anna"])
    first, again = await _click(client, click), await _click(client, click)
    assert first == again and first["state"] == "new"
    assert await _opens(phone(), first) == 204
    # the answer was lost and the member was quicker: no second link
    late = await _click(client, click)
    assert (late["invite_id"], late["state"], late["url"]) == (first["invite_id"], "used", None)
    # and the operator ended the phone: still no new link
    assert (await client.delete(f"/api/crew/members/{station['anna'].id}/phones")).status_code == 204
    gone = await _click(client, click)
    assert (gone["invite_id"], gone["state"], gone["url"], gone["mail"]) == (first["invite_id"], "ended", None, None)
    assert (await client.post("/api/crew/invites", json={**click, **_target(station["beat"])})).status_code == 409
    # a later click is for another phone
    assert (await _click(client, invitation(station["anna"])))["invite_id"] != first["invite_id"]


async def test_a_second_operator_gets_the_open_link(station, client, db_session, editor):
    if db_session.get_bind().dialect.name != "postgresql":
        pytest.skip("requires PostgreSQL row locks and independent transactions")
    await login(client, editor)
    first, second = await asyncio.gather(*(_click(client, invitation(station["anna"])) for _ in range(2)))
    assert first["url"] == second["url"] and {first["state"], second["state"]} == {"new", "open"}
    assert await _opens(phone(), first) == 204


async def test_a_new_link_is_asked_for_by_name(station, client, editor):
    await login(client, editor)
    old_click = invitation(station["anna"])
    first = await _click(client, old_click)
    click = invitation(station["anna"], replaces=first["invite_id"])
    new = await _click(client, click)
    assert new["state"] == "new" and new["url"] != first["url"]
    assert await _click(client, click) == new
    # the other operator asked at the same moment: the first one's new link stays
    other = await _click(client, invitation(station["anna"], replaces=first["invite_id"]))
    assert (other["url"], other["state"]) == (new["url"], "open")
    assert await _opens(phone(), first) == 401
    # a late repeat of the click whose link was replaced does not hand out the new one
    late = await _click(client, old_click)
    assert (late["invite_id"], late["state"], late["url"]) == (first["invite_id"], "ended", None)
    assert await _opens(phone(), new) == 204


async def test_a_click_for_everybody_stays_with_the_same_people(station, client, db_session, editor):
    await login(client, editor)
    everybody = invitation()
    first = (await client.post("/api/crew/invites", json=everybody)).json()
    assert len(first) == 3
    await person(db_session, "Muster Dora", "4")
    beat = next(m for m in first if m["name"] == "Muster Beat")
    assert await _opens(phone(), beat) == 204
    again = (await client.post("/api/crew/invites", json=everybody)).json()
    assert [(m["name"], m["state"]) for m in again] == [
        ("Muster Anna", "new"),
        ("Muster Beat", "used"),
        ("Muster Cleo", "new"),
    ]
    assert [m["url"] for m in again if m["url"]] == [m["url"] for m in first if m is not beat]


async def test_a_link_from_before_a_new_server_key_is_replaced(station, client, db_session, editor):
    """The server can no longer show it."""
    await login(client, editor)
    first = await _click(client, invitation(station["anna"]))
    row = (await db_session.execute(select(CrewInvite))).scalar_one()
    row.token_hash = hash_secret("made under another key")
    await db_session.commit()
    again = await _click(client, invitation(station["anna"]))
    assert again["invite_id"] != first["invite_id"] and await _opens(phone(), again) == 204


# --- the station's mail service ---------------------------------------------------------------


@pytest.fixture
async def mail_service(station, db_session, monkeypatch):
    """The station's mail service, as answers from memory: ``answers[address]``, otherwise 202."""

    class Service:
        answers: dict[str, list[httpx.Response | Exception]]
        got: list[httpx.Request]

    Service.answers, Service.got = {}, []

    async def _handle(request: httpx.Request) -> httpx.Response:
        Service.got.append(request)
        body = json.loads(request.content)
        # The link is stored before the mail goes out: a quick tap must find it.
        async with async_sessionmaker(db_session.bind)() as other:
            secret = body["link"].partition("#")[2]
            assert await other.scalar(select(CrewInvite.id).where(CrewInvite.token_hash == hash_secret(secret)))
        answer = (Service.answers.get(body["to"]) or [httpx.Response(202)]).pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    real = httpx.AsyncClient
    monkeypatch.setattr(mail.httpx, "AsyncClient", lambda **kw: real(**kw, transport=httpx.MockTransport(_handle)))
    monkeypatch.setattr(settings, "public_url", "https://front.example.org/")
    await set_key(db_session, "crew_mail_url", "https://mail.example.org/invitation")
    await set_key(db_session, "crew_mail_key", MAIL_KEY)
    return Service


async def test_each_invitation_goes_to_the_mail_service(station, client, db_session, editor, mail_service):
    await person(db_session, "Muster Dora", "4")  # no address
    await login(client, editor)
    mail_service.answers = {
        "p2@example.org": [httpx.ReadTimeout("slow"), httpx.Response(200)],
        "p3@example.org": [httpx.Response(503), httpx.Response(503)],
    }
    made = {m["name"]: m for m in (await client.post("/api/crew/invites", json=invitation())).json()}
    assert {n: m["mail"] for n, m in made.items()} == {
        "Muster Anna": "sent",
        "Muster Beat": "sent",
        "Muster Cleo": "not_sent",
        "Muster Dora": "no_address",
    }
    assert all(m["url"].startswith("https://front.example.org/crew#") for m in made.values())

    bodies = [json.loads(r.content) for r in mail_service.got]
    assert {r.headers["authorization"] for r in mail_service.got} == {f"Bearer {MAIL_KEY}"}
    (anna,) = [b for b in bodies if b["to"] == "p1@example.org"]
    assert anna == {
        "external_ref": anna["external_ref"],
        "to": "p1@example.org",
        "name": "Muster Anna",
        "link": made["Muster Anna"]["url"],
        "expires_at": anna["expires_at"],
    }
    assert datetime.fromisoformat(anna["expires_at"]) > datetime.now(UTC) + timedelta(days=13)
    # A second try is the same mail, another person is another one.
    first, second = [b for b in bodies if b["to"] == "p2@example.org"]
    assert first == second
    assert len({b["external_ref"] for b in bodies}) == 3
    assert not any(b["external_ref"] in b["link"] for b in bodies)


async def test_the_same_invitation_is_the_same_mail(station, client, editor, mail_service):
    await login(client, editor)
    click = invitation(station["anna"])
    for body in (click, click, invitation(station["anna"])):
        assert (await _click(client, body))["mail"] == "sent"
    refs = [json.loads(r.content)["external_ref"] for r in mail_service.got]
    assert len(refs) == 3 and len(set(refs)) == 1


async def test_a_refused_mail_names_no_address_and_no_link(station, client, editor, mail_service, caplog):
    await login(client, editor)
    evil = httpx.Response(302, headers={"location": "https://evil.example.org"})
    for answer, tries in (
        ([evil], 1),
        ([httpx.Response(422, text="p1@example.org is unknown")], 1),
        ([httpx.ConnectError("p1@example.org")] * 2, 2),
    ):
        mail_service.got.clear()
        mail_service.answers = {"p1@example.org": answer}
        r = await client.post("/api/crew/invites", json=invitation(station["anna"]))
        (made,) = r.json()
        assert r.status_code == 200 and made["mail"] == "not_sent"
        assert [q.url.host for q in mail_service.got] == ["mail.example.org"] * tries
        assert made["url"].partition("#")[2] not in caplog.text
    assert "HTTP 422" in caplog.text and "ConnectError" in caplog.text
    assert "@example.org" not in caplog.text and MAIL_KEY not in caplog.text


async def test_a_slow_mail_service_does_not_hold_the_operator(station, client, editor, monkeypatch, mail_service):
    async def _hang(*_: object) -> bool:
        await asyncio.Event().wait()
        return True

    monkeypatch.setattr(mail, "_send", _hang)
    monkeypatch.setattr(mail, "TOTAL_S", 0.05)
    await login(client, editor)
    made = (await client.post("/api/crew/invites", json=invitation())).json()
    assert [m["mail"] for m in made] == ["not_sent"] * 3 and all(m["url"] for m in made)


async def test_the_mail_service_is_https_only(db_session, station, monkeypatch):
    with pytest.raises(credentials.CredentialRefusedError):
        credentials.validate("crew_mail_url", "http://localhost:8080/invitation")
    # From the environment a value is not checked when it is set.
    values = {"crew_mail_url": "http://localhost:8080", "crew_mail_key": MAIL_KEY}
    monkeypatch.setattr(mail, "credential", values.__getitem__)
    monkeypatch.setattr(settings, "public_url", "https://front.example.org")
    assert not mail.available()
    values["crew_mail_url"] = "https://mail.example.org"
    assert mail.available()
    for elsewhere in ("", "http://front.example.org"):
        monkeypatch.setattr(settings, "public_url", elsewhere)
        assert not mail.available()
