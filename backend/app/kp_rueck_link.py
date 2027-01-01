"""The live link to KP Rück: an Einsatz and a card that are the same one follow each other.

The contract is ``app/live_link.py``, the whole picture docs/LIVE-LINK.md. ``KP_RUECK_LINK`` switches
it on, over the two connections that exist: what goes out uses ``KP_RUECK_ALARM_URL`` and its secret,
what comes in our alarm webhook secret. Never on the demo, on staging, or for an Übung.

* **Who connects:** this app asks (``tick``): every real Einsatz that runs, or ended within
  ``ASK_AFTER_END``, says its place and its alarms until KP Rück knows its card. KP Rück decides
  whether that is certain, or asks its people.
* **What goes out** is the whole state (``out_state``), on a change and as a sign of life. An Einsatz
  nobody used here says nothing, so KP Rück works as without KP Front.
* **What comes in** is kept whole in ``in_state``, and a device reads it with ``details``. An address and
  a contact change nothing here before a tap. Who is assigned in KP Rück is not present yet.
  «Verbindung lösen» takes all of it away.
* **Photos** are read from KP Rück after its state named them. One that is in no Verlauf row goes when
  KP Rück names it no more.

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
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import Text, and_, cast, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import defer

from . import live_link, storage
from .config import is_staging, settings
from .database import async_session_maker, dialect_insert
from .live_link import (
    Address,
    AlarmRef,
    Answer,
    Contact,
    Envelope,
    Person,
    Photo,
    Place,
    Report,
    Shared,
    State,
    Track,
    Verdict,
)
from .models import (
    INCIDENT_ACTIVE_STATUSES,
    DiveraEmergency,
    Incident,
    JournalEntry,
    KpRueckDelivery,
    KpRueckLink,
    Media,
    Personnel,
    PersonnelExternalIdentity,
)
from .schemas import (
    KpRueckAddress,
    KpRueckAssigned,
    KpRueckContact,
    KpRueckDetails,
    KpRueckLinkOut,
    KpRueckPhoto,
)

logger = logging.getLogger(__name__)

#: An Einsatz KP Rück does not know yet goes on asking this long after its end: KP Rück was away.
ASK_AFTER_END = timedelta(hours=24)

#: Photos read per run, so an Einsatz with many of them holds up nothing else.
PHOTOS_PER_TICK = 4
PHOTO_RETRY = timedelta(minutes=1)
#: The ``upload_id`` of a photo from KP Rück: it is never said back.
PHOTO_MARK = "rueck-"
_photo_wait: dict[uuid.UUID, datetime] = {}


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


async def _ids(db: AsyncSession, people: set[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    """The ids external systems gave these people («divera:123»)."""
    found: dict[uuid.UUID, list[str]] = {}
    if people:
        for row in await db.scalars(
            select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id.in_(people))
        ):
            found.setdefault(row.personnel_id, []).append(f"{row.provider}:{row.external_id}")
    return {person: sorted(ids)[: live_link.IDS_MAX] for person, ids in found.items()}


async def _as_person(db: AsyncSession, name: str) -> Person:
    """A name of this app as the link says it: with the roster's ids when one person has it."""
    people = (await db.scalars(select(Personnel.id).where(Personnel.display_name == name))).all()
    ids = await _ids(db, set(people)) if len(people) == 1 else {}
    return Person(name=name[:200], ids=ids.get(people[0], []) if ids else [])


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


async def _present(db: AsyncSession, attendance: dict[str, Any]) -> list[Person]:
    """Who is present now, a guest by name only, in the order of arrival."""
    here = {key: e for key, e in attendance.items() if isinstance(e, dict) and e.get("status") == "present"}
    ids = await _ids(db, {person for key in here if (person := _uuid(key)) is not None})
    people = []
    for key, entry in here.items():
        name = str(entry.get("displayNameSnapshot") or "").strip()
        if not name:
            continue
        stays = entry.get("intervals")
        stay = stays[-1] if isinstance(stays, list) and stays and isinstance(stays[-1], dict) else {}
        since = _time(stay.get("from")) or _time(entry.get("checkedInAt"))
        person = _uuid(key)
        people.append(Person(name=name[:200], ids=ids.get(person, []) if person else [], since=since))
    far = datetime.max.replace(tzinfo=UTC)
    return sorted(people, key=lambda person: (person.since or far, person.name))[:500]


