"""A Rapport view link reads the people with a record at its Einsatz, not the crew list
(app/link_people) – and a signature made over the whole crew still reads as valid there.

``data/reader_signature.json`` is one Rapport as the tablet signed it and as the reader's app builds
it; src/lib/readerSignature.test.ts holds the app to the same example."""

import json
import uuid
from copy import deepcopy
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app import audit
from app.auth.cookies import ACCESS_COOKIE
from app.models import Incident, Personnel

EXAMPLE = json.loads((Path(__file__).parent / "data" / "reader_signature.json").read_text("utf-8"))
ROSTER, RECORDED = EXAMPLE["roster"], set(EXAMPLE["recorded"])
ABSENT = [p["name"] for p in ROSTER if p["id"] not in RECORDED]
STROKES = {"w": 1000, "h": 300, "d": [[10, 200, 60, 120]]}


def _workspace(*, frozen: bool = True, scope: str = EXAMPLE["scope"]) -> dict:
    """What the tablet stored when the Rapport was signed. ``frozen`` False = signed before a
    signature kept its roster."""
    signature = {
        "id": "sig-1",
        "role": "el",
        "name": "Beispiel Céline",
        "at": "2026-10-15T02:12:00.000Z",
        "scope": scope,
        "strokes": STROKES,
        **({"roster": ROSTER} if frozen else {}),
    }
    return {"attendance": deepcopy(EXAMPLE["attendance"]), "reportSignatures": [signature]}


@pytest.fixture
async def crew(db_session):
    people = [Personnel(id=uuid.UUID(p["id"]), display_name=p["name"], is_active=True) for p in ROSTER]
    db_session.add_all(people)
    await db_session.commit()
    return people


async def _signed(db_session, *, closed: bool = True, **over) -> Incident:
    inc = Incident(
        title="Brand Küche",
        source="manual",
        status="geschlossen" if closed else "offen",
        map_workspace_json=_workspace(**over),
        workspace_rev=7,
    )
    db_session.add(inc)
    await db_session.commit()
    await db_session.refresh(inc)
    return inc


async def _login(client, editor) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200, r.text


async def _open_view_link(client, editor, incident) -> None:
    await _login(client, editor)
    token = (await client.post(f"/api/incidents/{incident.id}/view-link")).json()["token"]
    client.cookies.delete(ACCESS_COOKIE)
    r = await client.post("/api/incident-link/session", json={"token": token})
    assert r.status_code == 200, r.text


async def _check(client, incident, part: str = EXAMPLE["signedPart"]):
    return await client.post(f"/api/incidents/{incident.id}/signature-check", json={"signed_part": part})


async def test_a_view_link_reads_only_the_people_with_a_record(client, editor, crew, db_session):
    inc = await _signed(db_session)
    await _login(client, editor)
    assert len((await client.get("/api/personnel")).json()) == len(ROSTER), "the app itself keeps the whole crew"

    await _open_view_link(client, editor, inc)
    names = [p["display_name"] for p in (await client.get("/api/personnel")).json()]
    assert names == ["Beispiel Céline", "Muster Urs"]


async def test_somebody_in_a_trupp_has_a_record_too(client, editor, crew, db_session):
    inc = await _signed(db_session)
    inc.map_workspace_json = {
        "attendance": {},
        "trupps": [{"id": "t1", "name": "Amsler Reto", "leaderPersonId": str(crew[0].id)}],
    }
    await db_session.commit()
    await _open_view_link(client, editor, inc)
    assert [p["display_name"] for p in (await client.get("/api/personnel")).json()] == ["Amsler Reto"]


