"""A closed Einsatz keeps its RECORD, not its operation (incident_service · `incident_closed`).

Staging walk-through 25.09.2026 (N3): after «Einsatz abschliessen» on one phone, the other phone
and the tablet ran the Einsatz live for minutes, and a «Kontakt» tap and two «Atemschutz-Alarm …
Überfällig» rows were written INTO the closed record. Contract under test:

- once closed, the live writes are refused with 409 `{code: "incident_closed"}` — Atemschutz
  events and rows, the trupps slice, a full save that changes the Tafel/Karte/Pläne;
- the record stays writable exactly as before: record-vocabulary events, Meldungen and patch
  rows (they print as Nachträge), the record slice, a full save that only touches record keys,
  the Einsatzdaten PATCH, and «Wieder öffnen», after which everything is writable again;
- an OPEN Einsatz is untouched by any of it;
- every workspace read says whether the Einsatz is open (`X-Incident-Open`), the 304 included,
  and a close wakes the followers parked on the workspace so they hear it at once.
"""

import asyncio
import time
import uuid
from datetime import UTC, datetime, timedelta

import pytest

from app import live_wait
from tests.conftest import _make_user

pytestmark = pytest.mark.asyncio


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _incident(client) -> str:
    r = await client.post("/api/incidents", json={"title": "Abschluss Test"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


@pytest.mark.parametrize("close", [{"is_archived": True}, {"status": "abgeschlossen"}])
async def test_retried_completion_keeps_the_original_stamp_and_single_journal_entry(client, editor, close):
    await _login(client, editor)
    inc = await _incident(client)
    url = f"/api/incidents/{inc}"
    first = await client.patch(url, json={**close, "report_done_at": "2026-09-25T12:45:00Z"})
    assert first.status_code == 200
    retry = await client.patch(url, json={**close, "report_done_at": "2026-09-25T12:46:00Z"})
    assert retry.status_code == 200
    assert retry.json()["report_done_at"] == first.json()["report_done_at"]
    entries = (await client.get(f"{url}/journal")).json()["entries"]
    rapport = [e["row"] for e in entries if e["row"]["text"].startswith("Rapport ")]
    assert [r["text"] for r in rapport] == ["Rapport abgeschlossen"]
    # written before the Einsatzende, or it prints as a Nachtrag (lib/verlauf · isNachtrag)
    assert datetime.fromisoformat(rapport[0]["at"]) <= datetime.fromisoformat(first.json()["closed_at"])


async def _close(client, inc: str) -> None:
    """The Abschluss exactly as the app runs it (App · completeRapport)."""
    r = await client.patch(
        f"/api/incidents/{inc}", json={"is_archived": True, "report_done_at": "2026-09-25T12:45:00Z"}
    )
    assert r.status_code == 200


def _assert_closed_refusal(r) -> None:
    assert r.status_code == 409, r.text
    detail = r.json()["detail"]
    assert detail["code"] == "incident_closed"
    assert detail["message"]
    assert detail["closed_at"]  # the device that learns of the close from this answer says when


TRUPP = {"id": "tr1", "name": "Trupp 1", "status": "aktiv", "entryTime": "2026-09-25T12:00:00Z"}
KONTAKT_ROW = {"id": "r-kontakt", "t": "14:46", "icon": "radio", "text": "Trupp 2 – Kontakt bestätigt", "kind": "team"}
ALARM_ROW = {
    "id": "azal-tr1-3",
    "t": "14:46",
    "icon": "warn",
    "text": "Atemschutz-Alarm: Trupp 1 – Überfällig",
    "kind": "team",
}


async def _seeded(client) -> tuple[str, int]:
    """An Einsatz with a Trupp inside and a Rapport — then closed."""
    inc = await _incident(client)
    ws = {"trupps": [TRUPP], "reportMeta": {"kurzbericht": "Brand gelöscht"}, "entities": []}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": ws, "base_rev": 0})
    assert r.status_code == 200, r.text
    await _close(client, inc)
    return inc, r.json()["workspace_rev"]


# --- refused once closed ----------------------------------------------------------------------


async def test_atemschutz_events_are_refused_after_the_close(client, editor):
    await _login(client, editor)
    inc, _ = await _seeded(client)
    for op in ("atemschutz.contact", "atemschutz.alarm", "atemschutz.alarm.cleared", "entity.add"):
        r = await client.post(
            f"/api/incidents/{inc}/events", json={"events": [{"op_type": op, "payload": {"id": "tr1"}}]}
        )
        _assert_closed_refusal(r)
    # a mixed batch is refused whole — the client isolates the record events one by one
    r = await client.post(
        f"/api/incidents/{inc}/events",
        json={"events": [{"op_type": "report.edit", "payload": {}}, {"op_type": "atemschutz.contact", "payload": {}}]},
    )
    _assert_closed_refusal(r)


async def test_live_journal_rows_are_refused_after_the_close(client, editor):
    await _login(client, editor)
    inc, _ = await _seeded(client)
    before = (await client.get(f"/api/incidents/{inc}/journal")).json()["latest_seq"]
    for row in (
        KONTAKT_ROW,
        ALARM_ROW,
        {"id": "r-sym", "t": "14:47", "icon": "pin", "text": "TLF gesetzt", "kind": "symbol"},
    ):
        _assert_closed_refusal(await client.post(f"/api/incidents/{inc}/journal", json={"entries": [row]}))
    page = (await client.get(f"/api/incidents/{inc}/journal")).json()
    assert page["latest_seq"] == before, "a refused row reached the record"
    assert not [e for e in page["entries"] if e["row"]["id"] in {"r-kontakt", "azal-tr1-3"}]


async def test_the_trupps_slice_is_refused_after_the_close(client, editor):
    await _login(client, editor)
    inc, rev = await _seeded(client)
    kontakt = {**TRUPP, "lastContactTime": "2026-09-25T12:46:00Z"}
    r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [kontakt], "base_rev": rev})
    _assert_closed_refusal(r)
    ws = (await client.get(f"/api/incidents/{inc}/workspace")).json()
    assert ws["workspace_rev"] == rev and ws["workspace"]["trupps"] == [TRUPP]


