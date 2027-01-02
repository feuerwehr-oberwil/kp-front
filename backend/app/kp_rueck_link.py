"""The live link to KP Rück: an Einsatz and a card that are the same one follow each other.

The contract is ``app/live_link.py``, the whole picture docs/LIVE-LINK.md. ``KP_RUECK_LINK`` holds the
secret both apps share for it and switches it on; what goes out goes to ``KP_RUECK_ALARM_URL``. Never
on the demo, on staging, or for an Übung.

* **Who connects:** this app asks (``tick``): every real Einsatz that runs, or ended within
  ``ASK_AFTER_END``, says its place and its alarms until KP Rück knows its card. KP Rück decides
  whether that is certain, or asks its people.
* **What goes out** is the whole state (``out_state``), on a change and as a sign of life. An Einsatz
  nobody used here says nothing, so KP Rück works as without KP Front.
* **What comes in** is kept whole in ``in_state``; «Verbindung lösen» takes it away.
* **Deleted here, or an Übung after all** (``no_link_here``): from that moment the Einsatz is withdrawn.
  Nothing KP Rück says changes that, and a deleted one's row stays until KP Rück has confirmed it.

No action on a device waits for KP Rück, and no transaction is open while it is asked. Logs name
status codes only, never a person, a number or the secret.
"""

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from pydantic import ValidationError
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import defer

from . import live_link
from .config import is_staging, settings
from .credentials import get as credential
from .database import async_session_maker, dialect_insert
from .live_link import AlarmRef, Answer, Decision, Envelope, Person, Place, Report, State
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

#: Rapport fields the alarm, the milestones and the vehicles' positions fill without anybody here.
_AUTOMATIC = frozenset({"alarmText", "startedAt", "alarmiertAt", "gruppen", "fahrzeuge"})


def enabled() -> bool:
    """Switched on with KP Rück's address, and not a staging copy: its database can be production's."""
    return bool(settings.kp_rueck_link) and bool(settings.kp_rueck_alarm_url) and not is_staging()


def key() -> str | None:
    """The link's own secret, None when it is the alarm secret stored in the Verwaltung: that one only
    makes alarms. The caller loaded the credentials."""
    return settings.kp_rueck_link if settings.kp_rueck_link != credential("alarm_webhook_secret") else None


def _aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


def _state(link: KpRueckLink) -> State | None:
    return State.model_validate(link.in_state) if link.in_state is not None else None


def _decision(link: KpRueckLink) -> Decision:
    return Decision(frozenset(link.steps))


def _running():
    return and_(Incident.is_archived.is_(False), Incident.status.in_(INCIDENT_ACTIVE_STATUSES))


# ---------------------------------------------------------------- what goes out


def _time(value: object) -> datetime | None:
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is not None and at.tzinfo else None


def _filled(value: object) -> bool:
    if isinstance(value, dict):
        return any(_filled(part) for part in value.values())
    if isinstance(value, list):
        return any(_filled(part) for part in value)
    if isinstance(value, str):
        return bool(value.strip())
    return value is not None and value is not False


def _by_hand(meta: dict[str, Any]) -> bool:
    """Whether somebody here filled any field of the Rapport."""
    times = [*(meta.get("gruppen") or []), *(meta.get("fahrzeuge") or [])]
    # «Ausgerückt» is typed where no vehicle has times, and follows from those otherwise.
    automatic = _AUTOMATIC | {"ausgeruecktAt"} if meta.get("fahrzeuge") else _AUTOMATIC
    return any(_filled(value) for name, value in meta.items() if name not in automatic) or any(
        isinstance(row, dict) and row.get("manual") for row in times
    )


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
    used = bool(_by_hand(meta) or leader or attendance or inc.report_done_at)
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


def _known(link: KpRueckLink) -> bool:
    """Whether KP Rück may know of this Einsatz: one try is enough, its answer can be lost."""
    return any(at is not None for at in (link.card_id, link.sent_at, link.next_attempt_at)) or bool(link.steps)


