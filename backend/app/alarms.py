"""Alarm auto-open + auto-archive: the source-agnostic half of alarm intake.

`create_incident_from_alarm` is the one place an alarm becomes an Incident without a human
(generic `/api/alarms` intake, the Divera poller and the Einsatz-Link's rescue path all land
here); manual creation keeps its own endpoint. Auto-opened incidents are marked `auto_opened`
so the sweep can archive the untouched ones (`workspace_rev == 0`, nobody ever synced a
workspace) after `alarms.autoArchiveDays` — and the same sweep closes an Übung nobody has changed
for `alarms.exerciseAutoCloseHours`, and clears out incidents that WERE worked on but never closed,
on their own much longer `alarms.staleIncidentDays` clock.

An alarm opens on arrival, with no human in the loop — so «an incident exists» no longer
means «the station attended an Einsatz». That line is `Incident.editor_opened_at`: stamped on
the first authenticated *editor* workspace read/write, deliberately never for a viewer (an
Einsatz-Link responder is one). Unconfirmed incidents stay out of the stats export.
"""

import asyncio
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from weakref import WeakValueDictionary

from sqlalchemy import ColumnElement, and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import audit, incident_archive, live_wait
from .config import settings
from .deployment_config import read_config
from .geocode import geocode
from .models import DiveraEmergency, Incident, JournalEntry
from .schemas import AlarmsConfig
from .transaction_hooks import after_completion
from .vehicle_presence import last_activity

logger = logging.getLogger(__name__)

# SQLite is used by the local suite. It has no transaction-scoped advisory locks, so
# serialize identical identities in-process there. Production Postgres uses a database lock
# below, shared across workers/instances. Weak values release old test identities naturally.
_local_alarm_locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()
_HELD_ALARM_LOCKS = "kp_held_alarm_locks"


async def lock_alarm_identity(db: AsyncSession, source: str, source_ref: str) -> None:
    """Serialize check+create for one upstream alarm until this transaction completes.

    The unique index remains the final invariant; this lock turns its concurrent loser from
    an IntegrityError/500 into the endpoint's ordinary idempotent ``created: false`` reply.
    """
    # Length-prefix instead of a NUL separator: PostgreSQL text rejects U+0000, while the
    # prefix still makes ("ab", "c") distinct from ("a", "bc").
    identity = f"{len(source)}:{source}{source_ref}"
    dialect = db.bind.dialect.name if db.bind is not None else "postgresql"
    if dialect == "postgresql":
        await db.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(identity, 0))))
        return

    held = db.sync_session.info.setdefault(_HELD_ALARM_LOCKS, set())
    if identity in held:
        return
    lock = _local_alarm_locks.setdefault(identity, asyncio.Lock())
    await lock.acquire()
    held.add(identity)

    def release() -> None:
        held.discard(identity)
        lock.release()

    after_completion(db, release)


async def lock_alarm_opening(db: AsyncSession) -> None:
    """One alarm at a time decides whether it becomes an Einsatz, until this transaction completes.

    The split-dispatch guard reads «is an Einsatz running?» and the Einsatz is inserted a geocoder
    call later, so two alarms arriving together (webhook, poll, Einsatz-Link, another alerting
    system) both read «no» and opened two. Every path that opens an Einsatz from an alarm takes
    this lock, the EL's take from the pool too, and the second one then sees the Einsatz of the first. A Divera alarm
    waits in the pool then; a generic or FireHub alarm has no pool and opens its own Einsatz beside
    a running one, whatever the order (docs/ALARM-INTEGRATIONS.md).

    ⚠️ Order: the sender's own identity, then this lock, then a Divera alarm's identity or pool
    row, then an Einsatz. Taken later it deadlocks: a poll holds it and wants the next alarm's
    identity, while a webhook holds that identity and wants this lock."""
    await lock_alarm_identity(db, "alarm-opening", "")


async def get_alarms_config(db: AsyncSession) -> AlarmsConfig:
    """The deployment's `alarms` config section; safe defaults on a missing/corrupt row."""
    return (await read_config(db)).alarms


async def is_demo_deployment(db: AsyncSession) -> bool:
    """True on the public demo, even if a stale config publish cleared its display flag.

    The reset schedule is the robust server identity; `identity.demoMode` is also accepted so a
    local/demo-configured deployment gets the same guards without running an automatic reset.
    """
    if settings.is_public_demo:
        return True
    identity = (await read_config(db)).identity
    return bool(identity and identity.demoMode)