async def test_a_full_save_that_changes_the_tafel_or_the_karte_is_refused(client, editor):
    await _login(client, editor)
    inc, rev = await _seeded(client)
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    kontakt = {**stored, "trupps": [{**TRUPP, "lastContactTime": "2026-09-25T12:46:00Z"}]}
    _assert_closed_refusal(
        await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": kontakt, "base_rev": rev})
    )
    moved = {**stored, "entities": [{"id": "e1", "kind": "symbol", "coord": [7.6, 47.5]}]}
    _assert_closed_refusal(
        await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": moved, "base_rev": rev})
    )
    # …and a save a revision behind is still the ordinary conflict FIRST, so the client merges
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": kontakt, "base_rev": rev - 1})
    assert r.status_code == 409 and r.json()["detail"].get("code") is None


# --- the record stays writable ----------------------------------------------------------------


async def test_record_writes_still_land_after_the_close(client, editor):
    await _login(client, editor)
    inc, rev = await _seeded(client)
    # A device can also send server-only events. Drop those without refusing the record.
    record = ["report.edit", "attendance.set", "journal.add", "mittel.add"]
    r = await client.post(
        f"/api/incidents/{inc}/events",
        json={"events": [{"op_type": op, "payload": {}} for op in ["workspace.save", *record, "weather.observe"]]},
    )
    assert r.status_code == 201, r.text
    assert [event["op_type"] for event in r.json()] == record
    # a Meldung, and a patch row (an upload finishing, a transcript) — both Nachträge on paper
    rows = [
        {"id": "r-note", "t": "15:10", "icon": "type", "text": "Nachtrag: Hauswart informiert", "kind": "journal"},
        {"id": "tp1-r-note", "t": "", "icon": "", "text": "", "patchOf": "r-note", "transcript": "…"},
    ]
    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": rows})
    assert r.status_code == 201 and len(r.json()["entries"]) == 2
    # a full save that only corrects the Rapport
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    fixed = {**stored, "reportMeta": {"kurzbericht": "Brand gelöscht, Nachkontrolle 16:00"}}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": fixed, "base_rev": rev})
    assert r.status_code == 200, r.text
    rev = r.json()["workspace_rev"]
    # the record slice
    r = await client.put(
        f"/api/incidents/{inc}/workspace/record",
        json={"workspace": {"mittel": [{"id": "m1", "name": "Schaummittel"}]}, "base_rev": rev},
    )
    assert r.status_code == 200, r.text
    # the Einsatzdaten
    assert (
        await client.patch(f"/api/incidents/{inc}", json={"title": "Abschluss Test (korrigiert)"})
    ).status_code == 200


