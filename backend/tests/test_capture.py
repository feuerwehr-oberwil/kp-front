"""Station capture surface (/api/capture/*) — the Erfassungs-Poster backend.

Contract under test:
- fail-closed: no capture secret in the DB → 403 for every capture call;
- wrong/missing token → 401;
- reachability: unarchived incidents WITHOUT a completed Rapport are listed/writable for
  alarms.captureOpenDays from their start, rapportierte ones only inside
  alarms.captureWindowHours — everything else answers 404 (no probing);
- the workspace save shares the editor path (optimistic concurrency, audit) and journal
  appends stay idempotent;
- the admin endpoints (ADMIN_SECRET session) rotate/disable the secret;
- per-IP rate limit: scripted bursts get 429 (German detail), a fast operator never does;
- every API response carries X-Server-Time (clock-skew contract with the capture frontend
  and the workspace live-follow poll).
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.api.capture import capture_get_workspace
from app.models import DeploymentConfig, Incident, Personnel

TOKEN = "poster-token-123"


@pytest.fixture
async def capture_secret(db_session):
    row = (await db_session.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    if row is None:
        row = DeploymentConfig(id=1, config_json=None)
        db_session.add(row)
    row.capture_secret = TOKEN
    await db_session.commit()
    return TOKEN


def _incident(**kw) -> Incident:
    base = {"title": "Wasser im Keller", "source": "manual", "status": "offen"}
    return Incident(**{**base, **kw})


async def test_capture_fails_closed_without_secret(client):
    r = await client.get("/api/capture/incidents")
    assert r.status_code == 403


async def test_capture_rejects_wrong_token(client, capture_secret):
    r = await client.get("/api/capture/incidents?t=nope")
    assert r.status_code == 401
    r = await client.get("/api/capture/incidents", headers={"X-Capture-Token": "nope"})
    assert r.status_code == 401


async def test_capture_lists_backlog_and_windowed_incidents(client, capture_secret, db_session):
    now = datetime.now(UTC)
    fresh = _incident(started_at=now - timedelta(hours=1))
    # old but no Rapport yet → still listed (the open backlog, inside alarms.captureOpenDays)
    backlog = _incident(title="Alt ohne Rapport", started_at=now - timedelta(hours=40))
    reported_old = _incident(
        title="Alt rapportiert",
        started_at=now - timedelta(hours=40),
        report_done_at=now - timedelta(hours=30),
    )
    archived = _incident(title="Archiviert", started_at=now - timedelta(hours=1), is_archived=True)
    db_session.add_all([fresh, backlog, reported_old, archived])
    await db_session.commit()

    r = await client.get(f"/api/capture/incidents?t={TOKEN}")
    assert r.status_code == 200
    titles = [i["title"] for i in r.json()]
    assert titles == ["Wasser im Keller", "Alt ohne Rapport"]

    # rapportiert + out of window is not reachable for reads or writes either
    r = await client.get(f"/api/capture/incidents/{reported_old.id}/workspace?t={TOKEN}")
    assert r.status_code == 404
    # …but the unreported backlog incident is
    r = await client.get(f"/api/capture/incidents/{backlog.id}/workspace?t={TOKEN}")
    assert r.status_code == 200


async def _set_open_days(db_session, days: int) -> None:
    row = await db_session.get(DeploymentConfig, 1)
    row.config_json = {"alarms": {"captureOpenDays": days}}
    await db_session.commit()


async def test_an_unfinished_einsatz_leaves_the_poster_after_14_days(client, capture_secret, db_session):
    """Counted from the START of the Einsatz. It leaves the poster only: the record stays whole."""
    now = datetime.now(UTC)
    inside = _incident(title="Noch drin", started_at=now - timedelta(days=13, hours=23))
    ws = {"attendance": {"p1": {"status": "present", "displayNameSnapshot": "Meier"}}}
    outside = _incident(title="Zu alt", started_at=now - timedelta(days=14, hours=1), map_workspace_json=ws)
    db_session.add_all([inside, outside])
    await db_session.commit()

    r = await client.get(f"/api/capture/incidents?t={TOKEN}")
    assert [i["title"] for i in r.json()] == ["Noch drin"]
    assert (await client.get(f"/api/capture/incidents/{inside.id}/workspace?t={TOKEN}")).status_code == 200

    refused = [
        await client.get(f"/api/capture/incidents/{outside.id}/workspace?t={TOKEN}"),
        await client.get(f"/api/capture/incidents/{outside.id}/journal?t={TOKEN}"),
        await client.put(
            f"/api/capture/incidents/{outside.id}/workspace?t={TOKEN}",
            json={"workspace": {"attendance": {}}, "base_rev": 0},
        ),
    ]
    assert [r.status_code for r in refused] == [404, 404, 404]
    # why, and what to do next – and the same words for an Einsatz that never existed
    unknown = await client.get(f"/api/capture/incidents/{uuid.uuid4()}/workspace?t={TOKEN}")
    assert {r.json()["detail"] for r in [*refused, unknown]} == {refused[0].json()["detail"]}
    assert "14 Tage" in unknown.json()["detail"] and "KP-Tablet" in unknown.json()["detail"]
    await db_session.refresh(outside)
    assert outside.map_workspace_json == ws and outside.is_archived is False


async def test_the_station_sets_how_long_an_unfinished_einsatz_stays(client, capture_secret, db_session):
    now = datetime.now(UTC)
    old = _incident(title="Zwanzig Tage", started_at=now - timedelta(days=20))
    # finished ones keep their own clock, however long the open ones stay
    done = _incident(title="Fertig", started_at=now - timedelta(hours=13), report_done_at=now)
    db_session.add_all([old, done])
    await db_session.commit()

    await _set_open_days(db_session, 30)
    assert [i["title"] for i in (await client.get(f"/api/capture/incidents?t={TOKEN}")).json()] == ["Zwanzig Tage"]
    # the page says the number too, so it reads it with its other config parts
    assert (await client.get(f"/api/capture/config?t={TOKEN}")).json()["alarms"]["captureOpenDays"] == 30
    await _set_open_days(db_session, 3)
    assert (await client.get(f"/api/capture/incidents?t={TOKEN}")).json() == []


async def test_capture_workspace_roundtrip_and_conflict(client, capture_secret, db_session):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    r = await client.get(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}")
    assert r.status_code == 200
    assert r.json() == {"workspace": None, "workspace_rev": 0}

    ws = {"attendance": {"p1": {"status": "present", "displayNameSnapshot": "Meier"}}}
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": ws, "base_rev": 0})
    assert r.status_code == 200
    assert r.json()["workspace_rev"] == 1

    # stale base_rev → 409 exactly like the editor endpoint
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": ws, "base_rev": 0})
    assert r.status_code == 409


async def test_attendance_receipt_tracks_the_write_even_after_an_identical_replacement(
    client, capture_secret, db_session
):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    url = f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}"
    person = {"status": "present", "displayNameSnapshot": "Meier", "ort": "station"}
    arrival = {"X-Capture-Op": "qr1797890000000-01abc"}
    removal = {"X-Capture-Op": "qr1797890000000-02xyz"}

    async def write(rev, attendance, headers=None):
        response = await client.put(
            url, json={"workspace": {"attendance": attendance}, "base_rev": rev}, headers=headers
        )
        assert response.status_code == 200

    async def check(headers):
        return (await client.get(url, headers=headers)).json()["receipt"]

    assert await check(arrival) == "missing"
    await write(0, {"p1": person}, arrival)
    await write(1, {"p1": person, "p2": person})
    assert await check(arrival) == "current"
    # The request already loaded revision 2 when another poster committed revision 3.
    snapshot = Incident(id=inc.id, workspace_rev=2, map_workspace_json={"attendance": {"p1": person, "p2": person}})
    await write(2, {"p2": person}, removal)
    response = await capture_get_workspace(snapshot, db_session, arrival["X-Capture-Op"])
    assert response.workspace_rev == 2 and response.receipt == "current"
    assert await check(arrival) == "superseded"
    assert await check(removal) == "current"  # the PUT reply could have been lost
    await write(3, {"p1": person, "p2": person})
    assert await check(arrival) == "superseded"
    assert await check(removal) == "superseded"
    assert set((await client.get(url)).json()) == {"workspace", "workspace_rev"}


async def test_only_workspace_writes_can_supersede_a_capture_receipt(client, capture_secret, db_session, editor):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    url = f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}"
    op = {"X-Capture-Op": "qr1797890000000-01abc"}
    ws = {"attendance": {"p1": {"status": "present"}}}
    assert (await client.put(url, json={"workspace": ws, "base_rev": 0}, headers=op)).status_code == 200
    await _login(client, editor)
    event = {"op_type": "workspace.save", "payload": {"rev": 2, "attendanceChanges": ["person:p1"]}}
    submitted = await client.post(f"/api/incidents/{inc.id}/events", json={"events": [event]})
    assert submitted.status_code == 201
    # An actual, unrelated editor save advances the revision and triggers the receipt scan.
    edit = f"/api/incidents/{inc.id}/workspace"
    assert (await client.put(edit, json={"workspace": {**ws, "mittel": []}, "base_rev": 1})).status_code == 200
    assert (await client.get(url, headers=op)).json()["receipt"] == "current"
    assert (await client.put(edit, json={"workspace": {"attendance": {}}, "base_rev": 2})).status_code == 200
    assert (await client.get(url, headers=op)).json()["receipt"] == "superseded"


async def test_capture_roster_and_journal(client, capture_secret, db_session):
    db_session.add(Personnel(display_name="Meier Anna", is_active=True))
    db_session.add(Personnel(display_name="Inaktiv Ute", is_active=False))
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    r = await client.get(f"/api/capture/roster?t={TOKEN}")
    assert r.status_code == 200
    assert [p["display_name"] for p in r.json()] == ["Meier Anna"]

    row = {"id": "j1", "t": "12:00", "at": "2026-07-08T12:00:00Z", "icon": "note", "text": "Keller ausgepumpt"}
    r = await client.post(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}", json={"entries": [row]})
    assert r.status_code == 201
    assert r.json()["latest_seq"] == 1
    # idempotent replay: same client id is skipped silently
    r = await client.post(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}", json={"entries": [row]})
    assert r.status_code == 201
    assert r.json()["latest_seq"] == 1

    # read-back (the capture Rapport-PDF's Verlauf source)
    r = await client.get(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}")
    assert r.status_code == 200
    assert r.json()["latest_seq"] == 1
    assert r.json()["entries"][0]["row"]["text"] == "Keller ausgepumpt"

    # audit-chain verify through the poster token (real Prüfnachweis on the QR PDF)
    r = await client.get(f"/api/capture/incidents/{inc.id}/verify?t={TOKEN}")
    assert r.status_code == 200
    assert r.json()["intact"] is True
    r = await client.get(f"/api/capture/incidents/{inc.id}/verify?t=nope")
    assert r.status_code == 401


async def _fu_row(db_session, inc) -> None:
    """A Verlauf row the KP wrote — what the poster must not be able to touch."""
    from app.api.journal import append_rows

    await append_rows(db_session, inc.id, [{"id": "fu1", "t": "12:00", "at": "2026-07-08T12:00:00Z", "text": "FU"}])
    await db_session.commit()


@pytest.mark.parametrize(
    "rows",
    [
        [{"id": "p-1", "patchOf": "fu1", "retracted": True}],
        [{"id": "p-1", "patchOf": "fu1", "textEdit": "umgeschrieben"}],
        # a replay of the KP row's id is skipped, so its patch would land on the KP's row
        [{"id": "fu1", "text": "x"}, {"id": "p-1", "patchOf": "fu1", "retracted": True}],
        [{"id": "p-1", "kind": "team", "text": "Trupp 1"}],
    ],
)
async def test_capture_journal_touches_only_its_own_lines(client, capture_secret, db_session, rows):
    """RBAC audit S2: a `patchOf` row is folded onto its target on every device and in the
    Rapport, so the poster may correct its own lines and nobody else's; a `kind` would make the
    line Atemschutz-Tafel or Karte."""
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    await _fu_row(db_session, inc)
    entries = [{"t": "", "at": "2026-07-08T12:05:00Z", "icon": "", "text": "", **r} for r in rows]
    r = await client.post(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}", json={"entries": entries})
    assert r.status_code == 403, r.text
    stored = (await client.get(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}")).json()["entries"]
    assert [e["row"]["id"] for e in stored] == ["fu1"]


async def test_capture_journal_stamps_its_rows_and_corrects_its_own(client, capture_secret, db_session):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    url = f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}"
    row = {
        "id": "q1",
        "t": "12:00",
        "at": "2026-07-08T12:00:00Z",
        "icon": "user",
        "text": "x",
        "via": "atemschutz-link",
    }
    r = await client.post(url, json={"entries": [row]})
    assert r.status_code == 201, r.text
    assert r.json()["entries"][0]["row"]["via"] == "capture"  # the server's stamp, not the claim
    fix = {"id": "q2", "t": "", "at": "2026-07-08T12:01:00Z", "icon": "", "text": "", "patchOf": "q1", "textEdit": "y"}
    assert (await client.post(url, json={"entries": [fix]})).status_code == 201


async def test_admin_rotate_and_disable(client, admin_login, db_session):
    await admin_login(client)
    r = await client.post("/api/capture/secret/rotate")
    assert r.status_code == 200
    token = r.json()["token"]
    assert token and r.json()["configured"] is True

    # the new token works, the surface is live
    lr = await client.get(f"/api/capture/incidents?t={token}")
    assert lr.status_code == 200

    r = await client.delete("/api/capture/secret")
    assert r.status_code == 200
    lr = await client.get(f"/api/capture/incidents?t={token}")
    assert lr.status_code == 403  # fail-closed again


async def test_admin_endpoints_require_admin(client, capture_secret):
    r = await client.get("/api/capture/secret")
    assert r.status_code in (401, 403)
    r = await client.post("/api/capture/secret/rotate")
    assert r.status_code in (401, 403)


# --- cross-visibility (editor-opened latch ↔ capture usage counters) --------------------


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def test_editor_latch_set_once_and_not_by_capture(client, capture_secret, db_session, editor, viewer):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    # capture reads/writes never latch — the latch means "the KP tablet has it"
    r = await client.get(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}")
    assert r.status_code == 200
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": {}, "base_rev": 0})
    assert r.status_code == 200
    r = await client.get(f"/api/capture/incidents/{inc.id}/status?t={TOKEN}")
    assert r.status_code == 200
    assert r.json() == {"kp_active": False}

    # a viewer (EL-Ansicht) reading the workspace doesn't latch either
    await _login(client, viewer)
    r = await client.get(f"/api/incidents/{inc.id}/workspace")
    assert r.status_code == 200
    await db_session.refresh(inc)
    assert inc.editor_opened_at is None

    # the first EDITOR read latches …
    await _login(client, editor)
    r = await client.get(f"/api/incidents/{inc.id}/workspace")
    assert r.status_code == 200
    await db_session.refresh(inc)
    first = inc.editor_opened_at
    assert first is not None
    r = await client.get(f"/api/capture/incidents/{inc.id}/status?t={TOKEN}")
    assert r.json() == {"kp_active": True}

    # … and stays latched (set ONCE — a later read/write never advances it)
    r = await client.get(f"/api/incidents/{inc.id}/workspace")
    assert r.status_code == 200
    r = await client.put(f"/api/incidents/{inc.id}/workspace", json={"workspace": {}, "base_rev": 1})
    assert r.status_code == 200
    await db_session.refresh(inc)
    assert inc.editor_opened_at == first


async def test_capture_status_requires_token(client, capture_secret, db_session):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    r = await client.get(f"/api/capture/incidents/{inc.id}/status?t=nope")
    assert r.status_code == 401


async def test_capture_writes_bump_count_and_timestamp(client, capture_secret, db_session):
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    assert inc.capture_writes == 0 and inc.capture_last_at is None

    # accepted workspace PUTs count …
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": {}, "base_rev": 0})
    assert r.status_code == 200
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": {}, "base_rev": 1})
    assert r.status_code == 200
    await db_session.refresh(inc)
    assert inc.capture_writes == 2
    assert inc.capture_last_at is not None
    last = inc.capture_last_at

    # … a rejected save (stale base_rev → 409) does not
    r = await client.put(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}", json={"workspace": {}, "base_rev": 0})
    assert r.status_code == 409
    await db_session.refresh(inc)
    assert inc.capture_writes == 2 and inc.capture_last_at == last

    # journal appends count once; the idempotent replay (nothing appended) doesn't
    row = {"id": "j1", "t": "12:00", "at": "2026-07-18T12:00:00Z", "icon": "note", "text": "QR-Notiz"}
    r = await client.post(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}", json={"entries": [row]})
    assert r.status_code == 201
    r = await client.post(f"/api/capture/incidents/{inc.id}/journal?t={TOKEN}", json={"entries": [row]})
    assert r.status_code == 201
    await db_session.refresh(inc)
    assert inc.capture_writes == 3

    # the counters ride the capture incident listing (IncidentMeta) for the tablet views
    r = await client.get(f"/api/capture/incidents?t={TOKEN}")
    meta = next(i for i in r.json() if i["id"] == str(inc.id))
    assert meta["capture_writes"] == 3
    assert meta["capture_last_at"] is not None
    assert meta["editor_opened_at"] is None


# --- rate limiting (per client IP, token bucket) ----------------------------------------


async def test_capture_rate_limit_trips_after_burst(client, capture_secret, monkeypatch):
    """Scripted hammering gets a 429 with a German JSON detail once the burst is drained.
    Shrunk bucket so the test doesn't fire 120 requests; sizing itself is unit-tested below."""
    from app.auth.capture_limiter import capture_limiter
    from app.config import settings

    monkeypatch.setattr(settings, "capture_rate_burst", 5)
    monkeypatch.setattr(settings, "capture_rate_per_minute", 60)
    capture_limiter.reset()
    try:
        for _ in range(5):
            r = await client.get(f"/api/capture/incidents?t={TOKEN}")
            assert r.status_code == 200
        r = await client.get(f"/api/capture/incidents?t={TOKEN}")
        assert r.status_code == 429
        assert r.json() == {"detail": "Zu viele Anfragen — bitte kurz warten."}
        assert int(r.headers["Retry-After"]) >= 1
    finally:
        capture_limiter.reset()


