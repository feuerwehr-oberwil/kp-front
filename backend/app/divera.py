"""Divera 24/7 intake logic: alarm classification, alarm parsing, pool upsert.

The keyword vocabulary is not a literal here. The shipped default lives in
`data/alarm_keywords.json`, vendored byte-for-byte into kp-rueck and pinned by checksum in
both — the same mechanism as `app/telemetry/`, and for the same reason: the two products may
not share a library (kp-rueck's `docs/RUNNING-BOTH.md`), so the copies stay copies and a test
compares them.
It used to be two hand-maintained tables that nobody compared, and they had already drifted.
A station whose alarm words differ replaces the whole vocabulary from its deployment config
(`alarmKeywords`, docs/CONFIGURATION.md §1a) — see `active_vocabulary()` below.

What stays local is what is genuinely ours: the German labels (kp-front carries `type` as a
display string, not an enum) and the matcher. kp-rueck's matcher is not identical to this one
— see the JSON's `known_matcher_divergence`.

NOTE ON THIS MODULE'S NAME. `detect_type` / `infer_priority` and the vocabulary they read are
NOT Divera-specific — the generic `POST /api/alarms` intake calls them too. They live here for
history, not for a reason; only the HTTP client below is genuinely the Divera attachment.
Moving the matcher out is a separate change, and a noisier one than it looks.

Improvement over kp-rueck: an existing pool alarm whose `ts_update` advanced gets its fields
refreshed – and if it is the alarm of an open Einsatz, the update waits on that Einsatz as
«Alarm aktualisiert» (app/alarm_update).
"""

import asyncio
import logging
import time
import uuid
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import batched
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import alarm_update, audit
from .alarm_keywords import SHIPPED, InvalidVocabularyError, Vocabulary, parse
from .config import settings
from .credentials import get as credential
from .database import dialect_insert
from .divera_responses import (
    RESPONSES_MAX_AGE_SECONDS,
    cached_catalogue,
    classify_answers,
    ensure_catalogue,
    parse_responses_by_alarm,
    resolvable,
    summarise,
)
from .models import INCIDENT_ACTIVE_STATUSES, DiveraEmergency, Incident
from .push import notify_new_alarm
from .schemas import DiveraWebhookPayload

logger = logging.getLogger(__name__)

# Category key → the German string kp-front stores on the incident and shows the operator.
# This half is OURS: `incidents.type` is a display string here, the values are already in the
# database of every running station, and kp-rueck spells one of them differently
# ("BMA / Unechte Alarme"). Migrating a stored value to settle a capital letter is not worth
# it, so the disagreement is named in the JSON and the labels stay local.
#
# The ONE copy: GET /api/config serves it as `categoryLabels`, and the Einsatz wizard offers its
# values as the Kategorie picker, IN THIS ORDER (sweep B.9, 23.10.2026 – the frontend kept a
# second list nothing compared). en/fr/it translate only the option text (`intake.kategorienLabels`).
CATEGORY_LABELS: dict[str, str] = {
    "brandbekaempfung": "Brandbekämpfung",
    "strassenrettung": "Strassenrettung",
    "technische_hilfeleistung": "Technische Hilfeleistung",
    "elementarereignis": "Elementarereignis",
    "oelwehr": "Ölwehr",
    "chemiewehr": "Chemiewehr",
    "strahlenwehr": "Strahlenwehr",
    "einsatz_bahnanlagen": "Einsatz Bahnanlagen",
    "bma_unechte_alarme": "BMA / unechte Alarme",
    "gerettete_tiere": "Gerettete Tiere",
    "dienstleistungen": "Dienstleistungen",
    "diverse_einsaetze": "Diverse Einsätze",
}


def category_label(category: str) -> str:
    """German label for a shared category key, degrading to the fallback label if it is new.

    A category kp-rueck adds to the shared file before kp-front has a label for it must not
    stop this app from booting: it sits on the alarm intake path, and refusing to start is a
    far worse answer than filing one rare alarm under «Diverse Einsätze». The *loud* half of
    that trade lives in tests/test_alarm_keywords.py, which fails the build on exactly this
    condition — so the gap is caught before it ships, and survivable if it ever ships anyway.
    A deployment's OWN vocabulary cannot reach here with an unlabelled category at all: config
    validation rejects one that routes anywhere this map has no label for.
    """
    return CATEGORY_LABELS.get(category) or CATEGORY_LABELS[SHIPPED.fallback_category]


def own_category_label(supplied: str | None) -> str | None:
    """A sender's Einsatzart in this app's spelling (Astra hunt kp-front-X4, 12.12.2026): KP Rück's
    «BMA / Unechte Alarme», or the shared key `bma_unechte_alarme`, is our «BMA / unechte Alarme»,
    so «Alle Einsätze» files both under one Einsatzart. Anything unknown is kept as sent."""
    if not supplied:
        return supplied
    key = supplied.strip().casefold()
    for k, label in CATEGORY_LABELS.items():
        if key in (k, label.casefold()):
            return label
    return supplied


# How long the resolved vocabulary is reused before the config row is read again. Same TTL,
# same reasoning as the geocoder bias (geocode._resolve_bias): an admin edit takes effect
# within a minute without a restart, and an alarm storm doesn't re-query per alarm.
_VOCAB_TTL_SECONDS = 60.0
_vocab_cache: tuple[float, Vocabulary] | None = None


