"""«Braucht Aufmerksamkeit» (app/attention.py, hunt 11.12.2026, kp-front-1): one list, read by the
admin System tab and the heartbeat."""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

from app import attention, connector_state, scheduler
from app.api import diag
from app.config import settings
from app.models import Incident, IncidentArchiveDelivery, PrintJob

NOW = datetime.now(UTC)


async def _incident(db, **kw) -> Incident:
    inc = Incident(title="Brand", status="abgeschlossen", source="manual", **{"is_archived": True, **kw})
    db.add(inc)
    await db.flush()
    return inc


async def _delivery(
    db, *, state: str, attempts: int = 0, error: str | None = None, touched: datetime | None = None, **incident
) -> None:
    inc = await _incident(db, **incident)
    db.add(
        IncidentArchiveDelivery(
            destination="sp",
            incident_id=inc.id,
            state=state,
            attempts=attempts,
            last_error=error,
            remote_items={},
            updated_at=touched or NOW,
        )
    )
    await db.commit()


async def _print_job(db, *, finished: datetime, error: str = "Drucker offline") -> None:
    inc = await _incident(db)
    db.add(
        PrintJob(
            incident_id=inc.id,
            kind="report",
            filename="r.pdf",
            pdf=b"%PDF-",
            status="failed",
            error=error,
            finished_at=finished,
        )
    )
    await db.commit()


def _connector(cid: str, *, last_success: datetime | None, configured: bool = True, error: str = "401") -> dict:
    return {
        "id": cid,
        "configured": configured,
        "state": "offline",
        "detail": None,
        "lastSuccess": last_success.isoformat() if last_success else None,
        "lastError": error,
    }


async def test_a_good_day_has_nothing_on_it(db_session):
    assert await attention.attention_items(db_session, connectors=[]) == []


async def test_a_failed_archive_delivery_needs_a_person_at_once(db_session):
    await _delivery(db_session, state="failed", error="401 Unauthorized")
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.count, item.error) == ("archive", 1, "401 Unauthorized")


async def test_a_pending_delivery_counts_once_it_is_in_its_six_hour_backoff(db_session):
    await _delivery(db_session, state="pending", attempts=attention.ARCHIVE_STUCK_ATTEMPTS - 1, error="503")
    assert await attention.attention_items(db_session, connectors=[]) == []
    await _delivery(db_session, state="pending", attempts=attention.ARCHIVE_STUCK_ATTEMPTS, error="503")
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.count) == ("archive", 1)


async def test_a_pending_delivery_nobody_touched_for_six_hours_counts(db_session):
    """No credentials: the worker claims nothing, so the row never gets an error or an attempt."""
    await _delivery(db_session, state="pending", touched=NOW - timedelta(hours=1))
    assert await attention.attention_items(db_session, connectors=[]) == []
    await _delivery(db_session, state="pending", touched=NOW - timedelta(hours=7))
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.count) == ("archive", 1)


async def test_an_einsatz_reopened_or_made_an_uebung_owes_no_filing(db_session):
    await _delivery(db_session, state="failed", error="401", is_archived=False)
    await _delivery(db_session, state="failed", error="401", is_exercise=True)
    assert await attention.attention_items(db_session, connectors=[]) == []


async def test_failed_print_jobs_of_the_last_day(db_session):
    await _print_job(db_session, finished=NOW - timedelta(hours=30))
    assert await attention.attention_items(db_session, connectors=[]) == []
    await _print_job(db_session, finished=NOW - timedelta(hours=1), error="Papierstau")
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.count, item.error) == ("print", 1, "Papierstau")


async def test_a_connector_counts_after_half_an_hour_without_success_and_never_the_print_agent(db_session):
    rows = [
        _connector("divera_alarms", last_success=NOW - timedelta(hours=2)),
        _connector("traccar", last_success=NOW - timedelta(minutes=5)),  # a blip
        _connector("roster_snapshot", last_success=None, configured=False),  # not set up
        _connector("print_relay", last_success=None),  # the station PC is often off
    ]
    [item] = await attention.attention_items(db_session, connectors=rows)
    assert (item.area, item.connector, item.error) == ("connector", "divera_alarms", "401")


