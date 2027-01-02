"""An Einsatz opened by hand goes to KP Rück, as an alarm like any other (docs/ALARM-INTEGRATIONS.md).

``KP_RUECK_ALARM_URL`` + ``KP_RUECK_ALARM_SECRET`` switch it on. ``enqueue`` writes one outbox row
(``KpRueckDelivery``) in the transaction that opens the Einsatz and never talks to KP Rück, so opening
it neither waits for KP Rück nor fails because of it. ``tick`` (scheduler leader, every 10 s) does the
sending; the row survives a restart.

* **Who goes:** a real, running Einsatz with ``source`` «manual». Not an Übung (one marked real later
  does go), not an alarm's Einsatz, not one that KP Rück handed over to this Einsatz before the first
  send: KP Rück has those. Not one closed before KP Rück could be reached, nor one whose alarm time
  is over a day old when it is typed in.
* **When:** ``SETTLE`` after it was opened, so a slip can still be corrected; without an address up to
  ``ADDRESS_WAIT``, then without one.
* **Once:** KP Rück keeps one alarm per ``(source, source_id)``. A lost answer is sent again and makes
  no second card. A Divera alarm attached here goes along as the upstream pair: KP Rück then answers
  with that alarm.
* **Another address later** is sent again under the same id; KP Rück offers it on the card.
* **KP Rück away:** again after ``BACKOFF``, for ``GIVE_UP`` at most.
"""

import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .alarms import HANDOVER_ROW_PREFIX, is_demo_deployment
from .config import is_staging, settings
from .database import async_session_maker
from .divera import CATEGORY_LABELS
from .models import INCIDENT_ACTIVE_STATUSES, DiveraEmergency, Incident, JournalEntry, KpRueckDelivery

logger = logging.getLogger(__name__)

#: Our ``source`` in KP Rück, and the ``upstream_source`` its hand-over names for such a card.
SOURCE = "kp-front"

SETTLE = timedelta(seconds=10)
ADDRESS_WAIT = timedelta(minutes=2)
BACKOFF = tuple(timedelta(seconds=s) for s in (10, 30, 60, 120, 300))
#: KP Rück puts no alarm older than this on the board by itself (its AUTO_ATTACH_MAX_AGE).
GIVE_UP = timedelta(hours=24)
TIMEOUT_SECONDS = 10.0

# KP Rück's limits for these fields; a longer value would be refused.
_TITLE_MAX = 255
_TEXT_MAX = 5_000
_ADDRESS_MAX = 500

_CATEGORY_KEYS = {label: key for key, label in CATEGORY_LABELS.items()}


class RefusedError(Exception):
    """KP Rück will not take this alarm, however often it is sent."""


def enabled() -> bool:
    """Configured, and not a staging copy: its database and variables can be production's. ``tick``
    asks about the demo too."""
    return bool(settings.kp_rueck_alarm_url) and not is_staging()


def _aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


async def enqueue(db: AsyncSession, inc: Incident) -> None:
    """Owe KP Rück this Einsatz, once. For the create and for an Übung marked real. The caller commits."""
    now = datetime.now(UTC)
    if not enabled() or inc.source != "manual" or inc.is_exercise:
        return
    if now - _aware(inc.started_at or now) > GIVE_UP or await db.get(KpRueckDelivery, inc.id) is not None:
        return
    db.add(KpRueckDelivery(incident_id=inc.id, state="pending", attempts=0, created_at=now, next_attempt_at=now))
    await db.flush()


def _cut(value: str | None, limit: int) -> str | None:
    value = (value or "").strip()
    return (value if len(value) <= limit else value[: limit - 1] + "…") or None


def payload(inc: Incident, divera_id: int | None) -> dict[str, Any]:
    """The alarm KP Rück gets: the contract's portable fields and nothing else of the Einsatz."""
    address = _cut(inc.address, _ADDRESS_MAX)
    body: dict[str, Any] = {
        "source": SOURCE,
        "source_id": str(inc.id),
        "title": _cut(inc.title, _TITLE_MAX) or _cut(address, _TITLE_MAX) or "(ohne Titel)",
        "text": _cut(inc.text, _TEXT_MAX),
        "address": address,
        # A station's own Kategorie has no key there: left out, KP Rück reads the title.
        "type": _CATEGORY_KEYS.get(inc.type or ""),
        "priority": inc.priority,
        "started_at": _aware(inc.started_at).isoformat(),
    }
    if inc.lat is not None and inc.lng is not None:
        body |= {"lat": float(inc.lat), "lng": float(inc.lng)}
    if divera_id is not None:
        body |= {"upstream_source": "divera", "upstream_id": str(divera_id)}
    return {key: value for key, value in body.items() if value is not None}


async def post(body: dict[str, Any], transport: httpx.AsyncBaseTransport | None = None) -> None:
    """One try. Raises ``RefusedError`` when a retry cannot help, ``httpx.HTTPError`` otherwise."""
    async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, trust_env=False, transport=transport) as client:
        answer = await client.post(
            settings.kp_rueck_alarm_url, json=body, headers={"X-Webhook-Secret": settings.kp_rueck_alarm_secret}
        )
    if answer.status_code in (400, 413, 422):
        raise RefusedError(f"HTTP {answer.status_code}")
    try:
        taken = answer.status_code == 200 and isinstance(answer.json().get("created"), bool)
    except (ValueError, AttributeError):
        taken = False
    if not taken:  # also a proxy's own page while KP Rück restarts, and a wrong secret
        raise httpx.HTTPError(f"HTTP {answer.status_code}")