def reset_vocabulary_cache() -> None:
    """Forget the cached vocabulary — for tests and for anything that just wrote the config."""
    global _vocab_cache
    _vocab_cache = None


async def active_vocabulary() -> Vocabulary:
    """The vocabulary this deployment actually classifies with. Never raises.

    `alarmKeywords` in the deployment config REPLACES the shipped default wholesale — no
    per-keyword merging, because at 3am «which keywords are running» must have one answer in
    one place (docs/CONFIGURATION.md §1a). Unset (the normal case) → the shipped file, and the
    result is character-for-character what this app has always produced.

    A stored block that no longer parses degrades to the shipped vocabulary with an ERROR in
    the log rather than taking the alarm intake down. That is not a soft acceptance of bad
    config: the loud half is at the door — `admin_config load` and `PUT /api/config` refuse an
    invalid block outright — so reaching here means the row was edited around them.
    """
    global _vocab_cache
    now = time.monotonic()
    if _vocab_cache is not None and now - _vocab_cache[0] < _VOCAB_TTL_SECONDS:
        return _vocab_cache[1]

    vocab = SHIPPED
    try:
        # Imported lazily to avoid a circular import at module load and to keep this module
        # importable in contexts without a configured DB.
        from .database import async_session_maker
        from .models import DeploymentConfig

        # Raw on purpose: alarm intake opens Einsätze unattended, and `read_config`'s fallback on a
        # document broken elsewhere would type them with keywords the station did not choose.
        async with async_session_maker() as db:
            row = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
        cfg: Any = (row.config_json or {}) if row else {}
        block = cfg.get("alarmKeywords") if isinstance(cfg, dict) else None
        if block:
            try:
                vocab = parse(block)
            except InvalidVocabularyError as e:
                logger.error(
                    "deployment config alarmKeywords is invalid (%s) — classifying with the "
                    "shipped vocabulary instead. Fix it with `python -m app.admin_config load`.",
                    e,
                )
    except Exception as e:  # noqa: BLE001 — never let a config lookup break alarm intake
        logger.warning("Alarm vocabulary config lookup failed; using the shipped default: %s", e)

    _vocab_cache = (now, vocab)
    return vocab


def alarm_time(ts_create: int | None) -> datetime | None:
    """Divera's ``ts_create`` (unix seconds, UTC) as an aware datetime — the Alarmierungszeit.

    ``None`` for a missing or non-positive stamp: an incident opened from such an alarm keeps
    the server default and is marked as having no known alarm time, rather than inheriting
    epoch 0 or the moment the tablet was picked up.
    """
    if not ts_create or ts_create <= 0:
        return None
    try:
        return datetime.fromtimestamp(ts_create, tz=UTC)
    except (OverflowError, OSError, ValueError):
        logger.warning("Divera ts_create out of range: %r", ts_create)
        return None


def _einsatzart(title: str | None) -> str:
    """The part of an alarm title the keywords are matched against: up to the first comma.

    fwo-divera titles an alarm «Verunreinigung, Allschwilerstrasse» – Einsatzart, then the
    street (the Gemeinde for Nachbarhilfe) – and street names carry keywords: «Bahnhofstrasse»
    holds BAHN, «Kaibmattweg» holds BMA, every «…gasse» holds GAS. A title without a comma is
    matched whole. There is deliberately no whole-title retry when the Einsatzart matches
    nothing: that retry would hand exactly those alarms back to the street names.
    """
    return (title or "").partition(",")[0]


def detect_type(title: str, *, vocab: Vocabulary) -> str:
    """German display label for an alarm title. First keyword found in its Einsatzart wins.

    `vocab` is required rather than defaulted: a call site that forgot to resolve it would
    classify against the shipped words while the station runs its own, and nothing would say
    so. `await active_vocabulary()` is the one way to get it.
    """
    up = _einsatzart(title).upper()
    for keyword, category in vocab.keyword_to_category:
        if keyword in up:
            return category_label(category)
    return category_label(vocab.fallback_category)


def infer_priority(title: str, text: str | None = None, *, vocab: Vocabulary) -> str:
    """HIGH when a high-priority keyword is in the title's Einsatzart or the text, else LOW."""
    combined = f"{_einsatzart(title)} {text or ''}".upper()
    for keyword in vocab.high_priority_keywords:
        if keyword in combined:
            return "HIGH"
    return "LOW"


def parse_alarms_response(data: dict) -> list[DiveraWebhookPayload]:
    """Parse Divera /alarms into payloads, newest first, the closed ones included and the archived
    ones not. An item that cannot be an alarm (no id a pool row can hold) is logged and left out."""
    out: list[DiveraWebhookPayload] = []
    if not data.get("success"):
        logger.warning("Divera API returned success=false")
        return out
    items = data.get("data", {}).get("items", {})
    if isinstance(items, dict):
        items = list(items.values())
    for item in items:
        if not isinstance(item, dict):
            logger.warning("Divera listed something that is no alarm: %s", type(item).__name__)
            continue
        if item.get("archived"):
            continue
        try:
            out.append(
                DiveraWebhookPayload(
                    id=int(item.get("id", 0)),
                    number=item.get("foreign_id") or item.get("number") or None,
                    title=item.get("title", ""),
                    text=item.get("text", ""),
                    address=item.get("address", ""),
                    lat=item.get("lat"),
                    lng=item.get("lng"),
                    ts_create=item.get("ts_create") or item.get("date"),
                    ts_update=item.get("ts_update"),
                    closed=item.get("closed", False),
                )
            )
        except (ValueError, TypeError, OverflowError) as e:  # an id of 1e309 is «infinity» in JSON
            logger.warning("Failed to parse alarm: %s", e)
    out.sort(key=lambda a: a.ts_create or 0, reverse=True)
    return out