async def test_the_el_role_keeps_its_record_slice_after_the_close(client, editor, db_session):
    el = await _make_user(db_session, username="el-closed", role="el")
    await _login(client, editor)
    inc, rev = await _seeded(client)
    await _login(client, el)
    r = await client.put(
        f"/api/incidents/{inc}/workspace/record",
        json={"workspace": {"reportMeta": {"kurzbericht": "vom EL ergänzt"}}, "base_rev": rev},
    )
    assert r.status_code == 200, r.text


async def test_the_receiver_signs_the_handover_after_the_close(client, editor, db_session):
    """«Übergabe Einsatzort» is part of the record: its receiver's signature (`handoverSignatures`)
    is taken on a closed Einsatz by the sessions that keep the Rapport – an `el` through the record
    slice, an editor's full save without it counting as an operation."""
    receiver = {"id": "h1", "name": "Muster Sabine", "at": "2026-12-24T01:40:00.000Z", "scope": "a" * 64}
    el = await _make_user(db_session, username="el-handover", role="el")
    await _login(client, editor)
    inc, rev = await _seeded(client)
    await _login(client, el)
    r = await client.put(
        f"/api/incidents/{inc}/workspace/record",
        json={"workspace": {"handoverSignatures": [receiver]}, "base_rev": rev},
    )
    assert r.status_code == 200, r.text
    await _login(client, editor)
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()
    assert stored["workspace"]["handoverSignatures"] == [receiver]
    again = {**stored["workspace"], "handoverSignatures": [receiver, {**receiver, "id": "h2"}]}
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": again, "base_rev": stored["workspace_rev"]}
    )
    assert r.status_code == 200, r.text


async def test_reopening_makes_the_live_writes_land_again(client, editor):
    await _login(client, editor)
    inc, rev = await _seeded(client)
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": [KONTAKT_ROW]})
    assert r.status_code == 201, r.text
    r = await client.post(
        f"/api/incidents/{inc}/events", json={"events": [{"op_type": "atemschutz.contact", "payload": {}}]}
    )
    assert r.status_code == 201, r.text
    r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [TRUPP], "base_rev": rev})
    assert r.status_code == 200, r.text


async def test_a_reopen_also_reopens_a_status_close(client, editor):
    """Hunt 24.11.2026, data-consistency F4: archived AND «abgeschlossen» – «Wieder öffnen»
    answered 200 and wrote «wiedereröffnet», but the status kept the Einsatz closed."""
    await _login(client, editor)
    inc = await _incident(client)
    url = f"/api/incidents/{inc}"
    assert (await client.patch(url, json={"status": "abgeschlossen", "is_archived": True})).status_code == 200
    r = await client.patch(url, json={"is_archived": False})
    assert r.status_code == 200 and r.json()["status"] == "in_arbeit"
    assert (await client.get(url + "/workspace")).headers["X-Incident-Open"] == "1"
    r = await client.post(f"{url}/journal", json={"entries": [KONTAKT_ROW]})
    assert r.status_code == 201, r.text


async def test_a_reopen_also_reopens_an_einsatz_an_older_server_closed_by_its_status_alone(client, editor, db_session):
    """Sol review (K10): `status` closed, `is_archived` still false – a row from before 22.12.2026."""
    from sqlalchemy import update

    from app.models import Incident

    await _login(client, editor)
    inc = await _incident(client)
    url = f"/api/incidents/{inc}"
    await db_session.execute(update(Incident).where(Incident.id == uuid.UUID(inc)).values(status="abgeschlossen"))
    await db_session.commit()
    r = await client.patch(url, json={"is_archived": False})
    assert r.status_code == 200 and r.json()["status"] == "in_arbeit"
    rows = (await client.get(url + "/journal")).json()["entries"]
    assert rows[-1]["row"]["lifecycle"] == "reopened"
    assert (await client.post(f"{url}/journal", json={"entries": [KONTAKT_ROW]})).status_code == 201