async def _own_photos(db: AsyncSession, inc_id: uuid.UUID, said: list[str] | None) -> list[Photo]:
    """The photos a device counted in the Verlauf, without those from KP Rück."""
    wanted = [photo for value in said or [] if (photo := _uuid(value)) is not None]
    if not wanted:
        return []
    rows = await db.scalars(
        select(Media)
        .where(
            Media.incident_id == inc_id,
            Media.id.in_(wanted),
            Media.kind == "photo",
            or_(Media.upload_id.is_(None), Media.upload_id.not_like(f"{PHOTO_MARK}%")),
        )
        .order_by(Media.created_at, Media.id)
    )
    return [Photo(id=photo.id, at=_aware(photo.created_at)) for photo in rows][:500]


def _address(inc: Incident) -> Address | None:
    text = (inc.address or "").strip()[:1000]
    lat, lng = (None if axis is None else float(axis) for axis in (inc.lat, inc.lng))
    return Address(address=text, lat=lat, lng=lng) if text else None


def _contact(meta: dict[str, Any]) -> Contact:
    """The Kontaktperson of the Rapport. KP Rück keeps 50 characters of a number."""
    name, phone = (str(meta.get(key) or "").strip() for key in ("kontaktperson", "kontaktpersonTelefon"))
    return Contact(name=name[:500], phone=phone[:50])


def _tracks(link: KpRueckLink) -> dict[Shared, Track]:
    return {field: Track.model_validate(track) for field, track in (link.tracks or {}).items()}


def _keep_tracks(link: KpRueckLink, tracks: dict[Shared, Track]) -> None:
    link.tracks = {field: track.model_dump(mode="json") for field, track in tracks.items()}


def _keys(inc: Incident, meta: dict[str, Any], theirs: State | None) -> dict[Shared, tuple[str, str | None]]:
    """Both writings of the values both apps may write: ours, and theirs (None: KP Rück does not say)."""
    key = live_link.value_key
    return {
        "address": (key(_address(inc)), key(theirs.address) if theirs and theirs.address else None),
        "contact": (key(_contact(meta)), key(theirs.contact) if theirs and theirs.contact else None),
    }


async def _report_meta(db: AsyncSession, incident_id: uuid.UUID) -> dict[str, Any]:
    meta = await db.scalar(select(Incident.map_workspace_json["reportMeta"]).where(Incident.id == incident_id))
    return meta if isinstance(meta, dict) else {}


def _follow(link: KpRueckLink, inc: Incident, meta: dict[str, Any]) -> dict[Shared, Track]:
    """The tracks after this look at both apps' values. ``link`` is locked."""
    before = _tracks(link)
    tracks = {
        field: live_link.follow(field, before.get(field, Track()), mine, theirs)
        for field, (mine, theirs) in _keys(inc, meta, _state(link)).items()
    }
    if tracks != before:
        _keep_tracks(link, tracks)
    return tracks


async def out_state(
    db: AsyncSession, inc: Incident, link: KpRueckLink, meta: dict[str, Any], attendance: dict[str, Any]
) -> State:
    """What this app says about its Einsatz. ``meta`` and ``attendance`` are the workspace's."""
    summary = str(meta.get("summary") or "").strip()
    leader = str(meta.get("einsatzleiter") or link.shown_leader or "").strip()
    contact = _contact(meta)
    used = bool(summary or leader or attendance or inc.report_done_at or live_link.value_key(contact))
    tracks = _follow(link, inc, meta)
    state = State(
        address=_address(inc),
        contact=contact,
        refused={field: track.refused for field, track in sorted(tracks.items()) if track.refused},
        people=await _present(db, attendance),
        photos=await _own_photos(db, inc.id, link.photo_ids),
    )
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
        await _forget(db, link)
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
            await _forget(db, link)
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