@dataclass(frozen=True)
class ParkedAlarm:
    """A pooled alarm the split-dispatch guard holds back while real Einsätze run: it waits for
    the EL to attach it (or open it). `running` is every candidate, oldest first."""

    running: list[Incident]


async def free_pool_row_or_holder(db: AsyncSession, divera_id: int) -> tuple[DiveraEmergency | None, Incident | None]:
    """A Divera alarm's pool row, LOCKED, while no Einsatz holds it – else `(None, the holder)`;
    `(None, None)` when the pool has no such alarm.

    Every path that turns a pool row into an Einsatz or attaches it (Einsatz-Link, take, attach,
    the KP Rück hand-over) reads it here, so two of them cannot both find it free and open two
    Einsätze (Astra hunt wave 2, Sol r3 S1 – the owner: alarms are always joined). Only a FREE
    row is locked: a Divera update of the holder locks the Einsatz before it writes the row, and
    a path that locked a held row first and then wrote the Einsatz could deadlock with it."""
    row = select(DiveraEmergency).where(DiveraEmergency.divera_id == divera_id)
    free = (
        await db.execute(row.where(DiveraEmergency.taken_incident_id.is_(None)).with_for_update())
    ).scalar_one_or_none()
    if free is not None:
        return free, None
    taken = (await db.execute(row.with_only_columns(DiveraEmergency.taken_incident_id))).scalar_one_or_none()
    return None, (await db.get(Incident, taken) if taken is not None else None)


async def open_pooled_alarm(
    db: AsyncSession, *, source: str, ref: str, may_open: bool = True
) -> Incident | ParkedAlarm | None:
    """Resolve an alarm still sitting in an intake pool to its incident, opening it if nobody
    has yet. Returns None when no pool row matches — the caller decides what that means – and a
    `ParkedAlarm` while it waits for the EL beside running Einsätze. `may_open=False` (a responder's
    pick from that list) never opens the alarm itself.

    This is the Einsatz-Link's rescue path. A link names the alarm (`src`/`ref`), never our
    incident UUID, so a responder could tap it before the alarm had become an Einsatz here and
    get «Einsatz nicht (mehr) verfügbar» until an editor took it on a tablet — verified in
    production 2026-08-02. Opening it here grants no new trust: possession of the alarm is the
    same authority the link session already runs on, and the incident stays UNCONFIRMED
    (`editor_opened_at` NULL — a link principal is a viewer) until an editor works it.

    Source-agnostic by signature. Divera's is the only intake pool that exists today, so it is
    the only branch; a second alerting system with a pool adds its lookup beside it.
    """
    if source != "divera":
        return None
    try:
        divera_id = int(ref)
    except (TypeError, ValueError):
        return None

    from .divera import may_open_by_itself, open_emergency, running_real_incidents  # lazy — avoids an import cycle

    # Only a tap that could OPEN the alarm waits for the lock, and only one that holds it opens: a
    # crew taps its link all at once, and the alarm before it may hold the lock through an address
    # lookup.
    pooled = select(DiveraEmergency.taken_incident_id.is_(None)).where(DiveraEmergency.divera_id == divera_id)
    free = (await db.execute(pooled)).scalar_one_or_none()
    if free is None:
        return None
    opens = free and may_open
    if opens:
        await lock_alarm_opening(db)
    em, holder = await free_pool_row_or_holder(db, divera_id)
    if holder is not None:
        # Already open — or ATTACHED to a running Einsatz (split dispatch), in which case the
        # alarm's own (source, ref) names no incident at all and the pool row is the only
        # thing that knows where the alarm went. Send the responder to the Einsatz that
        # absorbed it rather than to a dead end. Before the archive check: a hand-over may
        # have opened an alarm somebody had hidden from the pool (Sol r3 S3).
        return holder
    if em is None or em.is_archived:
        return None
    if em.is_taken or not may_open_by_itself(em, datetime.now(UTC)) or await is_demo_deployment(db):
        return None

    # The alarm is still pooled, and there are two reasons for that: nobody has got to it
    # yet, or the split-dispatch guard parked it because an Einsatz is already running.
    # Opening it blindly would recreate exactly the duplicate that guard exists to prevent
    # — and a link is the likeliest way to trip it, because a re-dispatched group taps it
    # within seconds while the EL is still working the first alarm.
    #
    # ⚠️ …and sending the responder to «the» running Einsatz was a guess (hunt 24.11.2026,
    # access-control F1, owner pick «ask on the phone»): a second, unrelated call within the
    # window landed its responders on the first one. The alarm WAITS for the EL's assignment;
    # the phone shows the running Einsätze, the oldest (where a Nachalarm is merged) marked.
    running = await running_real_incidents(db)
    if running:
        logger.info("Einsatz-Link für Divera %s: wartet auf Zuordnung (%d laufend)", em.divera_id, len(running))
        return ParkedAlarm(running)
    if not opens:
        # a pick made on a list that has since emptied opens nothing of its own – and an alarm its
        # Einsatz let go of in this very instant is opened by the next tap
        return None

    return await open_emergency(db, em)


