"""A save from an OLDER build never overwrites a newer build's blob (sweep 30.10.2026 #19).

An old build drops what it cannot read at its load gate (and never writes a key it does not
know), so its full save — and its Trupp or record slice, which replace those keys wholesale —
would delete what a newer build wrote. Such a save is refused whole: 409 `workspace_older_build`,
nothing written (workspace_kinds · refuse_older_build).
"""

import pytest

from app.workspace_kinds import (
    BOARD_KIND_SINCE,
    DATA_VERSION_ON,
    MANIFEST,
    UNVERSIONED_SLICE_VERSION,
    WORKSPACE_OLDER_BUILD_CODE,
)

TRUPP = {"id": "tr1", "name": "Trupp 1", "status": "aktiv", "entryTime": "2026-10-30T12:00:00Z"}
NEWER = UNVERSIONED_SLICE_VERSION + 1


async def _seeded(client, editor, version: int) -> tuple[str, int]:
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200
    inc = (await client.post("/api/incidents", json={"title": "Brand"})).json()["id"]
    ws = {"schemaVersion": version, "trupps": [TRUPP], "future": {"kept": True}}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": ws, "base_rev": 0})
    assert r.status_code == 200, r.text
    return inc, r.json()["workspace_rev"]


def _refused(r, stored: int) -> None:
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == WORKSPACE_OLDER_BUILD_CODE
    assert r.json()["detail"]["stored_version"] == stored


async def _stored(client, inc):
    return (await client.get(f"/api/incidents/{inc}/workspace")).json()


async def test_an_older_full_save_is_refused_and_writes_nothing(client, editor):
    inc, rev = await _seeded(client, editor, NEWER)
    r = await client.put(
        f"/api/incidents/{inc}/workspace",
        json={"workspace": {"schemaVersion": NEWER - 1, "trupps": []}, "base_rev": rev},
    )
    _refused(r, NEWER)
    # an unstamped blob is the oldest build there is
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": {"trupps": []}, "base_rev": rev})
    _refused(r, NEWER)
    after = await _stored(client, inc)
    assert after["workspace_rev"] == rev
    assert after["workspace"]["trupps"] == [TRUPP] and after["workspace"]["future"] == {"kept": True}


async def test_an_equal_or_newer_full_save_goes_through(client, editor):
    inc, rev = await _seeded(client, editor, NEWER)
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": {"schemaVersion": NEWER, "trupps": []}, "base_rev": rev}
    )
    assert r.status_code == 200, r.text
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": {"schemaVersion": NEWER + 1}, "base_rev": rev + 1}
    )
    assert r.status_code == 200, r.text


async def test_a_stale_revision_is_still_the_revision_conflict_first(client, editor):
    # the merge-and-retry answer comes before the version: a refused save always sits on the current blob
    inc, rev = await _seeded(client, editor, NEWER)
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": {"schemaVersion": 1}, "base_rev": rev - 1}
    )
    assert r.status_code == 409 and r.json()["detail"].get("code") != WORKSPACE_OLDER_BUILD_CODE


async def test_a_trupp_slice_without_a_version_is_refused_once_the_stored_blob_is_newer(client, editor):
    inc, rev = await _seeded(client, editor, NEWER)
    kontakt = {**TRUPP, "lastContactTime": "2026-10-30T12:10:00Z"}
    _refused(
        await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [kontakt], "base_rev": rev}), NEWER
    )
    _refused(
        await client.put(
            f"/api/incidents/{inc}/workspace/trupps",
            json={"trupps": [kontakt], "base_rev": rev, "schemaVersion": NEWER - 1},
        ),
        NEWER,
    )
    assert (await _stored(client, inc))["workspace"]["trupps"] == [TRUPP]
    r = await client.put(
        f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [kontakt], "base_rev": rev, "schemaVersion": NEWER}
    )
    assert r.status_code == 200, r.text


async def test_a_trupp_slice_from_a_current_build_goes_through_with_or_without_its_version(client, editor):
    # builds in the field before 30.10.2026 send no version: they are current while the blob is too
    inc, rev = await _seeded(client, editor, UNVERSIONED_SLICE_VERSION)
    kontakt = {**TRUPP, "lastContactTime": "2026-10-30T12:10:00Z"}
    r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [kontakt], "base_rev": rev})
    assert r.status_code == 200, r.text
    r = await client.put(
        f"/api/incidents/{inc}/workspace/trupps",
        json={"trupps": [TRUPP], "base_rev": rev + 1, "schemaVersion": UNVERSIONED_SLICE_VERSION},
    )
    assert r.status_code == 200, r.text


