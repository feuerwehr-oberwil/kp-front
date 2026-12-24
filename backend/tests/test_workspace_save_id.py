"""A save names itself, and a read says which save made a revision (24.12.2026).

A device whose save got no answer cannot tell from the blob whether that save landed: the values
do not say whose save wrote them. So each save carries an id (`WorkspacePut.save`), the server
keeps it with the audit event of the save, and `GET …/workspace?after=<rev>` answers `next_save`:
the id of the save that made revision `rev + 1`. The device compares it with the ids of its own
saves (lib/api/workspaceSync · ancestorOf).
"""

import uuid

from sqlalchemy import select

from app import live_wait
from app.models import IncidentEvent

A = "sv1760800000000-1abc"
B = "sv1760800000000-2def"
TRUPP = {"id": "tr1", "name": "Trupp 1", "status": "aktiv", "entryTime": "2026-09-25T12:00:00Z"}


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _incident(client) -> str:
    r = await client.post("/api/incidents", json={"title": "Save-Id Test"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _put(client, inc: str, rev: int, ws: dict, save: str | None = None, route: str = ""):
    body = {"trupps": ws["trupps"], "base_rev": rev} if route == "/trupps" else {"workspace": ws, "base_rev": rev}
    if save is not None:
        body["save"] = save
    return client.put(f"/api/incidents/{inc}/workspace{route}", json=body)


async def _read(client, inc: str, after: int | None = None) -> dict:
    r = await client.get(f"/api/incidents/{inc}/workspace" + ("" if after is None else f"?after={after}"))
    assert r.status_code == 200, r.text
    return r.json()


async def test_the_read_names_the_save_that_made_the_next_revision(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200

    answer = await _read(client, inc, after=0)
    assert answer["next_save"] == A
    assert answer["workspace_rev"] == 1
    assert answer["workspace"] == {"a": 1}


async def test_a_save_that_lost_the_race_is_not_named(client, editor):
    """Two devices save on revision 0. The second one gets the conflict and then reads whose save
    made revision 1: not its own."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200
    assert (await _put(client, inc, 0, {"b": 1}, B)).status_code == 409

    assert (await _read(client, inc, after=0))["next_save"] == A


async def test_later_saves_do_not_hide_the_save_of_a_revision(client, editor):
    """The device comes back late: other saves landed after its own. Its own is still named for
    the revision that it made, and each later revision names its own save."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200
    assert (await _put(client, inc, 1, {"a": 2}, B)).status_code == 200
    assert (await _put(client, inc, 2, {"a": 3})).status_code == 200  # an older client: no id

    assert (await _read(client, inc, after=0))["next_save"] == A
    assert (await _read(client, inc, after=1))["next_save"] == B
    assert (await _read(client, inc, after=2))["next_save"] is None


async def test_a_revision_that_does_not_exist_has_no_save(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200

    for after in (1, 2, 50, -1, -7):
        answer = await _read(client, inc, after=after)
        assert "next_save" in answer and answer["next_save"] is None, after


async def test_without_after_the_answer_is_as_before(client, editor):
    """The key is there only for a caller that asked: every other read keeps its two fields."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200

    assert await _read(client, inc) == {"workspace": {"a": 1}, "workspace_rev": 1}


async def test_an_id_of_another_shape_is_not_kept_and_the_save_lands(client, editor):
    """The id is a help for the device, never a reason to refuse its save."""
    await _login(client, editor)
    inc = await _incident(client)
    for rev, save in enumerate(["not an id!", "", "x" * 65]):
        assert (await _put(client, inc, rev, {"a": rev}, save)).status_code == 200, save
        assert (await _read(client, inc, after=rev))["next_save"] is None, save


async def test_the_slice_saves_carry_their_id_too(client, editor):
    """The Trupp slice (also the teardown beacon of a page) and the record slice."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"trupps": [TRUPP]}, A, route="/trupps")).status_code == 200
    record = {"attendance": {"p1": {"status": "present"}}}
    assert (await _put(client, inc, 1, record, B, route="/record")).status_code == 200

    assert (await _read(client, inc, after=0))["next_save"] == A
    assert (await _read(client, inc, after=1))["next_save"] == B


async def test_the_id_is_in_the_audit_event_of_the_save_and_survives_a_restart(client, editor, db_session):
    """The record is the audit event, written in the transaction of the save. The writer memory of
    the live follow (live_wait) is gone after a restart: the answer must not come from there."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await _put(client, inc, 0, {"a": 1}, A)).status_code == 200
    assert (await _put(client, inc, 1, {"a": 2})).status_code == 200

    saves = select(IncidentEvent.payload_json).where(
        IncidentEvent.incident_id == uuid.UUID(inc), IncidentEvent.op_type == "workspace.save"
    )
    payloads = (await db_session.execute(saves.order_by(IncidentEvent.seq))).scalars().all()
    assert payloads == [{"rev": 1, "save": A}, {"rev": 2}]  # a save with no id keeps its old payload

    live_wait._writes.clear()
    assert (await _read(client, inc, after=0))["next_save"] == A