async def test_capture_fast_operator_not_throttled(client, capture_secret, db_session):
    """A legit rapid-fire sequence (a whole attendance tick-off worth of saves, fired
    back-to-back) stays far under the default burst — nothing throttles."""
    from app.auth.capture_limiter import capture_limiter

    capture_limiter.reset()
    db_session.add(Personnel(display_name="Meier Anna", is_active=True))
    await db_session.commit()
    for _ in range(40):
        r = await client.get(f"/api/capture/roster?t={TOKEN}")
        assert r.status_code == 200


def test_capture_limiter_default_sizing(monkeypatch):
    """The explicit sizing requirement: a fast operator sustaining 3 taps/s for a full
    minute (humanly extreme) never trips the DEFAULT bucket; an instant script flood does."""
    from app.auth import capture_limiter as mod

    lim = mod.CaptureLimiter()
    now = [0.0]
    monkeypatch.setattr(mod.time, "monotonic", lambda: now[0])
    for i in range(180):  # 3 req/s for 60 s
        now[0] = i / 3
        assert lim.check("203.0.113.7") == 0
    blocked = sum(1 for _ in range(300) if lim.check("203.0.113.7"))
    assert blocked > 0
    # …and another IP is unaffected (the bucket is per client)
    assert lim.check("198.51.100.1") == 0