async def test_the_record_slice_takes_the_same_rule(client, editor):
    inc, rev = await _seeded(client, editor, NEWER)
    record = {"mittel": [{"id": "m1", "label": "Schaum", "unit": "l"}]}
    _refused(
        await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev}), NEWER
    )
    r = await client.put(
        f"/api/incidents/{inc}/workspace/record",
        json={"workspace": {**record, "schemaVersion": NEWER}, "base_rev": rev},
    )
    assert r.status_code == 200, r.text
    stored = (await _stored(client, inc))["workspace"]
    assert stored["schemaVersion"] == NEWER


async def test_a_record_slice_without_newer_data_leaves_the_stamp(client, editor):
    """A slice speaks for its own keys, not for the blob: a current build's Mittel save – which
    carries the empty list of the newer key too – does not lock the older builds out."""
    inc, rev = await _seeded(client, editor, UNVERSIONED_SLICE_VERSION)
    record = {"schemaVersion": 4, "mittel": [{"id": "m1", "label": "Schaum", "unit": "l"}], "handoverSignatures": []}
    r = await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev})
    assert r.status_code == 200, r.text
    assert (await _stored(client, inc))["workspace"]["schemaVersion"] == UNVERSIONED_SLICE_VERSION


async def test_the_first_receiver_s_signature_through_the_record_slice_locks_the_older_builds_out(client, editor):
    """An `el` phone signs an Einsatz only an older build has saved so far: without the new stamp
    that build's next full save, at the current revision, deleted the signature."""
    inc, rev = await _seeded(client, editor, 3)
    receiver = {"id": "h1", "name": "Muster Sabine", "at": "2026-12-24T01:40:00.000Z", "scope": "a" * 64}
    record = {"schemaVersion": 4, "handoverSignatures": [receiver]}
    r = await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev})
    assert r.status_code == 200, r.text
    rev = r.json()["workspace_rev"]
    assert (await _stored(client, inc))["workspace"]["schemaVersion"] == 4
    v3 = {"schemaVersion": 3, "trupps": [TRUPP], "reportMeta": {"summary": "ergänzt"}}
    _refused(await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": v3, "base_rev": rev}), 4)
    after = await _stored(client, inc)
    assert after["workspace_rev"] == rev and after["workspace"]["handoverSignatures"] == [receiver]


async def test_a_record_slice_brings_its_version_and_its_save_id(client, editor):
    """The record route hands on both: the version, so the guard refuses a schema-3 slice on a
    schema-4 blob, and the save id, so the read names the save that landed (test_workspace_save_id)."""
    inc, rev = await _seeded(client, editor, 4)
    receiver = {"id": "h1", "name": "Muster Sabine", "at": "2026-12-24T01:40:00.000Z", "scope": "a" * 64}
    save = "sv1760800000000-1abc"

    def put(version: int):
        record = {"schemaVersion": version, "handoverSignatures": [receiver]}
        body = {"workspace": record, "base_rev": rev, "save": save}
        return client.put(f"/api/incidents/{inc}/workspace/record", json=body)

    _refused(await put(3), 4)
    r = await put(4)
    assert r.status_code == 200, r.text
    read = (await client.get(f"/api/incidents/{inc}/workspace?after={rev}")).json()
    assert read["next_save"] == save
    assert read["workspace"]["handoverSignatures"] == [receiver]


async def test_a_client_cannot_raise_the_stamp_above_the_data_it_brings(client, editor):
    """The stamp shuts older builds out, so it follows the key and not the number a client sends: with
    a stamp above every build nobody could save this Einsatz again."""
    inc, rev = await _seeded(client, editor, 3)
    receiver = {"id": "h1", "name": "Muster Sabine", "at": "2026-12-24T01:40:00.000Z", "scope": "a" * 64}
    record = {"schemaVersion": 999, "handoverSignatures": [receiver]}
    r = await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev})
    assert r.status_code == 200, r.text
    assert (await _stored(client, inc))["workspace"]["schemaVersion"] == 4


