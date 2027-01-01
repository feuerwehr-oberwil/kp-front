"""The live link to KP Rück: an Einsatz and a card that are the same one follow each other.

The contract is ``app/live_link.py``, the whole picture docs/LIVE-LINK.md. ``KP_RUECK_LINK`` switches
it on, over the two connections that exist: what goes out uses ``KP_RUECK_ALARM_URL`` and its secret,
what comes in our alarm webhook secret. Never on the demo, on staging, or for an Übung.

* **Who connects:** this app asks (``tick``): every real Einsatz that runs, or ended within
  ``ASK_AFTER_END``, says its place and its alarms until KP Rück knows its card. KP Rück decides
  whether that is certain, or asks its people.
* **What goes out** is the whole state (``out_state``), on a change and as a sign of life. An Einsatz
  nobody used here says nothing, so KP Rück works as without KP Front.
* **What comes in** is kept whole in ``in_state``; «Verbindung lösen» takes it away.

No action on a device waits for KP Rück, and no transaction is open while it is asked. Logs name
status codes only, never a person, a number or the secret.
"""

import asyncio
import logging
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from pydantic import ValidationError
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import defer

from . import live_link
from .config import is_staging, settings
from .database import async_session_maker, dialect_insert
from .live_link import AlarmRef, Answer, Envelope, Person, Place, Report, State
from .models import (
    INCIDENT_ACTIVE_STATUSES,
    DiveraEmergency,
    Incident,
    KpRueckDelivery,
    KpRueckLink,
    Personnel,
    PersonnelExternalIdentity,
)
from .schemas import KpRueckLinkOut

logger = logging.getLogger(__name__)

#: An Einsatz KP Rück does not know yet goes on asking this long after its end: KP Rück was away.
ASK_AFTER_END = timedelta(hours=24)


def enabled() -> bool:
    """Switched on with KP Rück's address, and not a staging copy: its database can be production's."""
    return settings.kp_rueck_link and bool(settings.kp_rueck_alarm_url) and not is_staging()


def _aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


def _state(link: KpRueckLink) -> State | None:
    return State.model_validate(link.in_state) if link.in_state is not None else None


def _running():
    return and_(Incident.is_archived.is_(False), Incident.status.in_(INCIDENT_ACTIVE_STATUSES))


# ---------------------------------------------------------------- what goes out


def _time(value: object) -> datetime | None:
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is not None and at.tzinfo else None


async def _as_person(db: AsyncSession, name: str) -> Person:
    """A name of this app as the link says it: with the roster's ids when one person has it."""
    people = (await db.scalars(select(Personnel).where(Personnel.display_name == name))).all()
    if len(people) != 1:
        return Person(name=name[:200])
    ids = await db.scalars(
        select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id == people[0].id)
    )
    return Person(name=name[:200], ids=sorted(f"{i.provider}:{i.external_id}" for i in ids)[: live_link.IDS_MAX])


async def out_state(
    db: AsyncSession, inc: Incident, link: KpRueckLink, meta: dict[str, Any], attendance: dict[str, Any]
) -> State:
    """What this app says about its Einsatz. ``meta`` and ``attendance`` are the workspace's."""
    summary = str(meta.get("summary") or "").strip()
    leader = str(meta.get("einsatzleiter") or link.shown_leader or "").strip()
    used = bool(summary or leader or attendance or inc.report_done_at)
    state = State()
    if not inc.is_open and (used or inc.editor_opened_at is not None):
        state.closed_at = _aware(inc.last_closed_at or inc.closed_at or inc.updated_at)
    # The vehicles' positions record it without anybody here, so it does not wait for «used».
    arrivals = [
        at for v in meta.get("fahrzeuge") or [] if isinstance(v, dict) and (at := _time(v.get("vorOrt"))) is not None
    ]
    state.on_site_since = min(arrivals) if arrivals else None
    if not used:
        return state
    state.leader = await _as_person(db, leader) if leader else None
    state.report = Report(
        summary=summary[: live_link.TEXT_MAX], open=link.report_open, done=inc.report_done_at is not None
    )
    return state


async def _alarms(db: AsyncSession, inc: Incident) -> list[AlarmRef]:
    """The alarms this Einsatz holds: its own, and the Divera ones attached to it."""
    refs = {("divera", str(inc.divera_id))} if inc.divera_id is not None else set()
    if inc.source_ref and inc.source not in ("manual", "migrated"):
        refs.add((inc.source, inc.source_ref))
    for divera_id in await db.scalars(
        select(DiveraEmergency.divera_id).where(DiveraEmergency.taken_incident_id == inc.id)
    ):
        refs.add(("divera", str(divera_id)))
    return [AlarmRef(source=source, id=ref) for source, ref in sorted(refs)][:50]


