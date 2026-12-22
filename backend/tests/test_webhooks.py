"""Outbound incident webhooks (alarms.webhooks) — payload shape + scheduling contract.

Two events share the delivery layer: `incident.created` and `alarm.attached`.

Delivery itself is fire-and-forget httpx; most tests above patch `_deliver` out entirely
(scheduling is what they're proving). The tests below patch one layer deeper — a
MockTransport-backed AsyncClient (same technique as test_weather.py) — to exercise
`_deliver`'s own retry/backoff/give-up logic, and the `notify_incident_created` guard that
keeps a broken config lookup from ever reaching alarm intake."""

import asyncio
import logging
from datetime import UTC, datetime

import httpx
import pytest
from sqlalchemy import select

from app import alarms, webhooks
from app.config import settings
from app.models import DeploymentConfig, DiveraEmergency, Incident


@pytest.fixture
def capture_deliveries(monkeypatch):
    calls: list[tuple[str, dict]] = []

    async def fake_deliver(url: str, payload: dict) -> None:
        calls.append((url, payload))

    # patch the coroutine the create_task call wraps — tasks run on the same loop, so a
    # flush of pending tasks is enough for assertions
    monkeypatch.setattr(webhooks, "_deliver", fake_deliver)
    return calls


async def _set_webhooks(db, urls, public_url=None, monkeypatch=None, capture_secret=None):
    row = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    if row is None:
        row = DeploymentConfig(id=1)
        db.add(row)
    row.config_json = {**(row.config_json or {}), "alarms": {"webhooks": urls}}
    if capture_secret is not None:
        row.capture_secret = capture_secret
    await db.commit()
    if public_url is not None and monkeypatch is not None:
        monkeypatch.setattr(settings, "public_url", public_url)


def test_payload_includes_capture_url_only_when_composable(monkeypatch):
    inc = Incident(title="Brand", source="divera", status="offen", auto_opened=True, started_at=datetime.now(UTC))
    monkeypatch.setattr(settings, "public_url", "https://front.example.org")
    p = webhooks.build_incident_payload(inc, "tok123")
    assert p["event"] == "incident.created"
    assert p["capture_url"] == "https://front.example.org/e/tok123"
    assert p["incident"]["title"] == "Brand"

    monkeypatch.setattr(settings, "public_url", "")
    assert webhooks.build_incident_payload(inc, "tok123")["capture_url"] is None
    monkeypatch.setattr(settings, "public_url", "https://front.example.org")
    assert webhooks.build_incident_payload(inc, None)["capture_url"] is None


def test_payload_carries_source_ref_so_receivers_can_match_the_alarm():
    """The upstream's own alarm id has to ride along.

    The alarm pipeline holds milestones for an alarm that kp-front hasn't opened yet; this
    event is its signal to deliver them NOW. `source` alone says "a Divera incident opened",
    not which one — so without source_ref the flush can only guess.
    """
    inc = Incident(
        title="Feueralarm", source="divera", source_ref="36591264", status="offen", started_at=datetime.now(UTC)
    )
    assert webhooks.build_incident_payload(inc, None)["incident"]["source_ref"] == "36591264"
    # Manually created incidents have no upstream alarm — the key is present, just null.
    manual = Incident(title="Von Hand", source="manual", status="offen", started_at=datetime.now(UTC))
    assert webhooks.build_incident_payload(manual, None)["incident"]["source_ref"] is None


async def test_generic_intake_schedules_webhooks(client, db_session, monkeypatch, capture_deliveries):
    import asyncio

    monkeypatch.setattr(settings, "alarm_webhook_secret", "s3cret")
    await _set_webhooks(
        db_session,
        ["https://hook.example.org/a", "ftp://nope.example.org"],
        public_url="https://front.example.org",
        monkeypatch=monkeypatch,
        capture_secret="tok",
    )
    r = await client.post(
        "/api/alarms?secret=s3cret",
        json={"source": "leitstelle", "source_id": "X-1", "title": "Brand Dachstock"},
    )
    assert r.status_code == 201
    await asyncio.sleep(0)  # let the scheduled task run (patched to a no-op recorder)
    assert len(capture_deliveries) == 1  # ftp:// dropped
    url, payload = capture_deliveries[0]
    assert url == "https://hook.example.org/a"
    assert payload["incident"]["source"] == "leitstelle"
    assert payload["capture_url"] == "https://front.example.org/e/tok"


async def test_manual_create_schedules_webhooks(client, db_session, editor, monkeypatch, capture_deliveries):
    import asyncio

    await _set_webhooks(db_session, ["https://hook.example.org/b"])
    lr = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert lr.status_code == 200
    r = await client.post("/api/incidents", json={"title": "Übung", "is_exercise": True})
    assert r.status_code == 201
    await asyncio.sleep(0)
    assert [u for u, _ in capture_deliveries] == ["https://hook.example.org/b"]
    # …and the receiver can tell the drill apart (a slip printer must not print it)
    assert capture_deliveries[0][1]["incident"]["is_exercise"] is True