async def find_by_source_ref(db: AsyncSession, source: str, source_ref: str) -> Incident | None:
    return (
        await db.execute(select(Incident).where(Incident.source == source, Incident.source_ref == source_ref))
    ).scalar_one_or_none()


HANDOVER_ROW_PREFIX = "syshandover"


async def kp_rueck_numbers(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    """Read card numbers from system handovers on the caller's page, in receipt order.

    A joined card leaves the original source untouched. Older rows carry the number only
    in one fixed sentence. Use that fallback for display and search only.
    """
    if not ids:
        return {}
    rows = await db.execute(
        select(JournalEntry.incident_id, JournalEntry.row_json)
        .where(JournalEntry.incident_id.in_(ids), JournalEntry.client_id.startswith(HANDOVER_ROW_PREFIX))
        .order_by(JournalEntry.incident_id, JournalEntry.seq)
    )
    numbers: dict[uuid.UUID, list[str]] = {}
    legacy = "Von KP Rück übergeben (Einsatz "
    for incident_id, row in rows:
        number = row.get("kpRueckNumber")
        if number is None:
            text = row.get("text", "")
            if isinstance(text, str) and text.startswith(legacy) and text.endswith(")"):
                number = text[len(legacy) : -1]
        if isinstance(number, str) and number:
            numbers.setdefault(incident_id, []).append(number)
    return numbers


async def incident_for_divera_alarm(db: AsyncSession, divera_id: int) -> Incident | None:
    """The Einsatz a Divera alarm belongs to: the one it opened, or – when it was attached to an
    existing one (POST /divera/pool/…/attach/…, a split dispatch, an Übung opened by hand) – the
    one its pool entry was taken into. Shared by the milestones (whose times must land where the
    crew works, 2026-07-15) and the hand-over dedupe (api/alarms · intake)."""
    inc = await find_by_source_ref(db, "divera", str(divera_id))
    if inc is None:  # compatibility with incidents created before the provenance migration
        inc = (await db.execute(select(Incident).where(Incident.divera_id == divera_id))).scalar_one_or_none()
    if inc is None:
        em = (
            await db.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == divera_id))
        ).scalar_one_or_none()
        if em is not None and em.taken_incident_id is not None:
            inc = await db.get(Incident, em.taken_incident_id)
    return inc


#: Seconds an alarm's address lookup may take in all (its requests are bounded one by one only).
#: Every other alarm waits meanwhile (lock_alarm_opening); past it the Einsatz opens without a pin,
#: as when the address is not found.
ALARM_GEOCODE_TIMEOUT = 10.0


async def geocode_alarm(address: str) -> tuple[float, float] | None:
    """The address lookup of a path that holds `lock_alarm_opening`."""
    try:
        async with asyncio.timeout(ALARM_GEOCODE_TIMEOUT):
            return await geocode(address)
    except TimeoutError:
        logger.warning("Alarm geocode took over %s s – opening without a pin", ALARM_GEOCODE_TIMEOUT)
        return None
    except Exception:  # whatever the address register answers, the alarm opens
        logger.exception("Alarm geocode failed – opening without a pin")
        return None