def _place(inc: Incident) -> Place:
    return Place(
        title=inc.title[:1000],
        address=(inc.address or "").strip()[:1000] or None,
        lat=float(inc.lat) if inc.lat is not None else None,
        lng=float(inc.lng) if inc.lng is not None else None,
        started_at=_aware(inc.started_at),
    )


@dataclass
class _Outgoing:
    envelope: Envelope
    digest: str | None


async def _asking(db: AsyncSession, now: datetime) -> None:
    """A row for every Einsatz that should ask KP Rück and has none."""
    ids = (
        await db.scalars(
            select(Incident.id)
            .outerjoin(KpRueckLink, KpRueckLink.incident_id == Incident.id)
            .where(
                KpRueckLink.incident_id.is_(None),
                Incident.is_exercise.is_(False),
                or_(_running(), Incident.last_closed_at > now - ASK_AFTER_END),
            )
        )
    ).all()
    for incident_id in ids:
        await db.execute(
            dialect_insert(db)(KpRueckLink)
            .values(incident_id=incident_id, created_at=now)
            .on_conflict_do_nothing(index_elements=["incident_id"])
        )


async def _due(db: AsyncSession, now: datetime) -> list[_Outgoing]:
    """The envelopes to send now. Raises a changed state's version before it goes out."""
    await _asking(db, now)
    rows = (
        await db.execute(
            select(
                KpRueckLink,
                Incident,
                Incident.map_workspace_json["reportMeta"],
                Incident.map_workspace_json["attendance"],
                KpRueckDelivery.state,
            )
            .join(Incident, Incident.id == KpRueckLink.incident_id)
            .outerjoin(KpRueckDelivery, KpRueckDelivery.incident_id == Incident.id)
            .options(defer(Incident.map_workspace_json), defer(Incident.details_json))
            .where(
                or_(KpRueckLink.next_attempt_at.is_(None), KpRueckLink.next_attempt_at <= now),
                or_(KpRueckLink.released.is_(False), KpRueckLink.sent_turn < KpRueckLink.turn),
                or_(
                    KpRueckLink.card_id.is_not(None),
                    _running(),
                    Incident.last_closed_at > now - ASK_AFTER_END,
                ),
            )
            .order_by(KpRueckLink.incident_id)
            .with_for_update(of=KpRueckLink, skip_locked=True)
        )
    ).all()
    due: list[_Outgoing] = []
    for link, inc, meta, attendance, delivery in rows:
        base = Envelope(sender=live_link.FRONT, incident=inc.id, peer=link.card_id, turn=link.turn)
        if inc.is_exercise:
            if link.card_id is None:
                await db.delete(link)
            else:
                due.append(_Outgoing(base.model_copy(update={"exercise": True}), None))
            continue
        if link.released:
            due.append(_Outgoing(base.model_copy(update={"released": True}), None))
            continue
        if link.card_id is None:
            # An Einsatz on its way to KP Rück becomes a card there first.
            if delivery != "pending" and (link.sent_at is None or now - _aware(link.sent_at) >= live_link.HEARTBEAT):
                hello = base.model_copy(update={"place": _place(inc), "alarms": await _alarms(db, inc)})
                due.append(_Outgoing(hello, None))
            continue
        state = await out_state(
            db, inc, link, meta if isinstance(meta, dict) else {}, attendance if isinstance(attendance, dict) else {}
        )
        theirs = _state(link)
        closed = state.closed_at is not None and theirs is not None and theirs.closed_at is not None
        if closed and state.closed_at and now - state.closed_at > live_link.KEEP_CLOSED:
            continue
        digest = live_link.digest(state)
        beat = live_link.HEARTBEAT_CLOSED if closed else live_link.HEARTBEAT
        known = digest == link.sent_digest and link.sent_turn == link.turn
        if known and link.sent_at is not None and now - _aware(link.sent_at) < beat:
            continue
        if digest != link.sent_digest:
            # Forgotten until KP Rück has it: after a lost answer no older state may pass for known.
            link.out_version, link.sent_digest = live_link.next_version(link.out_version, 0), None
        due.append(
            _Outgoing(
                base.model_copy(
                    update={
                        "version": link.out_version,
                        "state": state,
                        "place": _place(inc),
                        "alarms": await _alarms(db, inc),
                    }
                ),
                digest,
            )
        )
    return due