# --- X-Server-Time (clock-skew contract with the capture frontend) ----------------------


async def test_capture_responses_carry_server_time(client, capture_secret):
    r = await client.get(f"/api/capture/incidents?t={TOKEN}")
    assert r.status_code == 200
    parsed = datetime.fromisoformat(r.headers["X-Server-Time"])
    assert parsed.tzinfo is not None
    assert abs((datetime.now(UTC) - parsed).total_seconds()) < 60
    # present on error responses too, so the skew check works even before token auth
    r = await client.get("/api/capture/incidents?t=nope")
    assert r.status_code == 401
    assert "X-Server-Time" in r.headers
    # every /api/* response carries it now — the workspace live-follow poll is the second
    # consumer (frontend api/workspace · onWorkspaceServerTime), and like capture it must
    # see the clock even on an error answer
    r = await client.get("/api/incidents")
    assert "X-Server-Time" in r.headers
    # …but not outside the API surface
    r = await client.get("/health")
    assert "X-Server-Time" not in r.headers


# --- workspace scoping: the poster token is not an editor session ----------------------
#
# ALARM-INTEGRATIONS.md promises the capture surface reaches "attendance/material/journal/
# Einsatzende – no map, no admin, no history". It used to hand out and overwrite the entire
# map_workspace_json, so the promise was false in both directions. These pin the fix.