async def test_no_webhooks_configured_is_a_noop(client, db_session, editor, capture_deliveries):
    lr = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert lr.status_code == 200
    r = await client.post("/api/incidents", json={"title": "Still"})
    assert r.status_code == 201
    assert capture_deliveries == []


# --- alarm.attached: the second event, and the only one a manual Einsatz ever gets --------


async def _manual_incident_and_pool_alarm(db, divera_id=36123120):
    inc = Incident(
        title="Übung Atemschutz", source="manual", status="offen", is_exercise=True, started_at=datetime.now(UTC)
    )
    em = DiveraEmergency(
        divera_id=divera_id, title="Brandmeldeanlage", address="Bachweg 1", received_at=datetime.now(UTC)
    )
    db.add_all([inc, em])
    await db.commit()
    return inc, em


async def test_attach_announces_which_alarm_now_routes_here(client, db_session, editor, capture_deliveries):
    """An Übung is created by hand, so nothing ever announced it to the milestone sender.

    Attaching the alarm is what makes its times belong here — and until this event existed,
    they only arrived on the sender's next retry tick, minutes after the operator's tap.
    """
    import asyncio

    await _set_webhooks(db_session, ["https://hook.example.org/c"])
    inc, em = await _manual_incident_and_pool_alarm(db_session)
    lr = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert lr.status_code == 200

    r = await client.post(f"/api/divera/pool/{em.divera_id}/attach/{inc.id}?exercise=true")
    assert r.status_code == 200
    await asyncio.sleep(0)

    assert len(capture_deliveries) == 1
    url, payload = capture_deliveries[0]
    assert url == "https://hook.example.org/c"
    assert payload["event"] == "alarm.attached"
    # the ATTACHED alarm's id, not the incident's own provenance — that stays "manual"
    assert payload["alarm"] == {"source": "divera", "source_ref": str(em.divera_id)}
    assert payload["incident"]["id"] == str(inc.id)
    assert payload["incident"]["source"] == "manual"
    # …and that the Einsatz it now routes to is an Übung, like incident.created says
    assert payload["incident"]["is_exercise"] is True


async def test_a_refused_attach_announces_nothing(client, db_session, editor, capture_deliveries):
    """Telling a sender to route times at an attach that did not happen is worse than silence."""
    import asyncio

    await _set_webhooks(db_session, ["https://hook.example.org/c"])
    inc, em = await _manual_incident_and_pool_alarm(db_session)
    em.is_taken = True  # already claimed elsewhere → 409
    await db_session.commit()
    lr = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert lr.status_code == 200

    r = await client.post(f"/api/divera/pool/{em.divera_id}/attach/{inc.id}?exercise=true")
    assert r.status_code == 409
    await asyncio.sleep(0)
    assert capture_deliveries == []


# --- _deliver: retry/backoff/give-up against a mocked transport --------------------------


@pytest.fixture
def patch_httpx_client(monkeypatch, session_factory):
    """Install a MockTransport-backed httpx.AsyncClient for the duration of a test — the
    same technique as test_weather.py's `patch_httpx`. `_deliver` opens a fresh
    AsyncClient per attempt, so this has to survive being applied more than once.
    The result `_deliver` records goes through the TEST session factory, never the app's engine."""
    monkeypatch.setattr(webhooks, "async_session_maker", session_factory)

    def _install(handler):
        transport = httpx.MockTransport(handler)
        orig_init = httpx.AsyncClient.__init__

        def patched_init(self, *args, **kwargs):
            kwargs["transport"] = transport
            orig_init(self, *args, **kwargs)

        monkeypatch.setattr(httpx.AsyncClient, "__init__", patched_init)

    return _install


async def test_deliver_succeeds_on_first_attempt(patch_httpx_client):
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(200)

    patch_httpx_client(handler)
    await webhooks._deliver("https://hook.example.org/x", {"event": "incident.created"})
    assert calls == ["https://hook.example.org/x"]  # no retry once the receiver answers 2xx


async def test_deliver_retries_a_bad_status_then_succeeds(patch_httpx_client, monkeypatch, caplog):
    # A real (nonzero) delay for the second slot — shrunk from 2s/8s so the retry-sleep
    # branch (`if delay: await asyncio.sleep(delay)`) is actually exercised, not skipped.
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0.01, 0.01))
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(1)
        return httpx.Response(500) if len(attempts) < 2 else httpx.Response(204)

    patch_httpx_client(handler)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        await webhooks._deliver("https://hook.example.org/x", {})
    assert len(attempts) == 2
    assert "answered 500" in caplog.text