async def test_an_open_einsatz_is_untouched(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    assert (
        await client.post(f"/api/incidents/{inc}/journal", json={"entries": [KONTAKT_ROW, ALARM_ROW]})
    ).status_code == 201
    r = await client.post(
        f"/api/incidents/{inc}/events", json={"events": [{"op_type": "atemschutz.alarm", "payload": {}}]}
    )
    assert r.status_code == 201
    r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [TRUPP], "base_rev": 0})
    assert r.status_code == 200


async def test_a_closing_status_is_the_same_close_as_the_button(client, editor):
    """…with its Einsatzende and its Verlauf row; an active status opens it again (22.12.2026)."""
    await _login(client, editor)
    inc = await _incident(client)
    url = f"/api/incidents/{inc}"

    async def boundaries() -> list[str]:
        rows = [e["row"] for e in (await client.get(f"{url}/journal")).json()["entries"]]
        return [r["lifecycle"] for r in rows if r.get("lifecycle")]

    closed = (await client.patch(url, json={"status": "abgeschlossen"})).json()
    assert closed["is_archived"] is True and closed["closed_at"] is not None
    assert await boundaries() == ["closed"]
    r = await client.post(f"{url}/journal", json={"entries": [KONTAKT_ROW]})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "incident_closed"

    reopened = (await client.patch(url, json={"status": "offen"})).json()
    assert (reopened["is_archived"], reopened["status"]) == (False, "offen")
    assert reopened["closed_at"] == closed["closed_at"]  # the first Einsatzende marks the Nachträge
    assert await boundaries() == ["closed", "reopened"]