async def _forget(db: AsyncSession, link: KpRueckLink) -> None:
    """Take away what came from KP Rück. What people typed or confirmed here stays."""
    link.in_state, link.in_version, link.in_at, link.tracks = None, 0, None, None
    await _drop_photos(db, link.incident_id, set())


async def _turn(db: AsyncSession, link: KpRueckLink, *, released: bool, turn: int) -> None:
    """«Verbindung lösen» or «Wieder verbinden», decided here or in KP Rück."""
    from .api.journal import append_system_row  # lazy: app.api imports this module

    link.released, link.turn = released, turn
    link.sent_digest, link.attempts, link.next_attempt_at = None, 0, None
    if released:
        await _forget(db, link)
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
        connected = list(
            await db.scalars(
                select(KpRueckLink.incident_id).where(
                    KpRueckLink.card_id.is_not(None), KpRueckLink.released.is_(False), KpRueckLink.in_state.is_not(None)
                )
            )
        )
        await db.commit()
    if not due and not connected:
        return
    async with httpx.AsyncClient(
        timeout=live_link.TIMEOUT_SECONDS, trust_env=False, follow_redirects=False, transport=transport
    ) as client:
        results = await asyncio.gather(*(_post(client, sent.envelope) for sent in due))
        for sent, result in zip(due, results, strict=True):
            async with factory() as db:
                await _settle(db, sent, result, at)
                await db.commit()
        await _sync_photos(factory, client, connected, at)


# ---------------------------------------------------------------- photos


async def _drop_photos(db: AsyncSession, incident_id: uuid.UUID, keep: set[uuid.UUID]) -> None:
    """Remove the photos KP Rück names no more, but none that somebody took into the Verlauf."""
    from .api.media import derived_keys  # lazy: app.api imports this module

    for photo in await db.scalars(
        select(Media).where(Media.incident_id == incident_id, Media.upload_id.like(f"{PHOTO_MARK}%"))
    ):
        if _uuid((photo.upload_id or "").removeprefix(PHOTO_MARK)) in keep or await _in_verlauf(db, photo):
            continue
        for key in (photo.storage_key, *derived_keys(photo.storage_key)):
            storage.delete_after_commit(db, key)
        await db.delete(photo)


async def _in_verlauf(db: AsyncSession, photo: Media) -> bool:
    row = select(JournalEntry.id).where(
        JournalEntry.incident_id == photo.incident_id, cast(JournalEntry.row_json, Text).contains(str(photo.id))
    )
    return await db.scalar(row.limit(1)) is not None


async def _sync_photos(
    factory: async_sessionmaker[AsyncSession], client: httpx.AsyncClient, incidents: list[uuid.UUID], now: datetime
) -> None:
    """Bring the photos from KP Rück in line with what it names. No transaction is open while one is read."""
    wanted: list[tuple[uuid.UUID, uuid.UUID, Photo]] = []
    async with factory() as db:
        for link in await db.scalars(select(KpRueckLink).where(KpRueckLink.incident_id.in_(incidents))):
            state = _state(link)
            if state is None or state.photos is None or link.card_id is None:
                continue
            await _drop_photos(db, link.incident_id, {photo.id for photo in state.photos})
            marks = select(Media.upload_id).where(
                Media.incident_id == link.incident_id, Media.upload_id.like(f"{PHOTO_MARK}%")
            )
            have = set(await db.scalars(marks))
            wanted += [(link.incident_id, link.card_id, p) for p in state.photos if f"{PHOTO_MARK}{p.id}" not in have]
        await db.commit()
    due = [entry for entry in wanted if _photo_wait.get(entry[2].id, now) <= now][:PHOTOS_PER_TICK]
    for incident_id, card_id, photo in due:
        _photo_wait[photo.id] = now + PHOTO_RETRY
        content = await _read_photo(client, card_id, photo.id)
        if content is not None and await _keep_photo(factory, incident_id, photo, content):
            _photo_wait.pop(photo.id, None)