async def create_incident_from_alarm(
    db: AsyncSession,
    *,
    source: str,
    title: str,
    text: str | None = None,
    address: str | None = None,
    lat: float | None = None,
    lng: float | None = None,
    type_: str | None = None,
    priority: str | None = None,
    source_ref: str | None = None,
    source_number: str | None = None,
    divera_id: int | None = None,
    started_at: datetime | None = None,
    started_at_source: str = "alarm",
) -> Incident:
    """Create an auto-opened incident from an alarm (no human in the loop).

    Mirrors the pool-take path: type/priority inferred from the title keywords when the
    sender didn't provide them, address geocoded only when no coordinate is available.

    ``started_at`` is the Alarmierungszeit as the sender stated it. Senders that omit it get
    the server default — the insert time — and the provenance stays NULL to say so, because
    the alternative is publishing «when the webhook arrived» as an alarm time.
    """
    from .divera import active_vocabulary, detect_type, infer_priority, own_category_label  # lazy — import cycle

    title = title or "(ohne Titel)"
    # The deployment's own alarm words if it set any, else the shipped default. Resolved once
    # per incident, not per field — the two inferences below must never disagree about which
    # vocabulary they are reading.
    vocab = await active_vocabulary()
    # 0/0 is "no location", never a real coordinate (Divera's convention; also guards any
    # generic-intake sender) — clearing it lets the address geocoder below take over.
    if lat is not None and lng is not None and abs(lat) < 1e-6 and abs(lng) < 1e-6:
        lat = lng = None
    address_pin = None
    if (lat is None or lng is None) and address:
        coords = await geocode_alarm(address)
        if coords:
            lat, lng = coords
            address_pin = "guess"  # our first hit – the alarm source may still say none fits
    if source == "divera" and source_ref is None and divera_id is not None:
        source_ref = str(divera_id)
    inc = Incident(
        # Deprecated dual-write for one compatibility release; source/source_ref is canonical.
        divera_id=divera_id if source == "divera" else None,
        source=source,
        source_ref=source_ref,
        source_number=source_number,
        title=title,
        type=own_category_label(type_) or detect_type(title, vocab=vocab),
        priority=priority or infer_priority(title, text, vocab=vocab),
        text=text,
        address=address,
        lat=lat,
        lng=lng,
        address_pin=address_pin,
        status="offen",
        auto_opened=True,
        created_by=None,
    )
    if started_at:
        inc.started_at = started_at
        inc.started_at_source = started_at_source
    db.add(inc)
    await db.flush()
    await audit.append_event(
        db,
        incident_id=inc.id,
        op_type="incident.create",
        source="status",
        user_id=None,
        payload={"title": inc.title, "source": inc.source, "auto": True},
    )
    from .webhooks import notify_incident_created  # lazy — avoids an import cycle

    await notify_incident_created(db, inc)
    return inc


def _aware(dt: datetime | None) -> datetime:
    """A stored stamp as an aware UTC instant (SQLite hands them back naive); none = long ago."""
    if dt is None:
        return datetime.min.replace(tzinfo=UTC)
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


#: The sender slug of a KP Rück hand-over (KP Rück's backend/app/services/kp_front_handoff.py · SOURCE).
_HANDOVER_SOURCE = "kp-rueck"


def _news_at(i: Incident) -> datetime:
    """When an Einsatz became news on this deployment – what the sweep's alarm clocks count from.
    The alarm time for everything but a KP Rück hand-over, which carries the CARD's creation as its
    start: a card created a week ago and handed over now is new here. For a hand-over it is our
    receipt (`created_at`) – the frontend's `newsAt` (lib/incidentAlerts) reads the same."""
    return _aware(i.created_at if i.source == _HANDOVER_SOURCE else i.started_at)


#: `_news_at` in SQL, for the sweep's pre-select.
_news_at_sql = case((Incident.source == _HANDOVER_SOURCE, Incident.created_at), else_=Incident.started_at)