_MAP_KEYS = {
    "entities": [{"id": "e1", "kind": "symbol"}],
    "drawings": [{"id": "d1", "points": [[0, 0], [1, 1]]}],
    "board": {"doc1": [{"id": "a1"}]},
    "building": {"floors": 3},
    "trupps": [{"id": "t1", "name": "AT 1"}],
    "timeline": [{"id": "tl1", "text": "Angriff eingeleitet"}],
    "settings": {"grid": True},
}


async def test_capture_get_never_returns_the_tactical_map(client, capture_secret, db_session):
    """A poster scan must not be a way to read the Lagekarte off the board."""
    inc = _incident(map_workspace_json={**_MAP_KEYS, "attendance": {"p1": {"status": "present"}}})
    db_session.add(inc)
    await db_session.commit()

    r = await client.get(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}")
    assert r.status_code == 200
    returned = r.json()["workspace"]

    assert set(returned) <= {"attendance", "mittel", "reportMeta"}
    for hidden in _MAP_KEYS:
        assert hidden not in returned, f"capture leaked '{hidden}'"
    assert returned["attendance"] == {"p1": {"status": "present"}}


async def test_capture_put_cannot_overwrite_the_tactical_map(client, capture_secret, db_session):
    """Even a save that explicitly carries map keys leaves the stored map untouched."""
    inc = _incident(map_workspace_json={**_MAP_KEYS, "attendance": {}})
    db_session.add(inc)
    await db_session.commit()
    incident_id = inc.id

    hostile = {
        "attendance": {"p1": {"status": "present"}},
        "entities": [],  # would wipe every symbol
        "drawings": [],  # would wipe every drawing
        "building": None,  # would drop the building model
        "trupps": [],  # would clear the Atemschutz teams
    }
    r = await client.put(
        f"/api/capture/incidents/{incident_id}/workspace?t={TOKEN}",
        json={"workspace": hostile, "base_rev": 0},
    )
    assert r.status_code == 200

    db_session.expire_all()
    stored = (await db_session.execute(select(Incident).where(Incident.id == incident_id))).scalar_one()
    for key, original in _MAP_KEYS.items():
        assert stored.map_workspace_json[key] == original, f"capture write clobbered '{key}'"
    # ...while the part it IS allowed to write did land.
    assert stored.map_workspace_json["attendance"] == {"p1": {"status": "present"}}