async def _read_photo(client: httpx.AsyncClient, card_id: uuid.UUID, photo_id: uuid.UUID) -> bytes | None:
    try:
        response = await client.get(
            live_link.photo_url(settings.kp_rueck_alarm_url, card_id, photo_id),
            headers={"X-Webhook-Secret": settings.kp_rueck_alarm_secret},
        )
    except httpx.HTTPError as exc:
        logger.warning("KP Rück did not give a photo: %s", type(exc).__name__)
        return None
    return response.content if response.status_code == 200 else None


async def _keep_photo(
    factory: async_sessionmaker[AsyncSession], incident_id: uuid.UUID, photo: Photo, content: bytes
) -> bool:
    from .api.media import refuse_too_many_pixels, stored_extension  # lazy: app.api imports this module

    try:
        key = storage.new_key(f"media/{incident_id}", stored_extension("photo", "image/jpeg", content[:64]))
        await storage.aput_bytes(key, content)
        await refuse_too_many_pixels(key)
    except HTTPException as exc:
        logger.warning("A photo of KP Rück was not kept: %s", exc.status_code)
        return False
    async with factory() as db:
        storage.created_in_transaction(db, key)
        link = await db.get(KpRueckLink, incident_id, with_for_update=True)
        if link is None or link.released:
            await db.rollback()
            return False
        db.add(
            Media(
                incident_id=incident_id,
                kind="photo",
                storage_key=key,
                content_type="image/jpeg",
                upload_id=f"{PHOTO_MARK}{photo.id}",
            )
        )
        await db.commit()
    return True


async def photo_for_rueck(db: AsyncSession, incident_id: uuid.UUID, photo_id: uuid.UUID) -> Media | None:
    """A photo of a connected Einsatz that its state names, for KP Rück."""
    link = await db.get(KpRueckLink, incident_id)
    if not enabled() or link is None or link.released or link.card_id is None:
        return None
    named = await _own_photos(db, incident_id, link.photo_ids)
    return await db.get(Media, photo_id) if photo_id in {photo.id for photo in named} else None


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
            _follow(link, inc, await _report_meta(db, inc.id))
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


async def _look(
    db: AsyncSession, inc: Incident
) -> tuple[KpRueckLink, State, dict[Shared, Track], dict[Shared, Verdict]] | None:
    """The link with both apps' values judged, or None while nothing of KP Rück is here."""
    link = await db.get(KpRueckLink, inc.id, with_for_update=True, populate_existing=True)
    state = _state(link) if link is not None and not link.released else None
    if link is None or state is None or not enabled():
        return None
    meta = await _report_meta(db, inc.id)
    tracks = _follow(link, inc, meta)
    verdicts = {
        field: live_link.judge(field, tracks[field], mine, theirs or "", state.refused.get(field))
        for field, (mine, theirs) in _keys(inc, meta, state).items()
    }
    if verdicts["address"] == "refused" and state.address:
        # Decided in KP Rück: this Einsatz keeps its own, and the two say that they differ.
        tracks["address"] = tracks["address"].model_copy(update={"base": live_link.value_key(state.address)})
        _keep_tracks(link, tracks)
    return link, state, tracks, verdicts