async def _post(client: httpx.AsyncClient, envelope: Envelope) -> Answer | httpx.HTTPError | None:
    """One try: KP Rück's answer, None when it has no link yet, or what went wrong."""
    try:
        response = await client.post(
            live_link.link_url(settings.kp_rueck_alarm_url),
            content=envelope.model_dump_json(),
            headers={"Content-Type": "application/json", "X-Webhook-Secret": settings.kp_rueck_alarm_secret},
        )
        if response.status_code in (404, 405):
            return None
        if response.status_code != 200:
            return httpx.HTTPError(f"HTTP {response.status_code}")
        return Answer.model_validate_json(response.content)
    except ValidationError:
        return httpx.HTTPError("no answer of the link")
    except httpx.HTTPError as exc:
        return exc


async def _settle(db: AsyncSession, sent: _Outgoing, result: Answer | httpx.HTTPError | None, now: datetime) -> None:
    """Write down what came of one try."""
    link = await db.get(KpRueckLink, sent.envelope.incident, with_for_update=True, populate_existing=True)
    if link is None:
        return
    if result is None:
        link.next_attempt_at = now + live_link.UNSUPPORTED_WAIT
        return
    if isinstance(result, httpx.HTTPError):
        link.attempts += 1
        link.next_attempt_at = now + live_link.wait(link.attempts)
        if link.attempts == 1:  # the class or the status only: an httpx text can carry the URL
            reason = str(result) if str(result).startswith("HTTP ") else type(result).__name__
            logger.warning("KP Rück does not answer on the live link: %s", reason)
        return
    link.attempts, link.next_attempt_at = 0, None
    if sent.envelope.exercise:
        await _forget(link)
        await db.delete(link)
        return
    if live_link.newer_turn(result.turn, result.released, link.turn, link.released):
        await _turn(db, link, released=result.released, turn=result.turn)
        link.sent_turn = result.turn
        return
    if link.turn != sent.envelope.turn:
        return  # decided again meanwhile: the next tick says so
    link.sent_turn, link.sent_at, link.status = link.turn, now, result.status
    if result.status != "linked":
        link.sent_digest = None
        if result.status != "paused" and link.card_id is not None and not link.released:
            # The card is gone, or another Einsatz counts there.
            await _forget(link)
            link.card_id = link.card_number = None
        link.next_attempt_at = now + live_link.HEARTBEAT
        return
    await _connect(db, link, result.incident, result.number, now)
    if result.have > link.out_version:
        # It holds a version from before a restored backup here: ours goes above it.
        link.out_version, link.sent_digest = result.have, None
    elif sent.envelope.state is not None:
        link.sent_digest = sent.digest


async def _connect(
    db: AsyncSession, link: KpRueckLink, card_id: uuid.UUID | None, number: int | None, now: datetime
) -> None:
    from .api.journal import append_system_row  # lazy: app.api imports this module

    if card_id is None:
        return
    first = link.card_id is None
    link.card_id, link.card_number, link.status = card_id, number, "linked"
    # Its yes counts as heard once: when no state ever follows, the silence shows.
    link.in_at = link.in_at or now
    if first:
        # The state goes at once, not with the next sign of life.
        link.sent_digest = link.sent_at = None
        which = f" (Einsatz {number})" if number is not None else ""
        await append_system_row(db, link.incident_id, icon="arrow", text=f"Mit KP Rück verbunden{which}")


async def _forget(link: KpRueckLink) -> None:
    """Take away what came from KP Rück. What people typed or confirmed here stays."""
    link.in_state, link.in_version, link.in_at = None, 0, None


async def _turn(db: AsyncSession, link: KpRueckLink, *, released: bool, turn: int) -> None:
    """«Verbindung lösen» or «Wieder verbinden», decided here or in KP Rück."""
    from .api.journal import append_system_row  # lazy: app.api imports this module

    link.released, link.turn = released, turn
    link.sent_digest, link.attempts, link.next_attempt_at = None, 0, None
    if released:
        await _forget(link)
    text = "Verbindung zu KP Rück gelöst" if released else "Wieder mit KP Rück verbunden"
    await append_system_row(db, link.incident_id, icon="arrow", text=text)