async def no_link_here(db: AsyncSession, incident_id: uuid.UUID, gone: bool = True) -> None:
    """The Einsatz is deleted, or an Übung from now on, in this transaction, which holds its row: nothing
    of it goes to KP Rück and nothing comes in. ``gone=False``: it is a real one again, and asks again."""
    link = await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True)
    if link is not None and gone and not _known(link):
        await db.delete(link)
    elif link is not None and link.withdrawn != gone:
        await _decide(db, link, _decision(link).then(withdrawn=gone))


async def _asking(db: AsyncSession, now: datetime) -> None:
    """A row for every Einsatz that should ask KP Rück and has none. Each is locked, so none turns into an
    Übung meanwhile; one that somebody else holds waits for the next tick."""
    ids = (
        await db.scalars(
            select(Incident.id)
            .outerjoin(KpRueckLink, KpRueckLink.incident_id == Incident.id)
            .where(
                KpRueckLink.incident_id.is_(None),
                Incident.is_exercise.is_(False),
                or_(_running(), Incident.last_closed_at > now - ASK_AFTER_END),
            )
            .with_for_update(of=Incident, key_share=True, skip_locked=True)
        )
    ).all()
    for incident_id in ids:
        await db.execute(
            dialect_insert(db)(KpRueckLink)
            .values(incident_id=incident_id, created_at=now)
            .on_conflict_do_nothing(index_elements=["incident_id"])
        )


async def _due(db: AsyncSession, now: datetime) -> list[Envelope]:
    """The envelopes to send now, the longest waiting first. Each row is claimed (``next_attempt_at``)
    before anything goes out, so a second worker sends none of them. Raises a changed state's version."""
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
            .outerjoin(Incident, Incident.id == KpRueckLink.incident_id)
            .outerjoin(KpRueckDelivery, KpRueckDelivery.incident_id == Incident.id)
            .options(defer(Incident.map_workspace_json), defer(Incident.details_json))
            .where(
                or_(KpRueckLink.next_attempt_at.is_(None), KpRueckLink.next_attempt_at <= now),
                or_(
                    KpRueckLink.told.is_(False),
                    KpRueckLink.card_id.is_not(None),
                    _running(),
                    Incident.last_closed_at > now - ASK_AFTER_END,
                ),
            )
            .order_by(KpRueckLink.sent_at.asc().nulls_first(), KpRueckLink.incident_id)
            .with_for_update(of=KpRueckLink, skip_locked=True)
        )
    ).all()
    due: list[Envelope] = []
    for link, inc, meta, attendance, delivery in rows:
        if len(due) == live_link.BATCH:
            break
        envelope = await _envelope(db, link, inc, _as_dict(meta), _as_dict(attendance), delivery, now)
        if envelope is not None:
            link.next_attempt_at = now + live_link.CLAIM
            due.append(envelope)
    return due


