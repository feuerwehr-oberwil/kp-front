"""Outbound incident webhooks — the OSS-clean delivery layer for alarm side effects.

kp-front core knows nothing about printers, pagers, or chat bots: it POSTs one JSON payload
to every URL in `alarms.webhooks`, and the station wires whatever adapter it likes (see
docs/ALARM-INTEGRATIONS.md — e.g. a few-line forwarder to kp-rueck's QR slip printer).

Two events, both to the same URLs, told apart by `event` — receivers switch on it:

* `incident.created` — an Einsatz opened (manual, Divera take, auto-open, generic intake);
* `alarm.attached`   — an upstream alarm was pinned onto an Einsatz that already existed.

Fail-open by design: delivery runs detached from the request (own task, own HTTP client,
no DB session), retries with backoff, and only ever logs — an unreachable receiver must
never delay or break alarm intake.

Once a delivery has ENDED (delivered, or given up), its result is recorded per receiver in
`connector_states` (:func:`_record`, its own short session) for the admin System card. That
write comes after the last POST and swallows every error, so it can neither delay nor fail a
delivery. A process that dies mid-retry records nothing: the card keeps the previous result,
with its time. Logs and the card name a receiver by its HOST only (:func:`receiver_host`) —
a webhook URL may carry the receiver's token in its path or query.
"""

import asyncio
import hashlib
import logging
from collections.abc import Callable
from datetime import UTC, datetime
from functools import partial
from urllib.parse import urlsplit

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from . import connector_state
from .config import settings
from .database import async_session_maker
from .models import Incident
from .transaction_hooks import after_commit

logger = logging.getLogger(__name__)

RETRY_DELAYS_S = (0, 2, 8)  # first attempt immediate, then backoff

# Strong references to in-flight delivery tasks; see notify_incident_created.
_inflight: set[asyncio.Task] = set()

#: How long one result write may wait for its receiver's lock and run its SQL before it is
#: dropped (the card keeps the older result).
RECORD_DEADLINE_S = 5

#: At most this many result writes hold a session at once: they share the pool with alarm
#: intake, and a slow database must not let many receivers' writes fill it. A slot is held until
#: the session has CLOSED — a deadline that fired mid-write must not free it while the
#: connection is still being given back.
_record_slots = asyncio.Semaphore(2)

#: One lock per receiver row: `connector_state.record` writes only the columns that changed, so
#: two deliveries ending together could otherwise mix one's event with the other's error. The
#: app runs ONE uvicorn worker (backend/start.sh), so an in-process lock is enough.
_record_locks: dict[str, asyncio.Lock] = {}


def receiver_host(url: str) -> str:
    """A receiver as logs and the System card name it: the host, never path, query or credentials."""
    return urlsplit(url).hostname or "?"


def receiver_state_name(url: str) -> str:
    """This receiver's `connector_states` row: keyed by a hash of the FULL URL, so two receivers
    on one host keep separate results, the row name stays inside its 32 characters, and the
    token in the URL is not stored."""
    return "webhook:" + hashlib.sha256(url.encode()).hexdigest()[:24]


def _schedule(url: str, payload: dict) -> None:
    """Start one detached delivery after its incident transaction committed."""
    task = asyncio.create_task(_deliver(url, payload))
    _inflight.add(task)
    task.add_done_callback(_inflight.discard)


def build_incident_payload(inc: Incident, capture_token: str | None) -> dict:
    """The webhook body: incident facts + (when composable) the capture deep link."""
    capture_url = (
        f"{settings.public_url.rstrip('/')}/e/{capture_token}" if capture_token and settings.public_url else None
    )
    return {
        "event": "incident.created",
        "incident": {
            "id": str(inc.id),
            "title": inc.title,
            "type": inc.type,
            "priority": inc.priority,
            "address": inc.address,
            "lat": float(inc.lat) if inc.lat is not None else None,
            "lng": float(inc.lng) if inc.lng is not None else None,
            "source": inc.source,
            # The upstream's OWN id for this alarm (Divera alarm id, pager ref, …). Without
            # it a receiver can see that an incident opened but not WHICH of its alarms it
            # is, so anything it holds pending for that alarm can only be matched by
            # guessing. The alarm pipeline uses it to flush queued milestones the instant
            # the incident exists, instead of waiting out its retry cadence.
            "source_ref": inc.source_ref,
            "started_at": inc.started_at.isoformat() if inc.started_at else None,
            "auto_opened": inc.auto_opened,
            # An Übung opens an Einsatz like any other and fires this event too. A receiver that
            # acts on every event (a slip printer) needs the flag to leave a drill alone, as every
            # other outbound path of the app already does (hunt 11.12.2026, kp-front-5).
            "is_exercise": bool(inc.is_exercise),
        },
        "capture_url": capture_url,
    }