async def test_capture_put_preserves_unsent_capture_keys(client, capture_secret, db_session):
    """Absent means "no change" — the form only sends back sections it loaded."""
    inc = _incident(map_workspace_json={"attendance": {"p1": {"status": "present"}}, "mittel": [{"id": "m1"}]})
    db_session.add(inc)
    await db_session.commit()
    incident_id = inc.id

    r = await client.put(
        f"/api/capture/incidents/{incident_id}/workspace?t={TOKEN}",
        json={"workspace": {"mittel": [{"id": "m1"}, {"id": "m2"}]}, "base_rev": 0},
    )
    assert r.status_code == 200

    db_session.expire_all()
    stored = (await db_session.execute(select(Incident).where(Incident.id == incident_id))).scalar_one()
    assert stored.map_workspace_json["attendance"] == {"p1": {"status": "present"}}
    assert len(stored.map_workspace_json["mittel"]) == 2


async def test_capture_uploads_a_beilage_photo_but_refuses_audio(client, capture_secret, db_session):
    """The poster may add a Rapport-Beilage (photo) to an incident it can reach — that is report
    paperwork, which is what the poster is for. It may NOT upload anything else: audio would be a
    recording of people, and the clipboard by the door is not for that."""
    import io as _io

    from PIL import Image as _Image

    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    buf = _io.BytesIO()
    _Image.new("RGB", (40, 30), (200, 210, 220)).save(buf, "PNG")
    r = await client.post(
        f"/api/capture/incidents/{inc.id}/media?t={TOKEN}",
        files={"file": ("beilage.png", buf.getvalue(), "image/png")},
    )
    assert r.status_code == 201, r.text
    assert r.json()["url"].startswith("/api/media/")
    assert r.json()["kind"] == "photo"

    bad = await client.post(
        f"/api/capture/incidents/{inc.id}/media?t={TOKEN}",
        files={"file": ("memo.m4a", b"\x00\x00\x00\x18ftypM4A ", "audio/mp4")},
    )
    assert bad.status_code == 415

    anon = await client.post(
        f"/api/capture/incidents/{inc.id}/media",
        files={"file": ("beilage.png", buf.getvalue(), "image/png")},
    )
    assert anon.status_code in (401, 403)