def _as_dict(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


async def _envelope(
    db: AsyncSession,
    link: KpRueckLink,
    inc: Incident | None,
    meta: dict[str, Any],
    attendance: dict[str, Any],
    delivery: str | None,
    now: datetime,
) -> Envelope | None:
    """What goes out for one Einsatz now, or None."""
    here = _decision(link)
    base = Envelope(sender=live_link.FRONT, incident=link.incident_id, peer=link.card_id, steps=sorted(here.steps))
    if here.apart or inc is None:
        # Said again now and then: a backup restored in one of the apps can have lost it.
        asks = inc is not None and (inc.is_open or ((at := inc.last_closed_at) and now - _aware(at) < ASK_AFTER_END))
        again = asks and (link.sent_at is None or now - _aware(link.sent_at) > live_link.HEARTBEAT_CLOSED)
        return base if again or not link.told else None
    if link.card_id is None:
        # An Einsatz on its way to KP Rück becomes a card there first. A closed one goes there no more.
        if (delivery == "pending" and inc.is_open) or (
            link.sent_at and now - _aware(link.sent_at) < live_link.HEARTBEAT
        ):
            return None
        return base.model_copy(update={"place": _place(inc), "alarms": await _alarms(db, inc)})
    state = await out_state(db, inc, link, meta, attendance)
    digest = live_link.digest(state)
    theirs = _state(link)
    closed = state.closed_at if theirs is not None and theirs.closed_at is not None else None
    if digest == link.sent_digest and link.told and link.sent_at is not None:
        if closed is not None and inc.report_done_at is not None and now - closed > live_link.KEEP_CLOSED:
            link.next_attempt_at = now + live_link.HEARTBEAT_CLOSED  # when to look for a change again
            return None
        if now - _aware(link.sent_at) < (live_link.HEARTBEAT if closed is None else live_link.HEARTBEAT_CLOSED):
            return None
    if digest != link.sent_digest:
        # Forgotten until KP Rück has it: after a lost answer no older state may pass for known.
        link.out_version, link.sent_digest = live_link.next_version(link.out_version, 0), None
    return base.model_copy(
        update={
            "version": link.out_version,
            "digest": digest,
            "state": state,
            "place": _place(inc),
            "alarms": await _alarms(db, inc),
        }
    )


async def _post(client: httpx.AsyncClient, envelope: Envelope) -> Answer | httpx.HTTPError | None:
    """One try: KP Rück's answer, None when it has no link yet, or what went wrong."""
    try:
        response = await client.post(
            live_link.link_url(settings.kp_rueck_alarm_url),
            content=envelope.model_dump_json(),
            headers={"Content-Type": "application/json", "X-Webhook-Secret": settings.kp_rueck_link},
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


async def _locked(db: AsyncSession, incident_id: uuid.UUID) -> tuple[KpRueckLink | None, Incident | None]:
    """A link and its Einsatz. The Einsatz first, in the mode a row of the Verlauf takes it in: two that
    take them in another order, or need more of the Einsatz later, would wait for each other."""
    inc = await db.get(Incident, incident_id, with_for_update=True, populate_existing=True)
    return await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True), inc


async def _settle(db: AsyncSession, sent: Envelope, result: Answer | httpx.HTTPError | None, now: datetime) -> None:
    """Write down what came of one try."""
    link, inc = await _locked(db, sent.incident) if sent.incident else (None, None)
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
    if link.card_id != sent.peer:
        return  # connected or apart since it was sent: the next tick says what holds
    heard = await _hear(db, link, result.decision, result.incident)
    if _decision(link) != sent.decision:
        return  # decided since, here or there: the next tick says so
    link.sent_at, link.status = now, result.status
    if _decision(link).apart and link.told:
        if inc is None:
            await db.delete(link)
        return
    if result.status == "paused":
        link.sent_digest, link.next_attempt_at = None, now + live_link.HEARTBEAT
        return
    if heard is None or result.status != "linked":
        # Another card than the stored, not connected, or the card is gone: said or asked without one.
        _forget(link)
        link.card_id = link.card_number = link.sent_digest = None
        if result.status == "linked":
            link.sent_at = None  # it asks at once
        else:
            link.next_attempt_at = now + live_link.HEARTBEAT
        return
    await _connect(db, link, result.incident, result.number, now)
    if sent.state is None:
        return
    if live_link.held(sent, result):
        link.sent_digest = sent.digest
    else:  # another content there: ours goes again, above it
        link.out_version, link.sent_digest = max(link.out_version, result.have), None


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


def _forget(link: KpRueckLink) -> None:
    """Take away what came from KP Rück. What people typed or confirmed here stays."""
    link.in_state, link.in_version, link.in_digest, link.in_at = None, 0, "", None


async def _hear(
    db: AsyncSession, link: KpRueckLink, theirs: Decision, named: uuid.UUID | None
) -> live_link.Heard | None:
    """Take the decision of a message, unless it is about another card."""
    heard = live_link.heard(live_link.FRONT, _decision(link), theirs, known=link.card_id, named=named)
    if heard is not None:
        if heard.decision != _decision(link):
            await _decide(db, link, heard.decision)
        link.told = link.told or heard.confirmed
    return heard


async def _decide(db: AsyncSession, link: KpRueckLink, decision: Decision) -> None:
    """«Verbindung lösen», «Wieder verbinden» or a withdrawal, decided here or in KP Rück."""
    from .api.journal import append_system_row  # lazy: app.api imports this module

    before = _decision(link)
    link.released, link.withdrawn, link.steps = decision.released, decision.withdrawn, sorted(decision.steps)
    link.told = False
    link.sent_digest, link.sent_at, link.attempts, link.next_attempt_at = None, None, 0, None
    if decision.apart:
        _forget(link)
    if decision.withdrawn:
        link.card_id = link.card_number = link.report_open = link.shown_leader = None
    elif decision.released != before.released:
        text = "Verbindung zu KP Rück gelöst" if decision.released else "Wieder mit KP Rück verbunden"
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
    one_at_a_time = asyncio.Lock()

    async def exchange(client: httpx.AsyncClient, sent: Envelope) -> None:
        result = await _post(client, sent)
        async with one_at_a_time, factory() as db:
            await _settle(db, sent, result, at)
            await db.commit()

    async with httpx.AsyncClient(
        timeout=live_link.TIMEOUT_SECONDS, trust_env=False, follow_redirects=False, transport=transport
    ) as client:
        # Each answer is written by itself: a slow or a failed one holds back no other.
        done = await asyncio.gather(*(exchange(client, sent) for sent in due), return_exceptions=True)
    for error in done:
        if isinstance(error, Exception):
            logger.warning("An answer of KP Rück was not kept: %s", type(error).__name__)


# ---------------------------------------------------------------- what comes in


async def receive(db: AsyncSession, envelope: Envelope, *, now: datetime | None = None) -> Answer:
    """Take one envelope of KP Rück: first whether it counts, then what it changes. The caller commits."""
    now = now or datetime.now(UTC)
    if envelope.peer is None:
        return Answer(status="unknown")
    link, inc = await _locked(db, envelope.peer)
    if link is None:
        if inc is None or inc.is_exercise:
            return Answer(status="unknown")
        await db.execute(
            dialect_insert(db)(KpRueckLink)
            .values(incident_id=inc.id, created_at=now)
            .on_conflict_do_nothing(index_elements=["incident_id"])
        )
        link = await db.get_one(KpRueckLink, inc.id, with_for_update=True, populate_existing=True)
    heard = await _hear(db, link, envelope.decision, envelope.incident)
    if heard is None:
        return Answer(status="apart")  # another card is connected here
    here = heard.decision
    if here.apart or not heard.confirmed:  # or said without knowing the last decision
        return Answer(status="apart", incident=link.incident_id, steps=sorted(here.steps))
    if envelope.incident is None:
        return Answer(status="unknown", incident=link.incident_id, steps=sorted(here.steps))
    state = envelope.state
    news = live_link.news(envelope, link.in_version, link.in_digest) if state else "old"
    await _connect(db, link, envelope.incident, state.number if state and news == "new" else link.card_number, now)
    if state and news == "new":
        link.in_state = state.model_dump(mode="json")
        link.in_version, link.in_digest = envelope.version, envelope.digest
    if news != "old":
        link.in_at = now
    return Answer(
        status="linked",
        incident=link.incident_id,
        have=link.in_version,
        digest=link.in_digest,
        steps=sorted(here.steps),
    )


# ---------------------------------------------------------------- the devices


def _out(link: KpRueckLink, inc: Incident, now: datetime) -> KpRueckLinkOut | None:
    if link.withdrawn:
        return None
    if link.released:
        return KpRueckLinkOut(status="released", number=link.card_number)
    if link.card_id is None:
        return KpRueckLinkOut(status="asking")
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
    link, _ = await _locked(db, incident_id)
    if link is None or (link.card_id is None and not link.released):
        return False
    if link.released != released:
        await _decide(db, link, _decision(link).then(released=released))
    return True


async def note_derived(db: AsyncSession, incident_id: uuid.UUID, *, report_open: int, leader: str | None) -> None:
    """What only a device can derive: how many details the Rapport misses, and the Einsatzleiter
    drawn on the Lage while the Rapport names none."""
    link = await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True)
    if link is not None:
        link.report_open, link.shown_leader = report_open, (leader or "").strip()[:200] or None
