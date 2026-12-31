"""Integration tests for the manual roster CRUD + CSV import (Batch D).

Covers create / patch / deactivate (editor-only), a CSV happy-path with upsert by
divera_id, and a bad-row error. Runs against the test DB (SQLite locally, postgres in CI).
"""

import asyncio

import pytest
from sqlalchemy import select

pytestmark = pytest.mark.asyncio


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


# --- access control ----------------------------------------------------------------


async def test_create_requires_editor(client, viewer):
    await _login(client, viewer)
    r = await client.post("/api/personnel", json={"display_name": "Muster Max"})
    assert r.status_code == 403


# --- create / patch / deactivate ----------------------------------------------------


async def test_create_sent_again_after_a_lost_answer_makes_one_person(client, editor):
    await _login(client, editor)
    body = {"id": "7f6c0d0e-6a53-4c0b-9a55-1f7a3f1f2b11", "display_name": "Meier Hptm"}
    first = await client.post("/api/personnel", json=body)
    again = await client.post("/api/personnel", json=body)
    assert first.status_code == again.status_code == 201
    assert first.json()["id"] == again.json()["id"] == body["id"]
    assert len((await client.get("/api/personnel")).json()) == 1


async def test_the_same_create_twice_at_once_makes_one_person(client, editor):
    await _login(client, editor)
    body = {"id": "7f6c0d0e-6a53-4c0b-9a55-1f7a3f1f2b12", "display_name": "Meier Hptm"}
    answers = await asyncio.gather(*(client.post("/api/personnel", json=body) for _ in range(4)))
    assert {r.status_code for r in answers} == {201}, [r.text for r in answers]
    assert len((await client.get("/api/personnel")).json()) == 1


async def test_create_patch_deactivate(client, editor):
    await _login(client, editor)

    # create
    r = await client.post("/api/personnel", json={"display_name": "Meier Hptm"})
    assert r.status_code == 201, r.text
    person = r.json()
    pid = person["id"]
    assert person["divera_id"] is None
    assert person["external_identities"] == []
    assert person["display_name"] == "Meier Hptm"
    assert person["is_active"] is True

    # patch
    r = await client.patch(f"/api/personnel/{pid}", json={"display_name": "Meier Maj"})
    assert r.status_code == 200
    assert r.json()["display_name"] == "Meier Maj"

    # deactivate (soft)
    r = await client.delete(f"/api/personnel/{pid}")
    assert r.status_code == 200
    assert r.json() == {"ok": True}

    # default list excludes inactive; include_inactive surfaces it again
    assert all(p["id"] != pid for p in (await client.get("/api/personnel")).json())
    inactive = (await client.get("/api/personnel?include_inactive=true")).json()
    found = next(p for p in inactive if p["id"] == pid)
    assert found["is_active"] is False

    # reactivate via PATCH
    r = await client.patch(f"/api/personnel/{pid}", json={"is_active": True})
    assert r.json()["is_active"] is True


async def test_patch_missing_404(client, editor):
    await _login(client, editor)
    import uuid

    r = await client.patch(f"/api/personnel/{uuid.uuid4()}", json={"display_name": "X"})
    assert r.status_code == 404


# --- CSV import ---------------------------------------------------------------------


async def test_import_csv_happy_path(client, editor):
    await _login(client, editor)
    csv_text = "name,divera_id\nMeier Hans,1001\nMüller Anna,\n"
    files = {"file": ("roster.csv", csv_text.encode("utf-8"), "text/csv")}
    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body == {
        "imported": 2,
        "created": 2,
        "updated": 0,
        "skipped": 0,
        "errors": [],
        "adopted_ranks": [],
    }

    roster = (await client.get("/api/personnel")).json()
    by_name = {p["display_name"]: p for p in roster}
    assert by_name["Meier Hans"]["divera_id"] == 1001
    assert by_name["Müller Anna"]["divera_id"] is None

    # re-import upserts by divera_id (no duplicate row for 1001)
    csv2 = "name,divera_id\nMeier Hans-Peter,1001\n"
    files2 = {"file": ("roster.csv", csv2.encode("utf-8"), "text/csv")}
    r2 = await client.post("/api/personnel/import-csv", files=files2)
    assert r2.json()["imported"] == 1
    roster2 = (await client.get("/api/personnel?include_inactive=true")).json()
    meier_rows = [p for p in roster2 if p["divera_id"] == 1001]
    assert len(meier_rows) == 1
    assert meier_rows[0]["display_name"] == "Meier Hans-Peter"


async def test_import_csv_accepts_opaque_provider_identity(client, editor):
    await _login(client, editor)
    csv_text = "name,rank,provider,external_id\nRossi Lea,Fwm,example,crew-7a\n"
    files = {"file": ("roster.csv", csv_text.encode("utf-8"), "text/csv")}

    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == 1

    roster = (await client.get("/api/personnel")).json()
    person = next(p for p in roster if p["display_name"] == "Rossi Lea")
    assert person["divera_id"] is None
    assert len(person["external_identities"]) == 1
    assert person["external_identities"][0]["provider"] == "example"
    assert person["external_identities"][0]["external_id"] == "crew-7a"
    assert person["external_identities"][0]["synced_at"] is not None

    # The external identity, not the display name, is the stable upsert key.
    csv_text = "name,provider,external_id\nRossi Lea-Maria,example,crew-7a\n"
    files = {"file": ("roster.csv", csv_text.encode("utf-8"), "text/csv")}
    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 200, r.text
    matching = [
        p
        for p in (await client.get("/api/personnel")).json()
        if any(i["external_id"] == "crew-7a" for i in p["external_identities"])
    ]
    assert len(matching) == 1
    assert matching[0]["display_name"] == "Rossi Lea-Maria"