async def test_an_active_status_does_not_reopen_what_the_button_closed(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    body = (await client.patch(f"/api/incidents/{inc}", json={"status": "in_arbeit"})).json()
    assert body["is_archived"] is True and body["report_done_at"] is not None


# --- every device hears it --------------------------------------------------------------------


async def test_every_workspace_read_says_whether_the_einsatz_is_open(client, editor):
    await _login(client, editor)
    inc = await _incident(client)
    r = await client.get(f"/api/incidents/{inc}/workspace")
    assert r.headers["X-Incident-Open"] == "1" and "X-Incident-Closed-At" not in r.headers
    r = await client.get(f"/api/incidents/{inc}/workspace?since=0")
    assert r.status_code == 304 and r.headers["X-Incident-Open"] == "1"
    await _close(client, inc)
    # the 304 is the only answer a quiet Einsatz ever gives — it has to carry the news
    r = await client.get(f"/api/incidents/{inc}/workspace?since=0")
    assert r.status_code == 304
    assert r.headers["X-Incident-Open"] == "0" and r.headers["X-Incident-Closed-At"]
    r = await client.get(f"/api/incidents/{inc}/workspace")
    assert r.headers["X-Incident-Open"] == "0"


async def test_a_closed_einsatz_still_parks_a_long_poll(client, editor, monkeypatch):
    """No hot loop: the closed view keeps following (a Nachtrag, «Wieder öffnen»), and an answer
    at once would send it straight into the next round, forever."""
    monkeypatch.setattr(live_wait, "LONG_POLL_TIMEOUT_S", 0.2)
    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    started = time.perf_counter()
    r = await client.get(f"/api/incidents/{inc}/workspace?since=0&wait=1")
    assert time.perf_counter() - started >= 0.2
    assert r.status_code == 304 and r.headers["X-Incident-Open"] == "0"


async def test_the_close_wakes_the_devices_parked_on_the_workspace(client, editor, monkeypatch):
    """The other phone and the tablet: parked on `wait=1`, woken by the close on phone A."""
    monkeypatch.setattr(live_wait, "LONG_POLL_TIMEOUT_S", 30.0)
    await _login(client, editor)
    inc = await _incident(client)
    poll = asyncio.create_task(client.get(f"/api/incidents/{inc}/workspace?since=0&wait=1"))
    deadline = time.perf_counter() + 2.0
    while not live_wait._waiters:
        assert time.perf_counter() < deadline, "the poll never parked"
        await asyncio.sleep(0.005)
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    r = await asyncio.wait_for(poll, timeout=2)
    assert r.status_code == 304
    assert r.headers["X-Incident-Open"] == "0"
    assert not live_wait._waiters


async def test_the_reopen_wakes_them_too_and_says_open(client, editor, monkeypatch):
    """«Wieder öffnen» on phone A reaches the closed views the same way the close did."""
    monkeypatch.setattr(live_wait, "LONG_POLL_TIMEOUT_S", 30.0)
    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    poll = asyncio.create_task(client.get(f"/api/incidents/{inc}/workspace?since=0&wait=1"))
    deadline = time.perf_counter() + 2.0
    while not live_wait._waiters:
        assert time.perf_counter() < deadline, "the poll never parked"
        await asyncio.sleep(0.005)
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    r = await asyncio.wait_for(poll, timeout=2)
    assert r.status_code == 304
    assert r.headers["X-Incident-Open"] == "1" and "X-Incident-Closed-At" not in r.headers


async def test_a_poll_that_believes_otherwise_is_answered_at_once(client, editor, monkeypatch):
    """A reopen (or close) committed between a device's last answer and its next poll: that poll
    must not park for the full timeout on a state the device does not show."""
    monkeypatch.setattr(live_wait, "LONG_POLL_TIMEOUT_S", 30.0)
    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    r = await asyncio.wait_for(client.get(f"/api/incidents/{inc}/workspace?since=0&wait=1&open=1"), timeout=2)
    assert r.status_code == 304 and r.headers["X-Incident-Open"] == "0"
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    r = await asyncio.wait_for(client.get(f"/api/incidents/{inc}/workspace?since=0&wait=1&open=0"), timeout=2)
    assert r.status_code == 304 and r.headers["X-Incident-Open"] == "1"


# --- judged by WHEN IT HAPPENED, not by arrival (review of #235) ---------------------------------


async def _closed_at(client, inc: str):

    return datetime.fromisoformat((await client.get(f"/api/incidents/{inc}")).json()["closed_at"])


async def test_a_live_write_made_before_the_close_is_recorded(client, editor):
    """A Kontakt tapped at 14:44 on a phone whose uplink came back at 14:47 is a true fact of the
    Einsatz closed at 14:45 — recorded (a Nachtrag on paper), not refused."""

    await _login(client, editor)
    inc, rev = await _seeded(client)
    closed = await _closed_at(client, inc)
    before = (closed - timedelta(minutes=1)).isoformat()
    within = (closed + timedelta(seconds=60)).isoformat()  # inside the clock-skew tolerance
    after = (closed + timedelta(minutes=5)).isoformat()

    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": [{**KONTAKT_ROW, "at": before}]})
    assert r.status_code == 201, r.text
    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": [{**ALARM_ROW, "at": within}]})
    assert r.status_code == 201, r.text
    _assert_closed_refusal(
        await client.post(
            f"/api/incidents/{inc}/journal", json={"entries": [{**KONTAKT_ROW, "id": "r-late", "at": after}]}
        )
    )

    ev = {"op_type": "atemschutz.contact", "payload": {"id": "tr1"}}
    r = await client.post(f"/api/incidents/{inc}/events", json={"events": [{**ev, "occurred_at": before}]})
    assert r.status_code == 201, r.text
    _assert_closed_refusal(
        await client.post(f"/api/incidents/{inc}/events", json={"events": [{**ev, "occurred_at": after}]})
    )

    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    kontakt = {**stored, "trupps": [{**TRUPP, "lastContactTime": before}]}
    _assert_closed_refusal(
        await client.put(
            f"/api/incidents/{inc}/workspace", json={"workspace": kontakt, "base_rev": rev, "edited_at": after}
        )
    )
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": kontakt, "base_rev": rev, "edited_at": before}
    )
    assert r.status_code == 200, r.text
    rev = r.json()["workspace_rev"]
    _assert_closed_refusal(
        await client.put(
            f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [TRUPP], "base_rev": rev, "edited_at": after}
        )
    )
    r = await client.put(
        f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [TRUPP], "base_rev": rev, "edited_at": before}
    )
    assert r.status_code == 200, r.text