async def test_a_build_from_before_the_handover_cannot_delete_the_receiver_s_signature(client, editor):
    """Schema 4 (24.12.2026) added `handoverSignatures`. A v3 build rebuilds the blob from the keys
    it knows, so its save holds no such key: full or record slice, it is refused and the signature
    stays. The current build's own saves go through."""
    receiver = {"id": "h1", "name": "Muster Sabine", "at": "2026-12-24T01:40:00.000Z", "scope": "a" * 64}
    r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert r.status_code == 200
    inc = (await client.post("/api/incidents", json={"title": "Brand"})).json()["id"]
    v4 = {"schemaVersion": 4, "reportMeta": {"uebergabeAn": "Frau Muster"}, "handoverSignatures": [receiver]}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": v4, "base_rev": 0})
    assert r.status_code == 200, r.text
    rev = r.json()["workspace_rev"]
    # what a v3 build sends: the blob as its load gate kept it, without the key
    v3 = {"schemaVersion": 3, "reportMeta": {"uebergabeAn": "Frau Muster", "summary": "ergänzt"}}
    _refused(await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": v3, "base_rev": rev}), 4)
    for record in (v3, {"reportMeta": v3["reportMeta"]}):  # its record slice, stamped or from before 30.10.2026
        r = await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev})
        _refused(r, 4)
    after = await _stored(client, inc)
    assert after["workspace_rev"] == rev and after["workspace"]["handoverSignatures"] == [receiver]
    # the current build signs anew through the record slice
    second = {**receiver, "id": "h2", "at": "2026-12-24T01:50:00.000Z"}
    record = {"schemaVersion": 4, "handoverSignatures": [{**receiver, "voidedAt": second["at"]}, second]}
    r = await client.put(f"/api/incidents/{inc}/workspace/record", json={"workspace": record, "base_rev": rev})
    assert r.status_code == 200, r.text
    assert [s["id"] for s in (await _stored(client, inc))["workspace"]["handoverSignatures"]] == ["h1", "h2"]


# ── the stamp says what the data needs, not who saved it (workspace_kinds · settle_stamp, 24.12.2026) ──
# The web is newer than the phone apps for days or weeks after every release.

WEB = DATA_VERSION_ON + 1


async def test_a_newer_web_build_leaves_the_phone_apps_writing(client, editor):
    inc, rev = await _seeded(client, editor, DATA_VERSION_ON)
    web = {"schemaVersion": WEB, "trupps": [TRUPP], "newList": [], "entities": [{"id": "e1", "kind": "symbol"}]}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": web, "base_rev": rev})
    assert r.status_code == 200, r.text
    assert (await _stored(client, inc))["workspace"]["schemaVersion"] == DATA_VERSION_ON
    phone = {"schemaVersion": DATA_VERSION_ON, "trupps": []}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": phone, "base_rev": rev + 1})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize(
    "data",
    [
        {"newList": [{"id": "n1"}]},
        {"newList": False},  # «off» is a decision too
        {"entities": [{"id": "e1", "kind": "newEntity"}]},
        {"drawings": [{"id": "d1", "kind": "newDrawing"}]},
        {"board": {"tafel": [{"id": "b1", "kind": "newBoard"}]}},
        {"entities": [{"id": "e1", "kind": "not in the table"}]},
    ],
)
async def test_newer_data_shuts_the_older_builds_out_and_stays_so(client, editor, monkeypatch, data):
    monkeypatch.setitem(MANIFEST["keys"], "newList", WEB)
    monkeypatch.setitem(MANIFEST["entityKinds"], "newEntity", WEB)
    monkeypatch.setitem(MANIFEST["drawKinds"], "newDrawing", WEB)
    monkeypatch.setitem(BOARD_KIND_SINCE, "newBoard", WEB)
    inc, rev = await _seeded(client, editor, DATA_VERSION_ON)
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": {"schemaVersion": WEB, **data}, "base_rev": rev}
    )
    assert r.status_code == 200, r.text
    phone = {"schemaVersion": DATA_VERSION_ON, "trupps": []}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": phone, "base_rev": rev + 1})
    _refused(r, WEB)
    # the web takes the data away again: the stamp does not go back down
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": {"schemaVersion": WEB}, "base_rev": rev + 1}
    )
    assert r.status_code == 200, r.text
    assert (await _stored(client, inc))["workspace"]["schemaVersion"] == WEB