async def test_import_csv_bad_row(client, editor):
    await _login(client, editor)
    csv_text = (
        "name,divera_id\n"
        "Gut Gustav,5\n"
        ",9\n"  # missing name → skipped
        "Falsch Franz,abc\n"  # non-int divera_id → skipped
    )
    files = {"file": ("roster.csv", csv_text.encode("utf-8"), "text/csv")}
    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported"] == 1
    assert body["skipped"] == 2
    assert len(body["errors"]) == 2


async def test_import_csv_with_rank_column(client, editor):
    await _login(client, editor)
    # rank given by label / abbr / key — all map to the config rank key
    csv_text = "name,divera_id,rank\nMeier Hans,1001,Hauptmann\nMüller Anna,,Fwm\nWeber Urs,,\n"
    files = {"file": ("roster.csv", csv_text.encode("utf-8"), "text/csv")}
    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 200, r.text
    assert r.json()["imported"] == 3

    by_name = {p["display_name"]: p for p in (await client.get("/api/personnel")).json()}
    assert by_name["Meier Hans"]["rank"] == "hptm"
    assert by_name["Müller Anna"]["rank"] == "fwm"
    assert by_name["Weber Urs"]["rank"] is None


async def test_import_csv_missing_name_column_400(client, editor):
    await _login(client, editor)
    files = {"file": ("roster.csv", b"divera_id,foo\n1,bar\n", "text/csv")}
    r = await client.post("/api/personnel/import-csv", files=files)
    assert r.status_code == 400


# --- roster.nameOrder ---------------------------------------------------------------


async def _seed_split_roster(db_session) -> None:
    """Three Divera-shaped rows (display name + split) plus one hand-entered row without one."""
    from app.models import Personnel

    db_session.add_all(
        [
            Personnel(display_name="Müller Hans", first_name="Hans", last_name="Müller", is_active=True),
            Personnel(display_name="Ärni Zoe", first_name="Zoe", last_name="Ärni", is_active=True),
            Personnel(display_name="Brunner Anna", first_name="Anna", last_name="Brunner", is_active=True),
            Personnel(display_name="Von Arx Beat", is_active=True),  # hand entry, no split
        ]
    )
    await db_session.commit()


async def _set_name_order(db_session, order: str) -> None:
    from app.models import DeploymentConfig

    db_session.add(DeploymentConfig(id=1, config_json={"roster": {"nameOrder": order}}))
    await db_session.commit()


@pytest.mark.parametrize(
    ("document", "names"),
    [
        # a broken `roster` serves the shipped order, not a 500 on the Mannschaft list
        ({"roster": ["not", "a", "section"]}, ["Ärni Zoe", "Brunner Anna", "Müller Hans", "Von Arx Beat"]),
        ({"roster": "not a section"}, ["Ärni Zoe", "Brunner Anna", "Müller Hans", "Von Arx Beat"]),
        # raw on purpose: a part broken ELSEWHERE must not flip the order the Divera sync writes in
        (
            {"roster": {"nameOrder": "first-last"}, "report": {"partnerOrgs": "kaputt"}},
            ["Anna Brunner", "Hans Müller", "Von Arx Beat", "Zoe Ärni"],
        ),
    ],
    ids=["roster-list", "roster-string", "broken-elsewhere"],
)
async def test_the_name_order_reads_a_malformed_document(client, editor, db_session, document, names):
    from app.models import DeploymentConfig

    await _login(client, editor)
    await _seed_split_roster(db_session)
    db_session.add(DeploymentConfig(id=1, config_json=document))
    await db_session.commit()
    r = await client.get("/api/personnel")
    assert r.status_code == 200, r.text
    assert [p["display_name"] for p in r.json()] == names


@pytest.mark.parametrize(
    ("document", "kinds"),
    [
        ({}, {}),
        ({"roster": {"diveraResponses": {"13": "not_coming"}}}, {"13": "not_coming"}),
        # raw on purpose: a part broken ELSEWHERE must not cost the overrides the poll stores with
        (
            {"roster": {"diveraResponses": {"13": "not_coming"}}, "report": {"partnerOrgs": "kaputt"}},
            {"13": "not_coming"},
        ),
        # …and a roster broken ITSELF is «cannot be read», never a silent «no overrides»
        ({"roster": "corrupt"}, None),
        ({"roster": None}, None),  # present and not an object: not the same as absent
        ({"roster": {"diveraResponses": ["13"]}}, None),
        ({"roster": {"diveraResponses": None}}, None),
        ({"roster": {"diveraResponses": {"13": "vielleicht"}}}, None),
    ],
    ids=["unset", "set", "broken-elsewhere", "roster-string", "roster-null", "part-list", "part-null", "unknown-kind"],
)
async def test_divera_response_overrides_say_when_the_roster_cannot_be_read(db_session, document, kinds):
    from app.models import DeploymentConfig
    from app.personnel import load_divera_response_kinds

    db_session.add(DeploymentConfig(id=1, config_json=document))
    await db_session.commit()
    assert await load_divera_response_kinds(db_session) == kinds