async def test_a_row_the_verlauf_already_holds_is_still_the_idempotent_success(client, editor):
    """A retry whose answer was lost, arriving after the close: the row is in the record — the
    answer is the success it always was, not a refusal that would park a row the Verlauf has."""
    await _login(client, editor)
    inc = await _incident(client)
    assert (await client.post(f"/api/incidents/{inc}/journal", json={"entries": [KONTAKT_ROW]})).status_code == 201
    ev = {"client_id": "ev-1", "op_type": "atemschutz.contact", "payload": {"id": "tr1"}}
    assert (await client.post(f"/api/incidents/{inc}/events", json={"events": [ev]})).status_code == 201
    await _close(client, inc)
    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": [KONTAKT_ROW]})
    assert r.status_code == 201 and r.json()["entries"] == []
    assert (await client.post(f"/api/incidents/{inc}/events", json={"events": [ev]})).status_code == 201


async def test_a_conflict_row_is_record_keeping_closed_or_not(client, editor):
    await _login(client, editor)
    inc, _ = await _seeded(client)
    row = {
        "id": "tc-tr1-1",
        "t": "15:00",
        "icon": "warn",
        "text": "Trupp 1 – gleichzeitig geändert",
        "kind": "team",
        "conflict": {"op": "resolved", "sig": "s1", "choice": 0},
    }
    r = await client.post(f"/api/incidents/{inc}/journal", json={"entries": [row]})
    assert r.status_code == 201, r.text


async def test_a_view_change_beside_a_rapport_edit_is_not_refused(client, editor):
    """Which plan is open, the Ebenen, the saved views: a save carrying one of those beside a
    Rapport correction must not take the correction down with it."""
    await _login(client, editor)
    inc, rev = await _seeded(client)
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    view_only = {**stored, "activePlanId": "modul2", "layerState": [{"id": "hydranten", "visible": False}]}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": view_only, "base_rev": rev})
    assert r.status_code == 200, r.text
    rev = r.json()["workspace_rev"]
    mixed = {**view_only, "recent": ["VKF Feuer"], "reportMeta": {"kurzbericht": "korrigiert"}}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": mixed, "base_rev": rev})
    assert r.status_code == 200, r.text
    assert (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]["reportMeta"] == {
        "kurzbericht": "korrigiert"
    }


async def test_a_second_close_is_judged_by_itself_not_by_the_first(client, editor, db_session):
    """`closed_at` keeps the FIRST Einsatzende across «Wieder öffnen». A Kontakt made while the
    reopened Einsatz ran, delivered after it was closed again, is before THIS close — recorded."""

    from sqlalchemy import update

    from app.models import Incident

    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    # the first close was hours ago (a morning-after reopen for a late correction)
    first = await _closed_at(client, inc)
    await db_session.execute(
        update(Incident).where(Incident.id == uuid.UUID(inc)).values(closed_at=first - timedelta(hours=3))
    )
    await db_session.commit()
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    during_reopen = datetime.now(UTC).isoformat()
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    r = await client.post(
        f"/api/incidents/{inc}/journal",
        json={"entries": [{**KONTAKT_ROW, "id": "r-reopened", "at": during_reopen}]},
    )
    assert r.status_code == 201, r.text
    late = (datetime.now(UTC) + timedelta(minutes=5)).isoformat()
    _assert_closed_refusal(
        await client.post(
            f"/api/incidents/{inc}/journal", json={"entries": [{**KONTAKT_ROW, "id": "r-after", "at": late}]}
        )
    )


async def test_the_second_close_is_what_the_answers_carry(client, editor, db_session):

    from sqlalchemy import update

    from app.models import Incident

    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    first = await _closed_at(client, inc)
    # the first close was hours ago (a morning-after reopen)
    await db_session.execute(
        update(Incident).where(Incident.id == uuid.UUID(inc)).values(closed_at=first - timedelta(hours=3))
    )
    await db_session.commit()
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    r = await client.get(f"/api/incidents/{inc}/workspace?since=0")

    assert datetime.fromisoformat(r.headers["X-Incident-Closed-At"]) > first - timedelta(minutes=1)


async def test_frozen_plan_bindings_are_not_view_state(client, editor):
    await _login(client, editor)
    inc, rev = await _seeded(client)
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    rebound = {**stored, "planBindings": [{"planId": "modul2", "revision": 9}]}
    _assert_closed_refusal(
        await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": rebound, "base_rev": rev})
    )


# --- staging round 3 ------------------------------------------------------------------------------