async def _incident_is_confirmed(db: AsyncSession, incident_id) -> bool:
    """True once an authenticated editor has actually opened the Einsatz.

    The line between «an incident exists» and «the station worked it». Nothing here may be
    overwritten by a late alerting-system edit after that point; before it, the pool row is
    just a mirror.
    """
    if incident_id is None:
        return False
    inc = await db.get(Incident, incident_id)
    return bool(inc and inc.editor_opened_at is not None)


def _brings_news(row: DiveraEmergency, payload: DiveraWebhookPayload) -> bool:
    """Whether a delivery of an alarm the pool already holds says anything the row does not."""
    return bool(
        (payload.ts_update and (row.ts_update or 0) < payload.ts_update)
        or (payload.ts_update and row.raw_payload_json is None)
        or (payload.number and not row.divera_number)
        or (payload.ts_create and not row.ts_create)
        or _brings_position(row, payload)
    )


def _opens_again(row: DiveraEmergency, payload: DiveraWebhookPayload) -> bool:
    """A newer version says that an alarm listed as closed is open: a new alarm for the board.

    Under the same `ts_update` it is not: the alarm's first delivery, arriving after the one that
    said «closed», reads exactly the same, and it must not ring for an alarm that is over."""
    return row.closed and not row.is_taken and not payload.closed and (payload.ts_update or 0) > (row.ts_update or 0)


def _brings_position(row: DiveraEmergency, payload: DiveraWebhookPayload) -> bool:
    """A point for the address the row holds without one. It may come without a new `ts_update`, but
    never from an older version."""
    return (
        (row.lat is None or row.lng is None)
        and payload.lat is not None
        and payload.lng is not None
        and (payload.ts_update or 0) >= (row.ts_update or 0)
        and " ".join((payload.address or "").split()) == " ".join((row.address or "").split())
    )