@pytest.mark.parametrize(
    "roster",
    ["corrupt", None, {"nameOrder": "vorname-zuerst"}, {"autoSync": "immer"}],
    ids=["roster-string", "roster-null", "bad-order", "bad-level"],
)
async def test_the_divera_sync_writes_nothing_on_a_roster_it_cannot_read(db_session, monkeypatch, roster):
    """Refused before Divera is even asked: the names would be written in an order, at a level,
    the station did not choose."""
    import app.personnel as personnel
    from app.models import DeploymentConfig, Personnel

    async def no_fetch(*_a, **_kw):
        raise AssertionError("Divera must not be asked")

    monkeypatch.setattr(personnel, "fetch_divera_members", no_fetch)
    monkeypatch.setattr(personnel, "credential", lambda _name: "key")
    db_session.add(DeploymentConfig(id=1, config_json={"roster": roster}))
    await db_session.commit()
    run = personnel.auto_sync if isinstance(roster, dict) and "autoSync" in roster else personnel.execute_sync
    kwargs = {} if run is personnel.auto_sync else {"deactivate_stale": True}
    with pytest.raises(personnel.RosterUnreadableError, match="lassen sich nicht lesen"):
        await run(db_session, **kwargs)
    assert (await db_session.execute(select(Personnel))).first() is None


async def test_created_and_patched_person_comes_back_in_the_configured_order(client, editor, db_session):
    await _login(client, editor)
    await _set_name_order(db_session, "first-last")
    # Hand entry has no first/last, so the typed string is served back verbatim …
    r = await client.post("/api/personnel", json={"display_name": "Von Arx Beat"})
    assert r.json()["display_name"] == "Von Arx Beat"
    # … until a PATCH gives it the split the reorder needs.
    pid = r.json()["id"]
    r = await client.patch(f"/api/personnel/{pid}", json={"first_name": "Beat", "last_name": "Von Arx"})
    assert r.json()["display_name"] == "Beat Von Arx"


async def test_list_defaults_to_last_first_sorted_by_the_served_name(client, editor, db_session):
    await _login(client, editor)
    await _seed_split_roster(db_session)
    names = [p["display_name"] for p in (await client.get("/api/personnel")).json()]
    # Ä sorts with A, and the row without a split keeps its stored string.
    assert names == ["Ärni Zoe", "Brunner Anna", "Müller Hans", "Von Arx Beat"]


async def test_list_follows_first_last_in_both_spelling_and_sort(client, editor, db_session):
    await _login(client, editor)
    await _seed_split_roster(db_session)
    await _set_name_order(db_session, "first-last")
    names = [p["display_name"] for p in (await client.get("/api/personnel")).json()]
    # Reordered AND re-sorted: sorting the stored column would have led with «Ärni Zoe».
    assert names == ["Anna Brunner", "Hans Müller", "Von Arx Beat", "Zoe Ärni"]
    # The stored split is served untouched — only the joined name follows the setting.
    anna = next(p for p in (await client.get("/api/personnel")).json() if p["first_name"] == "Anna")
    assert (anna["first_name"], anna["last_name"]) == ("Anna", "Brunner")


@pytest.mark.parametrize(
    "ranks",
    [None, ["Wm"], [{"key": "wm"}], [{"key": "wm", "label": "Wachtmeister", "abbr": ["Wm"]}]],
    ids=["null", "strings", "no-label", "abbr-list"],
)
async def test_a_rank_list_it_cannot_read_stops_the_writers(
    client, editor, admin_login, db_session, monkeypatch, ranks
):
    """The Divera sync would derive ranks against the shipped list, the CSV import would map and
    adopt against it: both refuse, and say why."""
    import app.personnel as personnel
    from app.models import DeploymentConfig

    async def members(*_a, **_kw):
        return [
            {"divera_id": 1, "name": "Muster Max", "first_name": "Max", "last_name": "Muster", "qualifications": ["Wm"]}
        ]

    monkeypatch.setattr(personnel, "fetch_divera_members", members)
    db_session.add(DeploymentConfig(id=1, config_json={"roster": {"ranks": ranks}}))
    await db_session.commit()
    assert await personnel.load_roster_ranks_info(db_session) is None
    with pytest.raises(personnel.RosterUnreadableError, match=r"roster\.ranks"):
        await personnel.build_sync_preview(db_session)

    await _login(client, editor)
    files = {"file": ("roster.csv", b"name,rank\nMuster Max,Wm\n", "text/csv")}
    r = await client.post("/api/personnel/import-csv/preview", files=files)
    assert r.status_code == 409 and "lassen sich nicht lesen" in r.json()["detail"]