async def test_a_reopen_clears_the_rapport_stamp_and_names_its_boundary(client, editor):
    """F3: a RUNNING Einsatz carries no «Rapport fertig»; the close stays in the record."""
    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    r = await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})
    assert r.status_code == 200
    body = r.json()
    assert body["report_done_at"] is None
    assert body["closed_at"] is not None  # the first Einsatzende — what marks the Nachträge
    rows = [e["row"] for e in (await client.get(f"/api/incidents/{inc}/journal")).json()["entries"]]
    assert [r.get("lifecycle") for r in rows if r.get("lifecycle")] == ["closed", "reopened"]
    # …and closing again says «erneut», because there was a close before
    assert (
        await client.patch(f"/api/incidents/{inc}", json={"report_done_at": "2026-09-25T13:00:00Z"})
    ).status_code == 200
    rows = [e["row"] for e in (await client.get(f"/api/incidents/{inc}/journal")).json()["entries"]]
    assert rows[-1]["text"].startswith("Rapport erneut abgeschlossen")


async def test_the_re_close_claims_a_new_version_only_when_a_new_paper_exists(client, editor):
    """UX pick B3·18: «ersetzt frühere Version» only when a Rapport was made after the last close."""

    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)

    async def reopen_and_close() -> str:
        assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
        await _close(client, inc)
        rows = [e["row"] for e in (await client.get(f"/api/incidents/{inc}/journal")).json()["entries"]]
        return [r["text"] for r in rows if r["text"].startswith("Rapport")][-1]

    # closed again over the paper of before – the row must not claim a new version
    assert await reopen_and_close() == "Rapport erneut abgeschlossen"
    # …a PDF made after that close (the client stamps reportMeta.reportMadeAt in the workspace)
    made = (datetime.now(UTC) + timedelta(minutes=1)).isoformat()
    ws = (await client.get(f"/api/incidents/{inc}/workspace")).json()
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    r = await client.put(
        f"/api/incidents/{inc}/workspace",
        json={
            "workspace": {**(ws["workspace"] or {}), "reportMeta": {"reportMadeAt": made}},
            "base_rev": ws["workspace_rev"],
        },
    )
    assert r.status_code == 200, r.text
    await _close(client, inc)
    rows = [e["row"] for e in (await client.get(f"/api/incidents/{inc}/journal")).json()["entries"]]
    assert [r["text"] for r in rows if r["text"].startswith("Rapport")][-1] == (
        "Rapport erneut abgeschlossen (ersetzt frühere Version)"
    )


async def test_the_list_carries_the_rapport_end_of_a_closed_einsatz(client, editor):
    """UX pick B3·20: «Alle Einsätze» shows the Rapport's Einsatzende, not the last close."""
    await _login(client, editor)
    inc = await _incident(client)
    r = await client.put(
        f"/api/incidents/{inc}/workspace",
        json={"workspace": {"reportMeta": {"endedAt": "2026-11-25T13:27:00.000Z"}}, "base_rev": 0},
    )
    assert r.status_code == 200, r.text
    row = next(i for i in (await client.get("/api/incidents")).json() if i["id"] == inc)
    assert row["report_ended_at"] is None  # running: the list says «seit», no end
    await _close(client, inc)
    row = next(i for i in (await client.get("/api/incidents")).json() if i["id"] == inc)
    assert row["report_ended_at"] == "2026-11-25T13:27:00.000Z"


async def test_rows_accepted_after_the_close_are_stamped_for_paper(client, editor):
    """A Kontakt from before the close that reaches the server after it: recorded in its time
    order, and marked as having come late, so the PDF prints it as a Nachtrag."""

    await _login(client, editor)
    inc = await _incident(client)
    assert (
        await client.post(f"/api/incidents/{inc}/journal", json={"entries": [{**KONTAKT_ROW, "id": "r-on-time"}]})
    ).status_code == 201
    await _close(client, inc)
    early = ((await _closed_at(client, inc)) - timedelta(minutes=1)).isoformat()
    r = await client.post(
        f"/api/incidents/{inc}/journal", json={"entries": [{**KONTAKT_ROW, "id": "r-late", "at": early}]}
    )
    assert r.status_code == 201, r.text
    rows = {e["row"]["id"]: e["row"] for e in (await client.get(f"/api/incidents/{inc}/journal")).json()["entries"]}
    assert rows["r-late"].get("receivedAfterClose") is True
    assert "receivedAfterClose" not in rows["r-on-time"]