async def _lock_with_einsatz(db: AsyncSession, em: DiveraEmergency) -> None:
    """Lock the Einsatz that holds this pool row, then the row – the order an attach and a delete
    take them in – and read both again. One alarm per transaction (`fetch_and_upsert`), so no
    other row is held here. The row is locked only while the same Einsatz holds it: one that was
    attached or handed back in the meantime is tried again under its new Einsatz."""
    while True:
        holder = em.taken_incident_id
        if holder is not None:
            await db.get(Incident, holder, with_for_update=True, populate_existing=True)
        locked = await db.execute(
            select(DiveraEmergency)
            .where(DiveraEmergency.id == em.id, DiveraEmergency.taken_incident_id.is_not_distinct_from(holder))
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if locked.scalar_one_or_none() is not None:
            return
        await db.refresh(em)


async def upsert_emergency(db: AsyncSession, payload: DiveraWebhookPayload) -> DiveraEmergency | None:
    """Insert a new pool alarm or refresh an existing one if ts_update advanced.

    Returns the row if the alarm is *new* to the board, None for a known one (an update to a
    known alarm refreshes fields but is never a second alarm — dedupe by divera_id). One listed
    as closed that opens again is new, once (`_opens_again`).
    """
    from .alarms import lock_alarm_identity, lock_alarm_opening  # lazy — alarms imports this module's classifiers

    # both callers go on to `maybe_auto_open` in this transaction, so its lock comes first
    await lock_alarm_opening(db)
    await lock_alarm_identity(db, "divera", str(payload.id))
    values = {
        "divera_id": payload.id,
        "divera_number": payload.number,
        "title": payload.title or "(ohne Titel)",
        "text": payload.text,
        "address": payload.address,
        "lat": payload.lat,
        "lng": payload.lng,
        "ts_create": payload.ts_create,
        "ts_update": payload.ts_update,
        "raw_payload_json": payload.model_dump(),
    }
    inserted_id = (
        await db.execute(
            dialect_insert(db)(DiveraEmergency)
            .values(**values)
            .on_conflict_do_nothing(index_elements=["divera_id"])
            .returning(DiveraEmergency.id)
        )
    ).scalar_one_or_none()
    if inserted_id is not None:
        # Only the transaction that atomically claimed this Divera id may auto-open or push.
        return await db.get(DiveraEmergency, inserted_id)

    existing = (await db.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == payload.id))).scalar_one()
    if not _brings_news(existing, payload):
        return None  # a repeated delivery: no lock on a running Einsatz
    await _lock_with_einsatz(db, existing)
    # A row a KP Rück hand-over inserted first (api/alarms · _claim_divera_alarm) has no Divera
    # number or birth time yet. Both are the alarm's facts, not its words: filled whatever the
    # Einsatz's state – the Rapport and the statistics export read the number (Sol r1 S1).
    existing.divera_number = existing.divera_number or payload.number
    existing.ts_create = existing.ts_create or payload.ts_create

    # `is_taken` used to mean «a human decided to work this», which is why a taken row
    # was frozen against later Divera edits. Since alarms auto-open on arrival
    # (2026-08-02) every row is taken within seconds, and freezing on it would mean a
    # pool row could never be refreshed again — a corrected address from the dispatch
    # centre would simply never arrive. The question the guard actually wants to ask is
    # whether a person has worked the Einsatz, and `editor_opened_at` is what answers
    # that now. Until someone has, the mirror keeps mirroring.
    worked = await _incident_is_confirmed(db, existing.taken_incident_id)
    advanced = bool(payload.ts_update) and (existing.ts_update or 0) < (payload.ts_update or 0)
    # A row a hand-over inserted has held no Divera payload yet: this is Divera's own alarm, the
    # one KP Rück handed over (Sol r1/r2 on kp-front-X6). Its stamp goes on the row even on a
    # worked Einsatz, so the next poll measures against it. It is offered like an update – an
    # address the hand-over lacked, Divera's own words (Sol r4 S3) – unless a hand-over
    # correction was offered (waiting, folded or taken, Sol r5 S3): that one is newer than this
    # alarm. A delivery without a stamp waits.
    first_delivery = existing.raw_payload_json is None and bool(payload.ts_update)
    inc = await db.get(Incident, existing.taken_incident_id) if existing.taken_incident_id is not None else None
    if inc is not None and not (inc.is_open and await alarm_update.owns_alarm(db, inc, payload.id)):
        inc = None  # its alarm is another one, or it is over
    # Versions arrive out of order, and an older one may still bring news (the number): its point
    # is stale. Measured against the newest version seen – on a worked Einsatz the row's own stamp
    # stands still, the update offered there has the newest.
    newest_seen = max(existing.ts_update or 0, alarm_update.stamp(inc))
    position_is_fresh = (payload.ts_update or 0) >= newest_seen
    opens_again = _opens_again(existing, payload)
    # the mark says how the alarm arrived: closing one the board knows does not set it
    closed = existing.closed and (payload.closed or not advanced)
    if position_is_fresh and _brings_position(existing, payload):
        existing.lat, existing.lng = payload.lat, payload.lng
    if advanced and not worked:
        existing.title = payload.title or existing.title
        existing.text = payload.text
        existing.address = payload.address
        existing.lat = payload.lat
        existing.lng = payload.lng
        existing.ts_update = payload.ts_update
        existing.raw_payload_json = payload.model_dump()
    if first_delivery:
        existing.ts_update = payload.ts_update
        existing.raw_payload_json = payload.model_dump()
    if existing.closed != closed:
        existing.raw_payload_json = {**(existing.raw_payload_json or {}), "closed": closed}
    if opens_again:
        existing.received_at = datetime.now(UTC)
        existing.is_archived = False
        return existing
    # «Alarm aktualisiert»: an update of the alarm an open Einsatz was opened FROM waits on that
    # Einsatz for the crew's decision – worked or not, never applied by itself (app/alarm_update).
    # Once the mirror above stops, every poll sees the stamp as advanced again; `record` keeps
    # its own stamp and does nothing twice. An attached alarm's update stays a pool matter.
    # A position that came late is the one thing filled in without a decision (`fill_position`).
    if inc is not None:
        if position_is_fresh:
            await alarm_update.fill_position(db, inc, payload)
        if advanced and not (first_delivery and alarm_update.handover_answered(inc)):
            await alarm_update.record(db, inc, payload)
    return None


async def open_emergency(db: AsyncSession, em: DiveraEmergency) -> Incident:
    """Turn a pool alarm into its incident and mark the row taken. No guards, no config.

    The single place a `DiveraEmergency` becomes an `Incident` without a human: the poller
    (via `maybe_auto_open`) and the Einsatz-Link exchange (via `alarms.open_pooled_alarm`)
    both land here, so an alarm opened down either path is byte-identical. The pool row is
    kept and marked taken — the intake history still shows every alarm that ever arrived.
    Callers own the *decision* to open (guards, dedupe); this function only executes it.
    """
    from .alarms import create_incident_from_alarm

    inc = await create_incident_from_alarm(
        db,
        source="divera",
        source_ref=str(em.divera_id),
        divera_id=em.divera_id,
        title=em.title,
        text=em.text,
        address=em.address,
        lat=float(em.lat) if em.lat is not None else None,
        lng=float(em.lng) if em.lng is not None else None,
        priority=infer_priority(em.title, em.text, vocab=await active_vocabulary()),
        # The alarm's own time, not this moment: auto-open can trail the alarm by a poll
        # interval, and the pool row may have been waiting far longer than that. (#75)
        started_at=alarm_time(em.ts_create),
        started_at_source="alarm",
    )
    em.is_taken = True
    em.taken_incident_id = inc.id
    await audit.append_event(
        db,
        incident_id=inc.id,
        op_type="divera.update",
        source="divera",
        user_id=None,
        payload={"divera_id": em.divera_id, "auto": True},
    )
    return inc


#: How long after its start an Einsatz is still a plausible re-dispatch target. Matches the
#: dispatch pipeline's active-alarm timeout; an older open incident (unfinished rapport, days
#: later) must not hold a genuinely new alarm.
SPLIT_DISPATCH_WINDOW = timedelta(hours=4)