# Astra hunt kp-front-17: the next good delivery cleared the error, so the lost event was never listed
async def test_a_webhook_that_works_again_still_names_the_event_it_lost_for_a_day(db_session):
    def hook(state: str, missed_at: datetime | None) -> dict:
        missed = {"at": missed_at.isoformat(), "event": "incident.created", "error": "HTTP 503"} if missed_at else None
        row = _connector("outbound_webhook", last_success=NOW, error="HTTP 503") | {"state": state, "detail": "hook.ch"}
        return row | {"counts": {"event": "alarm.attached"} | ({"missed": missed} if missed else {})}

    [item] = await attention.attention_items(db_session, connectors=[hook("online", NOW - timedelta(hours=1))])
    assert (item.area, item.connector, item.detail, item.error) == (
        "webhook_missed",
        "outbound_webhook",
        "hook.ch",
        "HTTP 503",
    )
    assert attention.heartbeat_items([item]) == [item]
    assert await attention.attention_items(db_session, connectors=[hook("online", NOW - timedelta(hours=30))]) == []
    assert await attention.attention_items(db_session, connectors=[hook("online", None)]) == []


# Astra hunt kp-front-14: a Rapport the Ablage could not keep was a log line only
async def test_each_einsatz_whose_rapport_the_ablage_could_not_keep_is_counted(db_session):
    async def missed(incident_id: uuid.UUID, error: str) -> None:
        name = connector_state.report_keep_name(incident_id)
        await connector_state.record(db_session, name, ok=False, error=error, detail={"incident": str(incident_id)})
        await db_session.commit()

    await missed((await _incident(db_session)).id, "Brand: OSError")
    await missed((await _incident(db_session)).id, "Ölspur: OSError")
    await missed(uuid.uuid4(), "Gelöscht: OSError")  # a deleted Einsatz owes nothing
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.count, item.error) == ("report_keep", 2, "Ölspur: OSError")
    assert attention.heartbeat_items([item]) == [item]


async def test_client_errors_show_on_the_card_but_never_fail_the_heartbeat(db_session):
    await connector_state.record(db_session, connector_state.CLIENT_ERRORS, ok=False, error="TypeError: x is undefined")
    await db_session.commit()
    items = await attention.attention_items(db_session, connectors=[])
    assert [(i.area, i.error) for i in items] == [("client_errors", "TypeError: x is undefined")]
    assert attention.heartbeat_items(items) == []


async def test_a_reported_client_error_lands_on_the_list_once_a_minute(client, db_session, monkeypatch):
    monkeypatch.setattr(diag, "_client_error_row_at", float("-inf"))
    for message in ("TypeError: boom\n  at x", "RangeError: other"):
        r = await client.post("/api/diag/client-error", json={"kind": "error", "message": message})
        assert r.status_code == 204
    items = await attention.attention_items(db_session, connectors=[])
    # the second report, a different message, inside the minute: logged, but not written
    assert [(i.area, i.error) for i in items] == [("client_errors", "TypeError: boom")]


async def test_a_client_error_row_that_cannot_be_written_never_fails_the_report(client, monkeypatch):
    monkeypatch.setattr(diag, "_client_error_row_at", float("-inf"))

    async def _broken(*args, **kwargs):
        raise RuntimeError("database gone")

    monkeypatch.setattr(connector_state, "record", _broken)
    r = await client.post("/api/diag/client-error", json={"kind": "error", "message": "TypeError: boom"})
    assert r.status_code == 204


async def test_the_system_snapshot_carries_the_list(client, admin_login, db_session):
    await _delivery(db_session, state="failed", error="401 Unauthorized")
    await admin_login(client)
    body = (await client.get("/api/system")).json()
    assert [(i["area"], i["count"]) for i in body["attention"]] == [("archive", 1)]