async def test_somebody_who_was_only_planned_is_not_named(client, editor, crew, db_session):
    """The shift stays, without a name; somebody planned who then came stays named, and the
    signature made over the whole crew still holds."""
    inc = await _signed(db_session)
    came, planned = min(RECORDED), next(p for p in ROSTER if p["id"] not in RECORDED)
    shifts = [{"id": "s1", "personId": planned["id"]}, {"id": "s2", "personId": came}]
    inc.map_workspace_json = {**_workspace(), "shifts": shifts}
    await db_session.commit()
    await audit.snapshot_workspace(db_session, incident_id=inc.id, workspace=inc.map_workspace_json)
    await db_session.commit()
    await _open_view_link(client, editor, inc)
    now = datetime.now(UTC).isoformat()
    workspace = await client.get(f"/api/incidents/{inc.id}/workspace")
    assert workspace.json()["workspace"]["shifts"] == shifts
    came_name = next(p["name"] for p in ROSTER if p["id"] == came)
    for r in (
        workspace,
        await client.get(f"/api/incidents/{inc.id}"),
        await client.get(f"/api/incidents/{inc.id}/snapshot", params={"at": now}),
        await client.get("/api/personnel"),
    ):
        assert r.status_code == 200, r.text
        assert came_name in r.text and planned["name"] not in r.text
    assert (await _check(client, inc)).json() == {"scope": EXAMPLE["scope"]}


async def test_no_answer_of_a_view_link_names_the_rest_of_the_crew(client, editor, crew, db_session):
    """The signature froze the crew list INSIDE the workspace, so every answer with a blob had it."""
    inc = await _signed(db_session)
    await audit.snapshot_workspace(db_session, incident_id=inc.id, workspace=inc.map_workspace_json)
    await db_session.commit()
    await _open_view_link(client, editor, inc)
    now = datetime.now(UTC).isoformat()
    reads = {
        "workspace": await client.get(f"/api/incidents/{inc.id}/workspace"),
        "workspace, changes asked": await client.get(f"/api/incidents/{inc.id}/workspace?have=6"),
        "incident": await client.get(f"/api/incidents/{inc.id}"),
        "snapshot": await client.get(f"/api/incidents/{inc.id}/snapshot", params={"at": now}),
        "personnel": await client.get("/api/personnel"),
    }
    for name, r in reads.items():
        assert r.status_code == 200, (name, r.text)
        assert "Beispiel Céline" in r.text, name
        assert not [a for a in ABSENT if a in r.text], name
    signature = reads["workspace"].json()["workspace"]["reportSignatures"][0]
    assert {p["id"] for p in signature["roster"]} == RECORDED
    assert signature["scope"] == EXAMPLE["scope"]
    # …and nothing of it was written: the stored signature is the one that was made
    await db_session.refresh(inc)
    assert inc.map_workspace_json == _workspace() and inc.workspace_rev == 7


async def test_a_signature_from_before_holds_for_the_reader(client, editor, crew, db_session):
    inc = await _signed(db_session)
    # the crew has changed since: the Rapport prints the one that was signed
    crew[0].is_active = False
    db_session.add(Personnel(display_name="Neu Nora", is_active=True))
    await db_session.commit()
    await _open_view_link(client, editor, inc)
    r = await _check(client, inc)
    assert (r.status_code, r.json()) == (200, {"scope": EXAMPLE["scope"]})


@pytest.mark.parametrize("closed", [True, False])
async def test_a_signature_without_its_own_crew_list_holds_against_todays(client, editor, crew, db_session, closed):
    inc = await _signed(db_session, frozen=False, closed=closed)
    await _open_view_link(client, editor, inc)
    assert (await _check(client, inc)).json() == {"scope": EXAMPLE["scope"]}


async def test_a_changed_rapport_does_not_hold(client, editor, crew, db_session):
    inc = await _signed(db_session)
    await _open_view_link(client, editor, inc)
    changed = EXAMPLE["signedPart"].replace("Küche gelöscht", "Keller gelöscht")
    # no hash of what was asked: it would let the reader try out the names they did not get
    assert (await _check(client, inc, changed)).json() == {"scope": None}


async def test_a_page_behind_the_record_is_told_to_ask_again(client, editor, crew, db_session):
    """Never «ungültig» because somebody was ticked present since the page last read."""
    inc = await _signed(db_session)
    await _open_view_link(client, editor, inc)
    behind = json.loads(EXAMPLE["signedPart"])
    del behind["personal"][0]
    assert (await _check(client, inc, json.dumps(behind))).status_code == 409
    assert (await _check(client, inc, "[]")).status_code == 422


async def test_the_check_is_for_the_links_own_einsatz(client, editor, crew, db_session):
    inc, other = await _signed(db_session), await _signed(db_session)
    await _open_view_link(client, editor, inc)
    assert (await _check(client, other)).status_code == 403