#: An alarm older than this opens no Einsatz by itself, whichever way it arrives (KP Rück attaches
#: none either): a provider that lists it for days, or a key entered late, would put a long finished
#: event on the Karte. It waits in the pool, where an editor can still open it. An alarm that was
#: closed before this app heard of it is listed for as long (api/divera · pool).
AUTO_OPEN_MAX_AGE = timedelta(hours=24)


def alarmed_at(em: DiveraEmergency) -> datetime:
    """When the alarm went out; for one without a time, when this app heard of it."""
    at = alarm_time(em.ts_create) or em.received_at
    return at if at.tzinfo else at.replace(tzinfo=UTC)  # SQLite returns it without a zone


def may_open_by_itself(em: DiveraEmergency, now: datetime) -> bool:
    """Whether a pool alarm may become an Einsatz without an editor – both auto-open paths ask it
    (`maybe_auto_open`, `alarms.open_pooled_alarm`): not past the age limit, and not one that was
    over when it arrived. An alarm without a time counts as new."""
    at = alarm_time(em.ts_create)
    return not em.closed and (at is None or at > now - AUTO_OPEN_MAX_AGE)


async def running_real_incident(db: AsyncSession, now: datetime) -> Incident | None:
    """The latest real Einsatz still running inside :data:`SPLIT_DISPATCH_WINDOW`, if any.

    The split-dispatch guard of both auto-open paths (`maybe_auto_open`, the Einsatz-Link's
    `alarms.open_pooled_alarm`) hangs off this. Running is `Incident.is_open` (status offen /
    in_arbeit, not archived): a closed Einsatz whose Rapport is still being written is no
    re-dispatch target. An Übung never is — a real alarm during a drill is a real Einsatz.
    """
    return (
        await db.execute(
            select(Incident)
            .where(
                Incident.is_archived.is_(False),
                Incident.status.in_(INCIDENT_ACTIVE_STATUSES),
                Incident.is_exercise.is_(False),
                Incident.started_at > now - SPLIT_DISPATCH_WINDOW,
            )
            .order_by(Incident.started_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


async def running_real_incidents(db: AsyncSession) -> list[Incident]:
    """Every real Einsatz still running inside :data:`SPLIT_DISPATCH_WINDOW`, OLDEST first (the
    same predicate as `running_real_incident`). The Einsatz-Link offers them while its alarm waits
    for the EL (api/incident_link · the «awaiting» answer), the oldest marked as the first."""
    return list(
        (
            await db.execute(
                select(Incident)
                .where(
                    Incident.is_archived.is_(False),
                    Incident.status.in_(INCIDENT_ACTIVE_STATUSES),
                    Incident.is_exercise.is_(False),
                    Incident.started_at > datetime.now(UTC) - SPLIT_DISPATCH_WINDOW,
                )
                .order_by(Incident.started_at.asc())
            )
        ).scalars()
    )


async def maybe_auto_open(db: AsyncSession, em: DiveraEmergency, now: datetime) -> Incident | None:
    """Open a NEW pool alarm into an incident, unless it is too old (`may_open_by_itself`) or the
    split guard holds it.

    An alarm becomes an Einsatz on arrival (decided 2026-08-02): a wizard between the crew
    and the Lage optimises for the record at the expense of the Einsatz, and it left every
    Einsatz-Link holder staring at «Einsatz nicht (mehr) verfügbar» until someone opened
    the alarm on a tablet. Correcting type/priority/position afterwards costs seconds.
    Incidents nobody attended are not silently counted: `editor_opened_at` stays NULL until
    an authenticated editor opens the workspace, and the stats export drops those.
    """
    if not may_open_by_itself(em, now):
        logger.info("Auto-open suppressed for Divera %s: too old – pooled", em.divera_id)
        return None
    # Split-dispatch guard — with the human take gone, this is now the ONLY thing standing
    # between a Nachalarm and a duplicate Einsatz. While an Einsatz is RUNNING, a new alarm is
    # far more likely a re-dispatch of the same Einsatz (Nachalarm, reworded group SMS —
    # 2026-07-15 Grenzweg 1) than a concurrent second incident. Opening it would split the
    # operational picture in two and misroute the re-dispatch's GPS milestones (which follow
    # `taken_incident_id`) into a duplicate nobody has open. Hold it in the pool instead — the
    # incoming-alarm banner offers both open AND attach, and attach is what keeps the
    # milestones together. What counts as running: `running_real_incident`. No other alarm opens
    # an Einsatz between this read and ours: `upsert_emergency` holds `alarms.lock_alarm_opening`.
    running = await running_real_incident(db, now)
    if running is not None:
        logger.info(
            "Auto-open suppressed for Divera %s: incident %s running — pooled for open/attach",
            em.divera_id,
            running.id,
        )
        return None
    return await open_emergency(db, em)


#: How long after a Divera alarm the poll keeps its fast (idle) cadence although an Einsatz now
#: runs: the crew answers «komme» / «komme nicht» in the first minutes, and at the running
#: cadence (120 s) the Anwesenheit's «Anrückend» would trail them by up to two minutes. Ten
#: minutes at 30 s instead of 120 s is ≤ 15 extra calls per alarm, from the server alone — the
#: devices still only read. After it, the running cadence applies as before.
RESPONSE_WINDOW_SECONDS = 10 * 60


async def response_window_open(db: AsyncSession, now: datetime) -> bool:
    """A Divera alarm went out within :data:`RESPONSE_WINDOW_SECONDS` — answers are arriving."""
    cutoff = int(now.timestamp()) - RESPONSE_WINDOW_SECONDS
    n = (
        await db.execute(select(func.count()).select_from(DiveraEmergency).where(DiveraEmergency.ts_create >= cutoff))
    ).scalar_one()
    return bool(n)


async def prune_responses(db: AsyncSession, now: datetime) -> int:
    """Clear stored Rückmeldungen nobody may read any more. Returns rows cleared.

    The answers say who said they would come to THIS Einsatz, and exist for that one purpose. So they go once the Einsatz is no longer open (closed, archived, or
    the incident deleted and the link nulled), and in any case
    :data:`divera_responses.RESPONSES_RETENTION_SECONDS` after the alarm (PRIVACY.md). The pool
    row itself — the alarm — stays: that is the intake history, and it is not personal.
    """
    from sqlalchemy import null, or_, update

    from .divera_responses import RESPONSES_RETENTION_SECONDS
    from .models import INCIDENT_ACTIVE_STATUSES

    cutoff_ts = int(now.timestamp()) - RESPONSES_RETENTION_SECONDS
    cutoff_dt = now - timedelta(seconds=RESPONSES_RETENTION_SECONDS)
    open_incidents = select(Incident.id).where(
        Incident.is_archived.is_(False), Incident.status.in_(INCIDENT_ACTIVE_STATUSES)
    )
    result = await db.execute(
        update(DiveraEmergency)
        .where(
            DiveraEmergency.responses_json.is_not(None),
            or_(
                DiveraEmergency.ts_create < cutoff_ts,
                DiveraEmergency.ts_create.is_(None) & (DiveraEmergency.received_at < cutoff_dt),
                DiveraEmergency.taken_incident_id.is_(None) & DiveraEmergency.is_taken.is_(True),
                DiveraEmergency.taken_incident_id.is_not(None)
                & DiveraEmergency.taken_incident_id.not_in(open_incidents),
            ),
        )
        # null(), not None: a JSON column renders a Python None as the JSON value 'null'
        .values(responses_json=null(), responses_at=None)
        .execution_options(synchronize_session=False)
    )
    # an UPDATE's result is a CursorResult; the plain Result type mypy sees has no rowcount
    return int(getattr(result, "rowcount", 0) or 0)


class DiveraApiError(Exception):
    """A Divera call failed, described WITHOUT the request URL.

    ⚠️ THE REASON THIS TYPE EXISTS. Divera authenticates with the key in the QUERY STRING
    (``?accesskey=…``); it takes it no other way, so the URL of every call this app makes to
    Divera *is* a secret. ``httpx.Response.raise_for_status`` renders that URL into its message:

        Client error '401 Unauthorized' for url '…/api/alarms?accesskey=<the key in plain text>'

    which went two places it must not. It reached any ``editor`` — a role BELOW the one the
    credential surface refuses — through the 502 body of ``POST /api/personnel/sync/preview``,
    and it reached the container log through ``scheduler._poll_divera``'s ``logger.exception``.
    Both matter more since the key became browser-settable: ``app/api/credentials`` promises an
    admin that a stored secret can never be read back, and ``app/credentials`` is built so that
    a stolen database dump yields nothing — a promise a log file undoes for free.

    So no Divera response is ever passed to ``raise_for_status``. :func:`check_response` is the
    single door, and it keeps the one thing worth keeping: the status code.
    """

    #: the HTTP status Divera answered with (None where the failure was not an answer)
    status_code: int | None = None


def check_response(response: httpx.Response) -> None:
    """``response.raise_for_status()`` minus the credential-bearing URL.

    Every outbound Divera call goes through this — see :class:`DiveraApiError` for why. The
    status code is the whole diagnosis anyway: 401/403 means the key is wrong or its scope
    changed, 429 means we are polling too hard, 5xx means Divera is having a day.
    """
    if response.is_success:
        return
    err = DiveraApiError(f"Divera antwortete mit HTTP {response.status_code}")
    # the code alone, as data — the scheduler backs off on 429 (scheduler · _poll_divera)
    err.status_code = response.status_code
    raise err


#: One poll at a time, the scheduler's or a tablet's «refresh»: the Rückmeldungen are written at the
#: end, and an older answer list must not land after a newer one. The app runs ONE uvicorn worker
#: (backend/start.sh), so an in-process lock is enough.
_poll_lock = asyncio.Lock()


async def fetch_and_upsert(db: AsyncSession) -> int:
    """Poll Divera /alarms once and upsert into the pool. Returns new-alarm count.

    Commits: each alarm is a transaction of its own. In one transaction for all, a tablet that
    attached an alarm meanwhile could fail on the locks of the others, and one alarm that could
    not be stored took every other one back with it. The first such error is raised at the END,
    when the rest is in – the caller reports the poll as failed, as before."""
    async with _poll_lock:
        return await _poll_once(db)


async def _poll_once(db: AsyncSession) -> int:
    if not credential("divera_access_key"):
        return 0
    url = f"{settings.divera_api_url}/alarms"
    # SSRF defence-in-depth: divera_api_url is config-driven (not user input), but pin it to
    # https so a mis-set value can't be aimed at an internal endpoint with our access key.
    # ⚠️ Both refusals RAISE (hunt 24.11.2026, ops-integrations F3): returning 0 here was
    # recorded as a healthy poll with no new alarms, and the System card showed the intake online
    # while it imported nothing. A successful, empty alarm list is the only «0».
    if urlsplit(url).scheme != "https":
        raise DiveraApiError("Divera-API-Adresse ist nicht https – Abruf übersprungen")
    async with httpx.AsyncClient(timeout=30.0) as client:
        r = await client.get(url, params={"accesskey": credential("divera_access_key")})
        check_response(r)
        data = r.json()
    if not isinstance(data, dict) or not data.get("success"):
        raise DiveraApiError("Divera hat den Abruf abgelehnt (success=false)")
    # The Rückmeldungen ride in this same response. Their status NAMES come from /pull/all, and
    # that fetch (≤ once per 6 h) happens HERE — before the upserts take their per-alarm locks,
    # never while holding them.
    responses = parse_responses_by_alarm(data)
    used = {sid for answers in responses.values() for sid in answers.values()}
    catalogue = await ensure_catalogue(used) if used else cached_catalogue()
    await active_vocabulary()  # warm: opening an Einsatz reads it on a second connection
    now = datetime.now(UTC)
    alarms = parse_alarms_response(data)
    poll = _sort_poll(alarms, await _pool_rows(db, [a.id for a in alarms]), now)
    new = 0
    failed: Exception | None = None

    async def store(alarm: DiveraWebhookPayload) -> bool:
        """One alarm in its own transaction; whether it is new to the board. The first new one is the
        only one that may open an Einsatz."""
        nonlocal new, failed
        try:
            is_new, _ = await take_in(db, alarm, now, may_open=new == 0)
            await db.commit()
            new += is_new
            _failed_at.pop(alarm.id, None)
            return is_new
        except Exception as e:  # raised below, once the others are in
            await db.rollback()
            logger.exception("Divera alarm %s could not be taken in", alarm.id)
            failed = failed or e
            _failed_at[alarm.id] = now
            return False
        finally:
            # another request may change the rows from here on, and the next alarm may meet them again
            db.expire_all()

    # Until one of them is in, the next that should open; then the newest, which only wait.
    queue = poll.new
    for _ in range(min(len(queue), settings.divera_poll_max_alarms)):
        if await store(queue.pop(0)) and new == 1:
            queue.sort(key=_newest_first)
    for alarm in [*poll.corrected, *poll.closed[: settings.divera_poll_max_alarms]]:
        await store(alarm)
    await store_responses(db, responses, catalogue)
    await db.commit()
    if failed is not None:
        raise failed
    return new


@dataclass(frozen=True)
class _Poll:
    """One answer of Divera, sorted against the pool (`_sort_poll`)."""

    #: open alarms the board does not know, in the order in which they should open
    new: list[DiveraWebhookPayload]
    #: alarms that were closed before the board heard of them, newest first
    closed: list[DiveraWebhookPayload]
    #: known alarms whose version here says something new
    corrected: list[DiveraWebhookPayload]


#: The alarms the last polls could not store, and when. Lost with a restart: then they are tried again.
_failed_at: dict[int, datetime] = {}
_NEVER = datetime.min.replace(tzinfo=UTC)


def _sort_poll(alarms: list[DiveraWebhookPayload], pooled: dict[int, DiveraEmergency], now: datetime) -> _Poll:
    """What one poll does with every alarm Divera lists, decided once and for one moment.

    The cap (`divera_poll_max_alarms`) counts only alarms that are new here: after an outage one poll
    does not take a whole storm at once, and a storm of known ones must not keep a missed one out. A
    known one is read whatever its age when it has news; the one query that finds them saves a
    transaction per known alarm. Closed ones have places of their own, and only those of the last day
    count: Divera lists a closed alarm until somebody archives it, which may be never.

    The order of `new` is the order of the missed alarms: the OLDER of two opens its Einsatz, as it
    would have on time, and the later one waits as its possible Nachalarm. After these come the alarms
    past `SPLIT_DISPATCH_WINDOW` or without a time, whose Einsatz would hold no other, and last the
    ones too old to open. When not all fit in, those that failed before come after the rest, so that
    some that always fail do not hold every place."""
    opens_after, recent_after = now - AUTO_OPEN_MAX_AGE, now - SPLIT_DISPATCH_WINDOW
    new: list[DiveraWebhookPayload] = []
    closed: list[DiveraWebhookPayload] = []
    corrected: list[DiveraWebhookPayload] = []
    for a in alarms:
        at = alarm_time(a.ts_create)
        row = pooled.get(a.id)
        if a.closed and (at is None or at <= opens_after):
            continue
        if row is not None and not _opens_again(row, a):
            if _brings_news(row, a):
                corrected.append(a)
        else:
            (closed if a.closed else new).append(a)

    for gone in _failed_at.keys() - {a.id for a in alarms}:
        del _failed_at[gone]
    crowded = len(new) > settings.divera_poll_max_alarms

    def opening_order(a: DiveraWebhookPayload) -> tuple[datetime, bool, bool, datetime]:
        at = alarm_time(a.ts_create)
        return (
            _failed_at.get(a.id, _NEVER) if crowded else _NEVER,
            at is not None and at <= opens_after,
            at is None or at <= recent_after,
            at or now,
        )

    return _Poll(new=sorted(new, key=opening_order), closed=sorted(closed, key=_newest_first), corrected=corrected)


def _newest_first(a: DiveraWebhookPayload) -> tuple[datetime, int]:
    """The sort key for alarms that only get listed; those that failed before come last."""
    return _failed_at.get(a.id, _NEVER), -(a.ts_create or 0)


async def _pool_rows(db: AsyncSession, divera_ids: Iterable[int]) -> dict[int, DiveraEmergency]:
    """The pool rows of these Divera alarms by Divera id. In batches: the Postgres driver takes at most
    32,767 parameters in one statement."""
    rows: dict[int, DiveraEmergency] = {}
    for ids in batched(divera_ids, 10_000):
        found = await db.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id.in_(ids)))
        rows |= {em.divera_id: em for em in found.scalars()}
    return rows


async def take_in(
    db: AsyncSession, alarm: DiveraWebhookPayload, now: datetime, *, may_open: bool = True
) -> tuple[bool, Incident | None]:
    """One delivery of an alarm, by the webhook or a poll: into the pool, opened as an Einsatz and
    announced when it is new. Returns whether it is, and its Einsatz. The caller commits.

    One that is over already is only listed: no Einsatz and no phone rings. `may_open=False`: it is
    announced and waits for an editor, because an earlier alarm of the same poll is in."""
    em = await upsert_emergency(db, alarm)
    if em is None:
        return False, None
    if em.closed:
        return True, None
    inc = await maybe_auto_open(db, em, now) if may_open else None
    await notify_new_alarm(db, tag=f"divera-{alarm.id}", target=None if inc else "divera")
    return True, inc


async def person_by_ucr(db: AsyncSession) -> dict[str, str]:
    """Divera user id → our personnel id, through the ``divera`` external identity the Mannschaft
    sync stores (and the deprecated ``personnel.divera_id`` for rows older than that table)."""
    from .models import Personnel, PersonnelExternalIdentity

    rows = await db.execute(
        select(PersonnelExternalIdentity.external_id, PersonnelExternalIdentity.personnel_id).where(
            PersonnelExternalIdentity.provider == "divera"
        )
    )
    out = {str(ext): str(pid) for ext, pid in rows.all()}
    legacy = await db.execute(select(Personnel.divera_id, Personnel.id).where(Personnel.divera_id.is_not(None)))
    for ucr, pid in legacy.all():
        out.setdefault(str(ucr), str(pid))
    return out


async def incident_answers(db: AsyncSession, incident_id: uuid.UUID, now: datetime) -> dict:
    """What an Einsatz's alarms were answered, merged (divera_responses · summarise): personnel ids
    and counts. Only alarms of the last RESPONSES_MAX_AGE_SECONDS count."""
    cutoff = now - timedelta(seconds=RESPONSES_MAX_AGE_SECONDS)
    blobs = (
        await db.execute(
            select(DiveraEmergency.responses_json)
            .where(
                DiveraEmergency.taken_incident_id == incident_id,
                DiveraEmergency.responses_json.is_not(None),
                (DiveraEmergency.ts_create >= int(cutoff.timestamp()))
                | (DiveraEmergency.ts_create.is_(None) & (DiveraEmergency.received_at >= cutoff)),
            )
            # oldest alarm first: summarise lets the newer one's answer win
            .order_by(func.coalesce(DiveraEmergency.ts_create, 0), DiveraEmergency.received_at)
        )
    ).scalars()
    return summarise([b for b in blobs.all() if b is not None])


async def store_responses(db: AsyncSession, responses: dict[int, dict[str, str]], catalogue: dict | None) -> int:
    """Record each known alarm's yes/no (app/divera_responses). Returns rows changed.

    Only alarms already in the pool are touched — an answer to an alarm this station never took
    in has nowhere to be shown. A poll that saw nothing new writes nothing. An answer whose status
    nobody can classify yet (the names list not loaded) leaves what was stored before, and so
    does every answer of a poll whose station overrides cannot be read (logged). Never
    raises: the answers are a convenience on top of the alarm intake, and must not be able to
    fail it.
    """
    if not responses:
        return 0
    from .personnel import load_divera_response_kinds

    try:
        # a SAVEPOINT: a failure here rolls back the answers only, never the alarms upserted above
        async with db.begin_nested():
            rows = await _pool_rows(db, responses)
            if not rows:
                return 0
            overrides = await load_divera_response_kinds(db)
            if overrides is None:
                # classified without the station's own readings, a «Komme» could overwrite what an
                # override had recorded as «kommt nicht» – so this poll stores no answers at all
                logger.error("Divera answers not stored: the stored roster.diveraResponses cannot be read")
                return 0
            roster = await person_by_ucr(db)
            now = datetime.now(UTC)
            changed = 0
            for em in rows.values():
                answers = responses[em.divera_id]
                if em.responses_json is not None and not resolvable(answers, catalogue, overrides):
                    continue
                blob = classify_answers(answers, catalogue, overrides, roster)
                if blob == em.responses_json:
                    continue
                em.responses_json = blob
                em.responses_at = now
                changed += 1
        return changed
    except Exception:  # see the docstring
        logger.warning("Storing Divera Rückmeldungen failed", exc_info=True)
        return 0