def _recording_client(monkeypatch) -> list[tuple[str, str, bytes | None]]:
    sent: list[tuple[str, str, bytes | None]] = []

    class _Client:
        def __init__(self, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, url):
            sent.append(("GET", url, None))

        async def post(self, url, content=None):
            sent.append(("POST", url, content))

    monkeypatch.setattr(scheduler, "httpx", SimpleNamespace(AsyncClient=_Client))
    return sent


async def test_the_heartbeat_fails_the_monitor_with_the_list_as_its_body(
    monkeypatch, engine, session_factory, db_session
):
    await _print_job(db_session, finished=NOW - timedelta(minutes=10), error="Papierstau")
    sent = _recording_client(monkeypatch)
    monkeypatch.setattr(scheduler, "engine", engine)
    monkeypatch.setattr(scheduler, "async_session_maker", session_factory)
    monkeypatch.setattr(settings, "healthcheck_ping_url", "https://hc.example/ping/abc/?rid=7")

    await scheduler._heartbeat()

    [(method, url, body)] = sent
    assert (method, url) == ("POST", "https://hc.example/ping/abc/fail?rid=7")
    # the mail leaves the station: what and since, never the stored error text
    assert body is not None and "Drucken: 1" in body.decode() and "Papierstau" not in body.decode()


async def test_a_disk_running_full_is_one_notice_and_one_all_clear(monkeypatch, engine, session_factory):
    """Every ping while it is low goes to /fail, the next good one is the all-clear. Around the limit
    the list must not flip: each flip is a mail."""
    sent = _recording_client(monkeypatch)
    monkeypatch.setattr(scheduler, "engine", engine)
    monkeypatch.setattr(scheduler, "async_session_maker", session_factory)
    monkeypatch.setattr(settings, "healthcheck_ping_url", "https://hc.example/ping/abc")

    for free in (110, 100, 99, 105, 119, 120, 110):
        monkeypatch.setattr(attention.storage, "disk_space", lambda free=free: (1000, free))
        await scheduler._heartbeat()

    assert [method for method, _, _ in sent] == ["GET", "GET", "POST", "POST", "POST", "GET", "GET"]
    assert sent[2][2] == "Speicher für Fotos und Pläne: nur noch 9 % frei".encode()


async def test_a_disk_that_cannot_be_read_is_neither_full_nor_an_all_clear(db_session, monkeypatch):
    listed = []
    for space in (None, (100, 8), None, (100, 50), None):
        monkeypatch.setattr(attention.storage, "disk_space", lambda space=space: space)
        listed.append([item.detail for item in await attention.attention_items(db_session, connectors=[])])
    assert listed == [[], ["8"], ["8"], [], []]


def test_the_monitor_line_never_carries_an_error_text():
    item = attention.Item("connector", 1, None, "Snapshot refused: Nr. 4711 unknown", connector="roster_snapshot")
    assert item.line() == "Verbindung roster_snapshot: fehlgeschlagen"


async def test_a_stalled_attention_list_still_lets_the_success_ping_out(monkeypatch, engine, session_factory):
    async def _stalled(db, **kw):
        await asyncio.Event().wait()

    sent = _recording_client(monkeypatch)
    monkeypatch.setattr(attention, "attention_items", _stalled)
    monkeypatch.setattr(scheduler, "HEARTBEAT_ATTENTION_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(scheduler, "engine", engine)
    monkeypatch.setattr(scheduler, "async_session_maker", session_factory)
    monkeypatch.setattr(settings, "healthcheck_ping_url", "https://hc.example/ping/abc")

    await scheduler._heartbeat()

    assert sent == [("GET", "https://hc.example/ping/abc", None)]

    monkeypatch.setattr(attention.offsite_backup, "enabled", lambda: True)
    await scheduler._heartbeat()  # a backup nobody can vouch for is a failure
    assert sent[1:] == [("POST", "https://hc.example/ping/abc/fail", b"Externe Sicherung: Stand nicht lesbar")]