async def test_deliver_retries_past_a_connection_error(patch_httpx_client, monkeypatch, caplog):
    """The `except Exception` branch — an unreachable receiver, not just a bad status."""
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0, 0))
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(1)
        if len(attempts) == 1:
            raise httpx.ConnectError("refused")
        return httpx.Response(200)

    patch_httpx_client(handler)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        await webhooks._deliver("https://hook.example.org/x", {})
    assert len(attempts) == 2
    assert "failed:" in caplog.text


async def test_deliver_gives_up_after_exhausting_every_retry(patch_httpx_client, monkeypatch, caplog):
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0, 0))
    attempts = []

    def handler(request: httpx.Request) -> httpx.Response:
        attempts.append(1)
        return httpx.Response(503)

    patch_httpx_client(handler)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        await webhooks._deliver("https://hook.example.org/x", {})
    assert len(attempts) == 3  # every RETRY_DELAYS_S slot spent, none left
    assert "gave up after 3 attempts" in caplog.text


# --- notify_incident_created: the config lookup itself must not break intake -------------


async def test_a_broken_config_lookup_cannot_break_intake(db_session, monkeypatch, caplog):
    """`get_alarms_config` is the first thing `notify_incident_created` awaits — if the
    config store itself is unreachable, alarm intake (the caller) must still get its normal
    201, just with zero webhooks queued. This is the outer `except Exception` guard."""

    async def boom(db):
        raise RuntimeError("config store unreachable")

    monkeypatch.setattr(alarms, "get_alarms_config", boom)
    inc = Incident(title="Brand", source="manual", status="offen", started_at=datetime.now(UTC))
    with caplog.at_level(logging.ERROR, logger="app.webhooks"):
        queued = await webhooks.notify_incident_created(db_session, inc)
    assert queued == 0
    assert "Scheduling incident webhooks failed" in caplog.text


# --- the per-receiver result the System card reads ------------------------------------------

_TOKEN_URL = "https://printer.example.org/hooks/s3cr3t-path?token=s3cr3t-query"


async def _last(db, url):
    from app import connector_state

    return (await connector_state.states(db, (webhooks.receiver_state_name(url),)))[webhooks.receiver_state_name(url)]


async def test_a_failed_delivery_is_recorded_and_a_later_success_replaces_it(
    patch_httpx_client, monkeypatch, db_session
):
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0, 0))
    status = {"code": 503}
    patch_httpx_client(lambda request: httpx.Response(status["code"]))

    await webhooks._deliver(_TOKEN_URL, {"event": "incident.created"})
    failed = await _last(db_session, _TOKEN_URL)
    assert failed["lastError"] == "HTTP 503" and failed["lastSuccess"] is None
    assert failed["counts"]["event"] == "incident.created"

    status["code"] = 204
    await webhooks._deliver(_TOKEN_URL, {"event": "alarm.attached"})
    db_session.expire_all()
    ok = await _last(db_session, _TOKEN_URL)
    assert ok["lastError"] is None and ok["lastSuccess"] is not None
    assert ok["counts"]["event"] == "alarm.attached"
    # …but the event it lost stays named (Astra hunt kp-front-17)
    assert ok["counts"]["missed"] | {"at": None} == {"at": None, "event": "incident.created", "error": "HTTP 503"}


async def test_two_receivers_keep_separate_results(patch_httpx_client, monkeypatch, db_session):
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0, 0))
    down, up = "https://down.example.org/a", "https://up.example.org/b"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "down.example.org":
            raise httpx.ConnectError("refused", request=request)
        return httpx.Response(200)

    patch_httpx_client(handler)
    await webhooks._deliver(down, {"event": "incident.created"})
    await webhooks._deliver(up, {"event": "incident.created"})
    assert (await _last(db_session, down))["lastError"] == "ConnectError"
    assert (await _last(db_session, up))["lastError"] is None


async def test_the_log_of_a_failed_delivery_names_the_host_never_the_url(patch_httpx_client, monkeypatch, caplog):
    monkeypatch.setattr(webhooks, "RETRY_DELAYS_S", (0, 0, 0))

    def handler(request: httpx.Request) -> httpx.Response:
        # httpx's own errors quote the URL; the log must not pass that on.
        raise httpx.ConnectError(f"could not reach {request.url}", request=request)

    patch_httpx_client(handler)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        await webhooks._deliver(_TOKEN_URL, {"event": "incident.created"})
    assert {record.args[0] for record in caplog.records} == {"printer.example.org"}
    assert "s3cr3t" not in caplog.text


async def test_a_failing_record_does_not_touch_the_delivery(patch_httpx_client, monkeypatch, caplog):
    """The hard rule: the result is written AFTER the delivery and never raises."""
    calls = []

    def broken_session():
        raise RuntimeError("database gone")

    monkeypatch.setattr(webhooks, "async_session_maker", broken_session)

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200)

    patch_httpx_client(handler)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        await webhooks._deliver(_TOKEN_URL, {"event": "incident.created"})
    assert len(calls) == 1
    assert [r.args for r in caplog.records if r.msg == "Could not record the webhook result for %s"] == [
        ("printer.example.org",)
    ]