async def test_capture_upload_stores_a_repeated_photo_once(client, capture_secret, db_session):
    """The poster sends a photo again when its first answer got lost."""
    import io as _io

    from PIL import Image as _Image

    inc = _incident()
    db_session.add(inc)
    await db_session.commit()
    buf = _io.BytesIO()
    _Image.new("RGB", (40, 30), (200, 210, 220)).save(buf, "PNG")

    async def send():
        r = await client.post(
            f"/api/capture/incidents/{inc.id}/media?t={TOKEN}",
            files={"file": ("beilage.png", buf.getvalue(), "image/png")},
            data={"upload_id": "mq-1"},
        )
        assert r.status_code == 201, r.text
        return r.json()["id"]

    assert await send() == await send()


async def test_capture_upload_checks_magic_bytes(client, capture_secret, db_session):
    """Same rule as the editor route (api/media): a body merely LABELLED image/png must not be
    stored under that trusted label — this is the one upload path a poster token holds."""
    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    r = await client.post(
        f"/api/capture/incidents/{inc.id}/media?t={TOKEN}",
        files={"file": ("fake.png", b"<html>not a png</html>", "image/png")},
    )
    assert r.status_code == 415
    assert "Dateiinhalt" in r.json()["detail"]


async def test_capture_upload_refuses_a_crafted_huge_png(client, capture_secret, db_session):
    """The poster link is the one upload path outside a login: a 640 kB PNG of 13000 × 13000 px
    must not be stored for every device's Verlauf to decode (app/image_safety)."""
    from app.models import Media
    from tests.image_fixtures import blank_png

    inc = _incident()
    db_session.add(inc)
    await db_session.commit()

    r = await client.post(
        f"/api/capture/incidents/{inc.id}/media?t={TOKEN}",
        files={"file": ("b.png", blank_png(13000, 13000), "image/png")},
    )
    assert r.status_code == 413
    stored = (await db_session.execute(select(Media).where(Media.incident_id == inc.id))).scalars().all()
    assert stored == []