def _due(now: datetime):
    """The first send, or an address that changed since the last one."""
    has_address = func.trim(func.coalesce(Incident.address, "")) != ""
    row = KpRueckDelivery
    first = and_(
        row.state == "pending",
        or_(
            row.attempts > 0,
            and_(has_address, row.created_at <= now - SETTLE),
            row.created_at <= now - ADDRESS_WAIT,
        ),
    )
    corrected = and_(
        row.state == "sent",
        has_address,
        Incident.address != func.coalesce(row.sent_address, ""),
        row.created_at > now - GIVE_UP,
    )
    return and_(
        or_(first, corrected),
        row.next_attempt_at <= now,
        Incident.is_exercise.is_(False),
        Incident.is_archived.is_(False),
        Incident.status.in_(INCIDENT_ACTIVE_STATUSES),
    )


async def _next(db: AsyncSession, now: datetime) -> tuple[KpRueckDelivery, Incident] | None:
    row = (
        await db.execute(
            select(KpRueckDelivery, Incident)
            .join(Incident, Incident.id == KpRueckDelivery.incident_id)
            .where(_due(now))
            .order_by(KpRueckDelivery.next_attempt_at)
            .limit(1)
        )
    ).first()
    return (row[0], row[1]) if row else None


async def _lock(db: AsyncSession, incident_id: uuid.UUID) -> Incident | None:
    return await db.get(Incident, incident_id, with_for_update=True, populate_existing=True)


async def _handed_over(db: AsyncSession, incident_id: uuid.UUID) -> bool:
    return (
        await db.scalar(
            select(JournalEntry.id)
            .where(JournalEntry.incident_id == incident_id, JournalEntry.client_id.startswith(HANDOVER_ROW_PREFIX))
            .limit(1)
        )
    ) is not None


async def _note(db: AsyncSession, incident_id: uuid.UUID, icon: str, text: str) -> None:
    from .api.journal import append_system_row  # lazy: app.api imports this module

    await append_system_row(db, incident_id, icon=icon, text=text)


async def tick(
    factory: async_sessionmaker[AsyncSession] | None = None,
    *,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> None:
    """Send the one Einsatz that is due first. One per tick: KP Rück takes 10 alarms a minute."""
    if not enabled():
        return
    factory, now = factory or async_session_maker, now or datetime.now(UTC)
    async with factory() as db:
        if await is_demo_deployment(db):
            return
        found = await _next(db, now)
        if found is None:
            return
        delivery, inc = found
        # The Einsatz first, then its outbox row: the order a delete takes them in. Read again under
        # the lock, so one closed, marked Übung or deleted since the query stays here.
        locked = await _lock(db, inc.id)
        if locked is None or locked.is_exercise or not locked.is_open:
            return
        first = delivery.state == "pending"
        if first and await _handed_over(db, inc.id):
            delivery.state = "known"
            await db.commit()
            return
        if first and _aware(delivery.created_at) <= now - GIVE_UP:
            delivery.state = "failed"
            await _note(db, inc.id, "warn", "Nicht an KP Rück gesendet – KP Rück war nicht erreichbar")
            await db.commit()
            return
        divera_id = await db.scalar(
            select(DiveraEmergency.divera_id)
            .where(DiveraEmergency.taken_incident_id == inc.id)
            .order_by(DiveraEmergency.divera_id)
            .limit(1)
        )
        incident_id, address, body = inc.id, inc.address, payload(inc, divera_id)

    # No transaction is open while KP Rück is asked.
    error: Exception | None = None
    try:
        await post(body, transport)
    except (RefusedError, httpx.HTTPError) as exc:
        error = exc
        # the class or the status only: an httpx text can carry the URL
        reason = str(exc) if str(exc).startswith("HTTP ") else type(exc).__name__
        logger.warning("KP Rück did not take Einsatz %s: %s", incident_id, reason)

    async with factory() as db:
        await _lock(db, incident_id)
        row = await db.get(KpRueckDelivery, incident_id, with_for_update=True)
        if row is None:  # deleted meanwhile
            return
        if error is not None and not isinstance(error, RefusedError):
            row.next_attempt_at = now + BACKOFF[min(row.attempts, len(BACKOFF) - 1)]
            row.attempts += 1
            await db.commit()
            return
        # A refused correction counts as sent: the same address would be refused again.
        row.state = "failed" if first and error else "sent"
        row.sent_address, row.attempts, row.next_attempt_at = address, 0, now
        if error is not None:
            await _note(db, incident_id, "warn", "KP Rück hat den Einsatz nicht angenommen – per Funk melden")
        else:
            await _note(
                db, incident_id, "arrow", "An KP Rück gesendet" if first else "Neue Adresse an KP Rück gesendet"
            )
        await db.commit()