async def test_two_deliveries_ending_together_leave_one_whole_result(monkeypatch, session_factory, db_session):
    """`record` writes only changed columns; without the per-receiver lock a success and a
    failure ending together left the failure's event under a cleared error."""
    from app import connector_state

    monkeypatch.setattr(webhooks, "async_session_maker", session_factory)
    await webhooks._record(_TOKEN_URL, {"event": "alarm.attached"}, ok=False, error="HTTP 503")
    real_record = connector_state.record

    async def slow_record(*args, **kwargs):
        # Hold the written-but-uncommitted row, so a second writer would read it stale.
        written = await real_record(*args, **kwargs)
        await asyncio.sleep(0.05)
        return written

    monkeypatch.setattr(connector_state, "record", slow_record)
    await asyncio.gather(
        webhooks._record(_TOKEN_URL, {"event": "alarm.attached"}, ok=True, error=None),
        webhooks._record(_TOKEN_URL, {"event": "incident.created"}, ok=False, error="HTTP 503"),
    )
    connector_state.reset_memo()
    db_session.expire_all()
    last = await _last(db_session, _TOKEN_URL)
    assert (last["counts"]["event"], last["lastError"]) in {
        ("alarm.attached", None),
        ("incident.created", "HTTP 503"),
    }


async def test_a_delivered_post_is_not_sent_again_when_recording_breaks(patch_httpx_client, monkeypatch):
    calls = []

    def broken_name(url):
        raise UnicodeEncodeError("utf-8", "x", 0, 1, "surrogate")

    monkeypatch.setattr(webhooks, "receiver_state_name", broken_name)
    patch_httpx_client(lambda request: calls.append(request) or httpx.Response(200))
    await webhooks._deliver(_TOKEN_URL, {"event": "incident.created"})
    assert len(calls) == 1


@pytest.mark.parametrize(
    ("sql_s", "close_s"),
    [
        (60, 0),  # the SQL is stuck: the deadline drops the write
        (0.1, 0.5),  # the close is slow: a session still closing keeps its slot
    ],
)
async def test_result_writes_never_hold_more_than_two_sessions(patch_httpx_client, monkeypatch, sql_s, close_s):
    """They share the pool with alarm intake: a stuck database must not let many receivers'
    writes fill it. A session counts until it has CLOSED — like SQLAlchemy's, the fake's close
    is shielded, so a cancellation does not stop it."""
    from contextlib import asynccontextmanager

    from app import connector_state

    monkeypatch.setattr(webhooks, "RECORD_DEADLINE_S", 0.2)
    sessions = {"open": 0, "most": 0}

    async def close() -> None:
        await asyncio.sleep(close_s)
        sessions["open"] -= 1

    @asynccontextmanager
    async def counting_session():
        sessions["open"] += 1
        sessions["most"] = max(sessions["most"], sessions["open"])
        try:
            yield None
        finally:
            await asyncio.shield(asyncio.ensure_future(close()))

    async def slow_record(*args, **kwargs):
        await asyncio.sleep(sql_s)

    monkeypatch.setattr(webhooks, "async_session_maker", counting_session)
    monkeypatch.setattr(connector_state, "record", slow_record)
    posts = []
    patch_httpx_client(lambda request: posts.append(request.url.host) or httpx.Response(200))

    urls = [f"https://r{i}.example.org/hook" for i in range(6)]
    await asyncio.wait_for(asyncio.gather(*(webhooks._deliver(u, {"event": "incident.created"}) for u in urls)), 5)
    assert sorted(posts) == sorted(f"r{i}.example.org" for i in range(6))  # every delivery went out
    assert sessions["most"] == 2


async def test_an_unreadable_receiver_url_is_skipped_and_logged_by_position_only(
    db_session, caplog, capture_deliveries
):
    """One URL `urlsplit` refuses must not silence the others. The log never quotes it."""
    ok = "https://ok.example.org/a"
    await _set_webhooks(db_session, [ok, "http://s3cr3t\uff03@host/x"])
    inc = Incident(title="Brand", source="manual", status="offen", started_at=datetime.now(UTC))
    db_session.add(inc)
    with caplog.at_level(logging.WARNING, logger="app.webhooks"):
        queued = await webhooks.notify_incident_created(db_session, inc)
        await db_session.commit()  # delivery starts only after COMMIT
        await asyncio.sleep(0)
    assert queued == 1
    assert [url for url, _ in capture_deliveries] == [ok]
    assert "receiver 2 has an unreadable URL" in caplog.text
    assert "s3cr3t" not in caplog.text