async def test_capture_serves_only_the_rapport_photos_of_a_reachable_incident(client, capture_secret, db_session):
    from app import storage
    from app.models import Media

    now = datetime.now(UTC)
    inc, other = _incident(started_at=now), _incident(started_at=now)
    db_session.add_all([inc, other])
    await db_session.flush()

    def media(incident_id, kind="photo"):
        key = storage.new_key("media", ".png")
        storage.put_bytes(key, b"bytes")
        return Media(incident_id=incident_id, kind=kind, storage_key=key, content_type="image/png")

    beilage, verlauf, audio, foreign = media(inc.id), media(inc.id), media(inc.id, "audio"), media(other.id)
    db_session.add_all([beilage, verlauf, audio, foreign])
    await db_session.flush()
    # the list is the poster's to write, so a foreign photo or a recording in it must not open
    inc.map_workspace_json = {
        "attachments": [{"id": f"a{i}", "url": f"/api/media/{m.id}"} for i, m in enumerate([beilage, audio, foreign])]
    }
    await db_session.commit()

    async def read(m, token=TOKEN):
        return await client.get(f"/api/capture/incidents/{inc.id}/media/{m.id}", headers={"X-Capture-Token": token})

    ok = await read(beilage)
    assert (ok.status_code, ok.content, ok.headers["content-type"]) == (200, b"bytes", "image/png")
    assert ok.headers["cache-control"] == "private, no-store"
    assert [(await read(m)).status_code for m in (verlauf, audio, foreign)] == [404, 404, 404]
    assert (await read(beilage, "nope")).status_code == 401

    inc.is_archived = True
    await db_session.commit()
    assert (await read(beilage)).status_code == 404