def build_alarm_attached_payload(inc: Incident, source: str, source_ref: str) -> dict:
    """The `alarm.attached` body: which upstream alarm now routes to which incident.

    An attach opens nothing. A second dispatch for the same physical Einsatz (Nachalarm,
    reworded group dispatch) is pinned onto an incident that already exists — very often a
    manually created one or an Übung, whose own `source`/`source_ref` say nothing about the
    alarm. So the alarm rides in its own block: a receiver holding something pending for
    THAT alarm learns where it belongs now, instead of waiting out its retry cadence.

    `is_exercise` as on `incident.created`: a real alarm attached to an Übung lands in a drill,
    and a receiver that acts on the attach needs to know (Astra hunt kp-front-11, 12.12.2026).
    """
    return {
        "event": "alarm.attached",
        "incident": {"id": str(inc.id), "title": inc.title, "source": inc.source, "is_exercise": bool(inc.is_exercise)},
        "alarm": {"source": source, "source_ref": source_ref},
    }


async def _deliver(url: str, payload: dict) -> None:
    host = receiver_host(url)
    # ⚠️ Never the exception text: httpx errors print the request URL, token included.
    failure = ""
    for delay in RETRY_DELAYS_S:
        if delay:
            await asyncio.sleep(delay)
        try:
            async with httpx.AsyncClient(timeout=10.0) as client:
                r = await client.post(url, json=payload)
            if r.status_code < 300:
                break
            failure = f"HTTP {r.status_code}"
            logger.warning("Incident webhook %s answered %s", host, r.status_code)
        except Exception as e:  # noqa: BLE001 — fail-open, keep retrying
            failure = type(e).__name__
            logger.warning("Incident webhook %s failed: %s", host, failure)
    else:
        logger.error("Incident webhook %s gave up after %d attempts (%s)", host, len(RETRY_DELAYS_S), failure)
        await _record(url, payload, ok=False, error=failure)
        return
    # Outside the retry loop: whatever recording does, a delivered POST is never sent again.
    await _record(url, payload, ok=True, error=None)


async def _record(url: str, payload: dict, *, ok: bool, error: str | None) -> None:
    """Store one ended delivery's result for the System card. Never raises: the delivery it
    reports on is already over, and a status row is worth less than the alarm.

    The last delivery that gave up stays in ``detail.missed`` (``at``, ``event``, ``error``) when
    a later one works (Astra hunt kp-front-17): that event never reached the receiver, and
    «Braucht Aufmerksamkeit» (app/attention.py · MISSED_WINDOW) keeps saying so for a day."""
    try:
        name = receiver_state_name(url)
        async with (
            _record_slots,
            async_session_maker() as db,
            asyncio.timeout(RECORD_DEADLINE_S),
            _record_locks.setdefault(name, asyncio.Lock()),
        ):
            event = payload.get("event")
            if ok:
                missed = ((await connector_state.states(db, (name,)))[name]["counts"] or {}).get("missed")
            else:
                missed = {"at": datetime.now(UTC).isoformat(), "event": event, "error": error}
            detail = {"event": event} | ({"missed": missed} if missed else {})
            await connector_state.record(db, name, ok=ok, error=error, detail=detail)
            await db.commit()
    except Exception:  # noqa: BLE001 — reporting must never become a failure of its own
        logger.warning("Could not record the webhook result for %s", receiver_host(url))


async def _notify(db: AsyncSession, build_payload: Callable[[str | None], dict]) -> int:
    """Queue one event's delivery to every configured webhook. Returns how many were queued.

    Reads config + capture token NOW (while the session is alive) and hands the token to
    `build_payload`, but starts detached delivery only after COMMIT. A later audit/incident
    write failure therefore cannot tell another system about an Einsatz — or an attach —
    which never happened. Fired tasks own no DB state.
    """
    try:
        from sqlalchemy import select

        from .alarms import get_alarms_config
        from .models import DeploymentConfig

        cfg = await get_alarms_config(db)
        urls = []
        for position, url in enumerate(cfg.webhooks, start=1):
            try:
                scheme = urlsplit(url).scheme
            except ValueError:
                # Skipped: the other receivers still get the event, and the System card shows
                # this one as failed (api/system · _webhook_receivers). Named by position only,
                # with no exception text: the parse error can quote the URL.
                logger.error("Incident webhook receiver %d has an unreadable URL, skipped", position)
                continue
            if scheme in ("http", "https"):
                urls.append(url)
        if not urls:
            return 0
        # The secret column, not the config document — and never `config_row`: a webhook must not
        # create the row.
        capture_secret = (
            await db.execute(select(DeploymentConfig.capture_secret).where(DeploymentConfig.id == 1))
        ).scalar_one_or_none()
        payload = build_payload(capture_secret)
        for url in urls:
            # Keep a strong reference once started. asyncio only holds a WEAK one, so a
            # fire-and-forget task can otherwise be collected mid-flight.
            after_commit(db, partial(_schedule, url, payload))
        return len(urls)
    except Exception:  # webhooks must never break intake
        logger.exception("Scheduling incident webhooks failed")
        return 0


async def notify_incident_created(db: AsyncSession, inc: Incident) -> int:
    """An Einsatz opened — announce it, with the capture deep link where one is composable."""
    return await _notify(db, partial(build_incident_payload, inc))


async def notify_alarm_attached(db: AsyncSession, inc: Incident, source: str, source_ref: str) -> int:
    """A pooled alarm was attached to an existing Einsatz — announce where it routes now.

    No capture link: nothing was created, and the incident has had its own since it opened.
    """
    return await _notify(db, lambda _capture_token: build_alarm_attached_payload(inc, source, source_ref))