async def auto_archive_sweep(db: AsyncSession) -> int:
    """Archive the incidents nobody is coming back to. Three clocks, deliberately separate.

    * ``alarms.autoArchiveDays`` — auto-opened incidents nobody ever touched
      (``workspace_rev == 0``): alarm noise, nothing was ever recorded on them. Human-created
      incidents are never swept by this clock, however empty they are.
    * ``alarms.exerciseAutoCloseHours`` — an Übung nobody has changed for that long (owner,
      27.10.2026: 12 h). Measured from the last HUMAN change (``vehicle_presence.last_activity``:
      a GPS or weather observer's write never keeps a drill open). Ernstfälle never.
    * ``alarms.staleIncidentDays`` — incidents that WERE worked on and then never closed.
      Closing is a deliberate act, and an operator who does not know it exists never performs
      it, so these accumulate forever. Much longer clock, because this one sweeps real work.

    The first two count from `_news_at`: a KP Rück hand-over from our receipt, not the card's age.

    All archive REVERSIBLY (Wieder öffnen) and none stamps ``report_done_at``: the Rapport
    was not finished, and the record must never claim otherwise. The third one owes the
    Einsatz-Ablage a copy, like a close by hand. Each carries its own Verlauf
    row saying which clock ran out — an Einsatz that vanishes off the list without a word is
    the failure mode this whole sweep must not have.
    """
    cfg = await get_alarms_config(db)
    now = datetime.now(UTC)
    # The clocks, in the order that names an Einsatz most precisely (an untouched alarm old enough
    # for every clock is «nicht verwendet»): (Verlauf row, cutoff, does it apply to this row, the
    # SQL that pre-selects it, count only writes with a user). The last human write must lie
    # before the cutoff too – asked under the lock, below.
    clocks: list[tuple[str, datetime, Callable[[Incident, datetime], bool], ColumnElement[bool], bool]] = []
    if cfg.autoArchiveDays > 0:
        cut = now - timedelta(days=cfg.autoArchiveDays)
        clocks.append(
            (
                "Einsatz automatisch archiviert (nicht verwendet)",
                cut,
                lambda i, cut: bool(i.auto_opened) and i.workspace_rev == 0 and _news_at(i) < cut,
                and_(Incident.auto_opened.is_(True), Incident.workspace_rev == 0, _news_at_sql < cut),
                # the intake's own events (incident.create, a Divera update) are nobody touching it
                True,
            )
        )
    if cfg.exerciseAutoCloseHours > 0:
        cut = now - timedelta(hours=cfg.exerciseAutoCloseHours)
        clocks.append(
            (
                "Automatisch abgeschlossen (Übung)",
                cut,
                lambda i, cut: bool(i.is_exercise) and _news_at(i) < cut,
                and_(Incident.is_exercise.is_(True), _news_at_sql < cut),
                False,
            )
        )
    stale = f"Einsatz automatisch archiviert ({cfg.staleIncidentDays} Tage ohne Bearbeitung)"
    if cfg.staleIncidentDays > 0:
        # `updated_at`, not `started_at`: the question is when anybody last did anything with
        # this Einsatz, not how long ago it was alarmed. A month-old Einsatz that somebody
        # corrected yesterday is still being worked on.
        cut = now - timedelta(days=cfg.staleIncidentDays)
        clocks.append(
            (
                stale,
                cut,
                lambda i, cut: _aware(i.updated_at) < cut,
                Incident.updated_at < cut,
                False,
            )
        )
    if not clocks:
        return 0
    ids = (
        (
            await db.execute(
                select(Incident.id).where(Incident.is_archived.is_(False), or_(*(sql for *_, sql, _h in clocks)))
            )
        )
        .scalars()
        .all()
    )
    if not ids:
        return 0
    from .api.journal import append_system_row  # lazy — service module must not pull the API layer at import

    archived = 0
    # ⚠️ Decided UNDER the incident lock, on the row as it is now, one Einsatz at a time in id
    # order. Hunt 24.11.2026:
    # - data-consistency F3: an editor closing the drill between a first read and this write got
    #   a second close («Automatisch abgeschlossen» after «Einsatz abgeschlossen»); a save in
    #   between could likewise bump the workspace – every clock is re-asked on the locked row;
    # - data-consistency F2: a Verlauf note neither bumps the workspace nor `updated_at`, so a
    #   crew writing into an old Einsatz was archived under its hands. Every clock now also asks
    #   for the last HUMAN write (journal row or audit event, observers excluded).
    # SKIP LOCKED: the Divera poll locks its Einsätze in its own order; an Einsatz somebody holds
    # right now is busy by definition and is simply looked at again on the next pass.
    for inc_id in sorted(ids, key=str):
        inc = (
            await db.execute(
                select(Incident)
                .where(Incident.id == inc_id)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if inc is None or inc.is_archived:
            continue
        why = None
        for text, cut, applies, _sql, humans_only in clocks:
            if applies(inc, cut) and await last_activity(db, inc.id, _news_at(inc), humans_only=humans_only) < cut:
                why = text
                break
        if why is None:
            continue
        archived += 1
        inc.close(now)
        if why == stale and incident_archive.is_filed(inc):
            # the other two clocks take what was never used and Übungen (docs/incident-archive.md)
            await incident_archive.enqueue(db, inc.id, now=now)
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="status.change",
            source="status",
            user_id=None,
            payload={"archived": True, "auto": True},
        )
        await append_system_row(db, inc.id, icon="flag", text=why, lifecycle="closed")
        # the devices following it hear the close at once, as for a hand close (lib/incidentClosed)
        live_wait.notify_after_commit(db, live_wait.workspace_topic(inc.id))
    logger.info("Auto-archive sweep: %d incident(s) archived", archived)
    return archived