async def test_every_close_stamps_last_closed_at_and_the_first_stays_closed_at(client, editor):
    """D2: after a reopen and a second close the Einsatzende is the SECOND close; the first
    stays in `closed_at`, which only marks the Nachträge."""

    await _login(client, editor)
    inc = await _incident(client)
    await _close(client, inc)
    first = (await client.get(f"/api/incidents/{inc}")).json()
    assert first["last_closed_at"] == first["closed_at"]
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": False})).status_code == 200
    assert (await client.patch(f"/api/incidents/{inc}", json={"is_archived": True})).status_code == 200
    second = (await client.get(f"/api/incidents/{inc}")).json()
    assert second["closed_at"] == first["closed_at"]
    assert datetime.fromisoformat(second["last_closed_at"]) > datetime.fromisoformat(first["closed_at"])
    listed = next(i for i in (await client.get("/api/incidents")).json() if i["id"] == inc)
    assert listed["last_closed_at"] == second["last_closed_at"]


PAGE = {"id": "fm1", "kind": "form", "form": {"v": 1, "at": "2026-10-10T09:00:00Z", "values": {}}}


async def test_a_newer_build_correcting_the_rapport_of_an_older_builds_einsatz_is_not_refused(client, editor):
    """Review of #338: every closed Einsatz on prod was last saved by a v2 build. A v3 device
    correcting its Rapport sends `schemaVersion: 3` — which build wrote the blob is not an
    operation in the Einsatz."""
    await _login(client, editor)
    inc, rev = await _seeded(client)
    stored = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    r = await client.put(
        f"/api/incidents/{inc}/workspace",
        json={
            "workspace": {**stored, "schemaVersion": 3, "reportMeta": {"kurzbericht": "korrigiert"}},
            "base_rev": rev,
        },
    )
    assert r.status_code == 200, r.text


async def test_a_key_without_data_is_no_operation_on_a_closed_einsatz(client, editor):
    """The web is newer than the phone apps (workspace_kinds · settle_stamp) and saves the empty
    list of its new key. A phone app leaves that key out when it corrects the Rapport."""
    await _login(client, editor)
    inc = await _incident(client)
    web = {"schemaVersion": 5, "reportMeta": {"kurzbericht": "Brand"}, "newList": []}
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": web, "base_rev": 0})
    assert r.status_code == 200, r.text
    await _close(client, inc)
    phone = {"schemaVersion": 4, "reportMeta": {"kurzbericht": "korrigiert"}}
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": phone, "base_rev": r.json()["workspace_rev"]}
    )
    assert r.status_code == 200, r.text


async def test_an_older_builds_rapport_correction_is_refused_and_the_pages_stay(client, editor):
    """…and the other way round: a v2 device never saw the Tafel pages a v3 one wrote. Until
    30.10.2026 its Rapport correction went through with the pages put back; now a save from an
    older build is refused whole (workspace_kinds · refuse_older_build — it would also drop every
    other entry and key it could not read), and nothing of the closed record changes."""
    await _login(client, editor)
    inc = await _incident(client)
    ws = {
        "schemaVersion": 3,
        "reportMeta": {"kurzbericht": "Brand"},
        "objects": [{"id": "fm1", "sheet": {"planId": "tafel", "anno": PAGE}}],
        "board": {"tafel": [PAGE]},
    }
    r = await client.put(f"/api/incidents/{inc}/workspace", json={"workspace": ws, "base_rev": 0})
    assert r.status_code == 200, r.text
    await _close(client, inc)
    old_build = {"schemaVersion": 2, "reportMeta": {"kurzbericht": "korrigiert"}, "objects": [], "board": {"tafel": []}}
    r = await client.put(
        f"/api/incidents/{inc}/workspace", json={"workspace": old_build, "base_rev": r.json()["workspace_rev"]}
    )
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "workspace_older_build"
    saved = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace"]
    assert saved["reportMeta"] == {"kurzbericht": "Brand"}
    assert [o["id"] for o in saved["objects"]] == ["fm1"]