async def test_capture_workspace_carries_beilagen(client, capture_secret, db_session):
    """`attachments` is one of the capture keys, so a Beilage recorded at the poster is visible
    to the poster on the next read — and everything outside the key set still stays invisible."""
    inc = _incident(
        map_workspace_json={"entities": [{"id": "e1"}], "attachments": [{"id": "a1", "url": "/api/media/1"}]}
    )
    db_session.add(inc)
    await db_session.commit()

    r = await client.get(f"/api/capture/incidents/{inc.id}/workspace?t={TOKEN}")
    assert r.status_code == 200
    ws = r.json()["workspace"]
    assert ws["attachments"] == [{"id": "a1", "url": "/api/media/1"}]
    assert "entities" not in ws  # the tactical picture is still none of the poster's business


async def test_capture_roster_follows_the_station_name_order(client, capture_secret, db_session):
    """The poster's roster is read next to the tablet's — same spelling, same sort, or the two
    lists disagree about who is already ticked off."""
    row = (await db_session.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one()
    row.config_json = {"roster": {"nameOrder": "first-last"}}
    db_session.add_all(
        [
            Personnel(display_name="Müller Hans", first_name="Hans", last_name="Müller", is_active=True),
            Personnel(display_name="Ärni Zoe", first_name="Zoe", last_name="Ärni", is_active=True),
            Personnel(display_name="Von Arx Beat", is_active=True),  # hand entry, no split
        ]
    )
    await db_session.commit()

    r = await client.get("/api/capture/roster", headers={"X-Capture-Token": TOKEN})
    assert r.status_code == 200, r.text
    assert [p["display_name"] for p in r.json()] == ["Hans Müller", "Von Arx Beat", "Zoe Ärni"]