async def details(db: AsyncSession, inc: Incident) -> KpRueckDetails | None:
    """What KP Rück says about this Einsatz, for a device that writes the record. Not for a link."""
    from .alarm_update import handover_pending  # lazy: app.alarm_update imports half the app

    looked = await _look(db, inc)
    if looked is None:
        return None
    link, state, tracks, verdicts = looked
    people = (await db.execute(select(Personnel.id, Personnel.display_name))).tuples().all()
    ids = await _ids(db, {person_id for person_id, _name in people})
    known = {person_id: Person(name=name, ids=ids.get(person_id, [])) for person_id, name in people}

    def here(person: Person) -> uuid.UUID | None:
        fits = [person_id for person_id, one in known.items() if live_link.same_person(person, one)]
        return fits[0] if len(fits) == 1 else None

    shown = KpRueckDetails(
        people=[KpRueckAssigned(name=p.name, personnel_id=here(p)) for p in state.people or []],
        vehicles=state.vehicles or [],
        photos=[
            KpRueckPhoto(id=photo.id, at=_aware(photo.created_at))
            for photo in await db.scalars(
                select(Media)
                .where(Media.incident_id == inc.id, Media.upload_id.like(f"{PHOTO_MARK}%"))
                .order_by(Media.created_at, Media.id)
            )
            if not await _in_verlauf(db, photo)
        ],
    )
    contact, track = state.contact, tracks["contact"]
    if contact and verdicts["contact"] in ("theirs", "refused", "both"):
        shown.contact = KpRueckContact(name=contact.name, phone=contact.phone, conflict=verdicts["contact"] == "both")
    elif contact and verdicts["contact"] == "same" and track.taken == live_link.value_key(contact):
        shown.contact_from_rueck_at = track.taken_at
    if state.address and verdicts["address"] != "same" and not handover_pending(inc):
        ask = verdicts["address"] in ("theirs", "both")
        there, mine = state.refused.get("address"), live_link.value_key(_address(inc))
        decided = tracks["address"].refused or (there and live_link.same_value("address", there, mine))
        if ask or decided:
            shown.address = KpRueckAddress(address=state.address.address, ask=ask, at=link.in_at)
    return shown


async def answer_shared(
    db: AsyncSession, inc: Incident, field: Shared, *, value: str, take: bool, user_id: uuid.UUID
) -> bool:
    """One tap on KP Rück's address or contact. False when it says something else by now. The contact
    itself is written by the device, like everything in the Rapport."""
    looked = await _look(db, inc)
    if looked is None:
        return False
    link, state, tracks, _verdicts = looked
    offered = state.address if field == "address" else state.contact
    said = offered.address if isinstance(offered, Address) else f"{offered.name}|{offered.phone}" if offered else None
    if offered is None or said != value:
        return False
    key = live_link.value_key(offered)
    if not take:
        tracks[field] = live_link.refuse(tracks[field], key)
    else:
        tracks[field] = live_link.take(key, datetime.now(UTC))
        if isinstance(offered, Address):
            await _take_address(db, inc, offered, user_id)
    _keep_tracks(link, tracks)
    return True


async def _take_address(db: AsyncSession, inc: Incident, there: Address, user_id: uuid.UUID) -> None:
    from . import audit  # lazy: app.api imports this module
    from .alarm_update import geocode
    from .api.journal import append_system_row

    before = {"address": inc.address, "lat": inc.lat, "lng": inc.lng}
    inc.address, inc.address_pin = there.address, None
    at = (there.lat, there.lng) if there.lat is not None and there.lng is not None else None
    if at is None:
        # KP Rück has no place for it: a guess, or no pin. The old one would be wrong.
        at = await geocode(there.address)
        inc.address_pin = "guess" if at else None
    inc.lat, inc.lng = at or (None, None)
    changed = {
        name: {"from": float(old) if name != "address" and old is not None else old, "to": getattr(inc, name)}
        for name, old in before.items()
    }
    await audit.append_event(
        db, incident_id=inc.id, op_type="meta.change", source="kp-rueck", user_id=user_id, payload={"fields": changed}
    )
    await append_system_row(db, inc.id, icon="arrow", text=f"Adresse aus KP Rück übernommen: {there.address}")


async def note_derived(
    db: AsyncSession,
    incident_id: uuid.UUID,
    *,
    report_open: int,
    leader: str | None,
    photos: list[uuid.UUID] | None,
) -> None:
    """What only a device can derive: how many details the Rapport misses, the Einsatzleiter drawn on
    the Lage while the Rapport names none, and the photos that stand in the Verlauf."""
    link = await db.get(KpRueckLink, incident_id, with_for_update=True, populate_existing=True)
    if link is not None:
        link.report_open, link.shown_leader = report_open, (leader or "").strip()[:200] or None
        if photos is not None:
            link.photo_ids = sorted(str(photo) for photo in photos)