async def tick(
    factory: async_sessionmaker[AsyncSession] | None = None,
    *,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> None:
    """Send what is due. No transaction is open while KP Rück is asked."""
    from .alarms import is_demo_deployment  # lazy: app.alarms is imported by half the app

    if not enabled():
        return
    factory, at = factory or async_session_maker, now or datetime.now(UTC)
    async with factory() as db:
        if await is_demo_deployment(db):
            return
        due = await _due(db, at)
        await db.commit()
    if not due:
        return
    async with httpx.AsyncClient(
        timeout=live_link.TIMEOUT_SECONDS, trust_env=False, follow_redirects=False, transport=transport
    ) as client:
        results = await asyncio.gather(*(_post(client, sent.envelope) for sent in due))
    for sent, result in zip(due, results, strict=True):
        async with factory() as db:
            await _settle(db, sent, result, at)
            await db.commit()


# ---------------------------------------------------------------- what comes in


async def receive(db: AsyncSession, envelope: Envelope, *, now: datetime | None = None) -> Answer:
    """Take one envelope of KP Rück. It speaks only for a card it connected. The caller commits."""
    now = now or datetime.now(UTC)
    inc = await db.get(Incident, envelope.peer) if envelope.peer else None
    if inc is None:
        return Answer(status="unknown")
    if inc.is_exercise or envelope.exercise:
        return Answer(status="exercise")
    await db.execute(
        dialect_insert(db)(KpRueckLink)
        .values(incident_id=inc.id, created_at=now)
        .on_conflict_do_nothing(index_elements=["incident_id"])
    )
    link = await db.get(KpRueckLink, inc.id, with_for_update=True, populate_existing=True)
    if link is None:  # deleted this moment
        return Answer(status="unknown")
    if live_link.newer_turn(envelope.turn, envelope.released, link.turn, link.released):
        await _turn(db, link, released=envelope.released, turn=envelope.turn)
        link.sent_turn = envelope.turn  # KP Rück knows its own decision
    if link.released or envelope.released:
        return Answer(status="apart", released=link.released, turn=link.turn)
    await _connect(db, link, envelope.incident, envelope.state.number if envelope.state else link.card_number, now)
    if envelope.state is not None:
        if live_link.news(envelope.version, link.in_version):
            link.in_state, link.in_version = envelope.state.model_dump(mode="json"), envelope.version
        if envelope.version == link.in_version:
            link.in_at = now
    return Answer(status="linked", incident=inc.id, have=link.in_version, turn=link.turn)


# ---------------------------------------------------------------- the devices


def _out(link: KpRueckLink, inc: Incident, now: datetime) -> KpRueckLinkOut | None:
    if link.released:
        return KpRueckLinkOut(status="released", number=link.card_number)
    if link.card_id is None:
        return None
    state = _state(link)
    closed_there = state is not None and state.closed_at is not None
    ended = closed_there and not inc.is_open
    heard = _aware(link.in_at) if link.in_at else None
    return KpRueckLinkOut(
        status="paused" if link.status == "paused" else "linked",
        number=link.card_number,
        as_of=heard,
        # Closed in both with a complete Rapport: nothing more is to come, so nothing is missing.
        silent=heard is not None
        and not (ended and inc.report_done_at is not None)
        and live_link.silent(heard, now, closed=ended),
        report_open=link.report_open,
    )


async def views(db: AsyncSession, incidents: list[Incident]) -> dict[uuid.UUID, KpRueckLinkOut]:
    """What the devices show of the link, for a page of the list. Empty while the link is off."""
    if not incidents or not enabled():
        return {}
    now = datetime.now(UTC)
    links = {
        link.incident_id: link
        for link in await db.scalars(
            select(KpRueckLink).where(KpRueckLink.incident_id.in_([inc.id for inc in incidents]))
        )
    }
    found = {inc.id: _out(links[inc.id], inc, now) for inc in incidents if inc.id in links}
    return {incident_id: out for incident_id, out in found.items() if out is not None}


async def decide(db: AsyncSession, incident_id: uuid.UUID, *, released: bool) -> bool:
    """«Verbindung lösen» / «Wieder verbinden» on a device. False without a connection."""
    link = await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True)
    if link is None or (link.card_id is None and not link.released):
        return False
    if link.released != released:
        await _turn(db, link, released=released, turn=link.turn + 1)
    return True


async def note_derived(db: AsyncSession, incident_id: uuid.UUID, *, report_open: int, leader: str | None) -> None:
    """What only a device can derive: how many details the Rapport misses, and the Einsatzleiter
    drawn on the Lage while the Rapport names none."""
    link = await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True)
    if link is not None:
        link.report_open, link.shown_leader = report_open, (leader or "").strip()[:200] or None
