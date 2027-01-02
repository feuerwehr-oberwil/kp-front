"""The live link to KP Rück: the values both apps may write, and the people and photos.

``kp_rueck_link`` connects and carries the states; this half says what the devices get to see of them.

* **Address and contact** follow the shared rules (``live_link.judge``) on one ``Track`` each. Nothing of
  KP Rück enters the Einsatz before a tap (``answer``), and the first answer counts.
* **People:** who is assigned in KP Rück is shown, and not present yet.
* **Photos** of KP Rück are ordinary media with a mark (``PHOTO_MARK``). A tap puts one into the Verlauf
  (``take_photo``); one that nothing here uses goes when KP Rück names it no more.

Lock order as in ``kp_rueck_link``: the Einsatz, then the link.
"""

import asyncio
import hashlib
import logging
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from fastapi import HTTPException
from sqlalchemy import Text, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from . import live_link, storage
from .config import is_staging, settings
from .credentials import get as credential
from .database import async_session_maker
from .live_link import Address, Contact, Person, Photo, Shared, State, Track, Verdict
from .models import Incident, JournalEntry, KpRueckLink, Media, Personnel, PersonnelExternalIdentity
from .schemas import KpRueckAddress, KpRueckAssigned, KpRueckContact, KpRueckDetails, KpRueckPhoto

logger = logging.getLogger(__name__)

#: Photos read per run, so an Einsatz with many of them holds up no other one.
PHOTOS_PER_TICK = 4
PHOTO_RETRY = timedelta(minutes=1)
PHOTO_MAX_BYTES = 30 * 1024 * 1024
PHOTO_SECONDS = 60.0
#: The ``upload_id`` of a photo from KP Rück: it is never said back.
PHOTO_MARK = "rueck-"
_photo_wait: dict[uuid.UUID, datetime] = {}
#: A save whose newest edit is older than this was made without a connection.
LATE = timedelta(minutes=1)

Judged = dict[Shared, tuple[Track, Verdict]]


def enabled() -> bool:
    """Switched on with KP Rück's address, and not a staging copy: its database can be production's."""
    return bool(settings.kp_rueck_link) and bool(settings.kp_rueck_alarm_url) and not is_staging()


def key() -> str | None:
    """The link's own secret, None when it is the alarm secret stored in the Verwaltung: that one only
    makes alarms. The caller loaded the credentials."""
    return settings.kp_rueck_link if settings.kp_rueck_link != credential("alarm_webhook_secret") else None


def state_of(link: KpRueckLink) -> State | None:
    return State.model_validate(link.in_state) if link.in_state is not None else None


def aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


def time_of(value: object) -> datetime | None:
    try:
        at = datetime.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None
    return at if at is not None and at.tzinfo else None


def _uuid(value: str) -> uuid.UUID | None:
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


# ---------------------------------------------------------------- people


async def _ids(db: AsyncSession, people: Iterable[uuid.UUID]) -> dict[uuid.UUID, list[str]]:
    """The ids external systems gave these people («divera:123»)."""
    found: dict[uuid.UUID, list[str]] = {}
    for row in await db.scalars(
        select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id.in_(list(people)))
    ):
        found.setdefault(row.personnel_id, []).append(f"{row.provider}:{row.external_id}")
    return {person: sorted(ids)[: live_link.IDS_MAX] for person, ids in found.items()}


async def as_person(db: AsyncSession, name: str, attendance: dict[str, Any]) -> Person:
    """A name of this app as the link says it: with the roster's ids when one member has it, and no guest."""
    members = (await db.scalars(select(Personnel.id).where(Personnel.display_name == name))).all()
    guest = any(
        isinstance(entry, dict) and entry.get("displayNameSnapshot") == name and _uuid(person) not in members
        for person, entry in attendance.items()
    )
    ids = await _ids(db, members) if len(members) == 1 and not guest else {}
    return Person(name=name[:200], ids=ids.get(members[0], []) if ids else [])


def _stays(blocks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The blocks that began with an arrival. «Weiterer Block» splits a stay where the one before ends."""
    return [
        block
        for before, block in zip([None, *blocks], blocks, strict=False)
        if before is None
        or ((left := time_of(before.get("to"))) and (came := time_of(block.get("from"))) and came > left)
    ]


async def _present(db: AsyncSession, attendance: dict[str, Any]) -> list[Person]:
    """Who is present now, a guest by name only, in the order of arrival."""
    here = {person: e for person, e in attendance.items() if isinstance(e, dict) and e.get("status") == "present"}
    ids = await _ids(db, [found for person in here if (found := _uuid(person)) is not None])
    people = []
    for person, entry in here.items():
        name = str(entry.get("displayNameSnapshot") or "").strip()
        if not name:
            continue
        blocks = entry.get("intervals")
        stays = _stays([block for block in blocks if isinstance(block, dict)] if isinstance(blocks, list) else [])
        since = (time_of(stays[-1].get("from")) if stays else None) or time_of(entry.get("checkedInAt"))
        member = _uuid(person)
        people.append(
            Person(name=name[:200], ids=ids.get(member, []) if member else [], since=since, stay=max(len(stays), 1))
        )
    far = datetime.max.replace(tzinfo=UTC)
    return sorted(people, key=lambda person: (person.since or far, person.name))[:500]


# ---------------------------------------------------------------- address and contact


def _address(inc: Incident) -> Address | None:
    """None without an address."""
    text = (inc.address or "").strip()[:1000]
    lat, lng = (None if axis is None else float(axis) for axis in (inc.lat, inc.lng))
    return Address(address=text, lat=lat, lng=lng, rough=inc.address_pin == "guess") if text else None


def _contact(meta: dict[str, Any]) -> Contact:
    """The Kontaktperson of the Rapport. KP Rück keeps 50 characters of a number."""
    name, phone = (str(meta.get(part) or "").strip() for part in ("kontaktperson", "kontaktpersonTelefon"))
    return Contact(name=name[:500], phone=phone[:50], none=bool(meta.get("kontaktpersonNone")) and not (name or phone))


async def report_meta(db: AsyncSession, incident_id: uuid.UUID) -> dict[str, Any]:
    meta = await db.scalar(select(Incident.map_workspace_json["reportMeta"]).where(Incident.id == incident_id))
    return meta if isinstance(meta, dict) else {}


def follow(link: KpRueckLink, inc: Incident, meta: dict[str, Any], at: datetime | None) -> Judged:
    """Look at both apps' values: what changed here gets its mark, and each is judged. ``link`` is locked.
    ``at``: when a change that is found now was made, None when nobody knows.
    Called before a new state of KP Rück is taken and after it, so a change here knows what it knew."""
    theirs = state_of(link)
    before = {field: Track.model_validate(track) for field, track in (link.tracks or {}).items()}
    found: Judged = {}
    mine: dict[Shared, Address | Contact] = {"address": _address(inc) or Address(address=""), "contact": _contact(meta)}
    for field, value in mine.items():
        found[field] = live_link.follow(before.get(field), value, getattr(theirs, field) if theirs else None, at)
    _keep(link, {field: track for field, (track, _verdict) in found.items()})
    return found


def _keep(link: KpRueckLink, tracks: dict[Shared, Track]) -> None:
    kept = {field: track.model_dump(mode="json") for field, track in tracks.items()}
    if kept != link.tracks:
        link.tracks = kept


async def saved_late(db: AsyncSession, inc: Incident, workspace: dict[str, Any], edited_at: datetime | None) -> None:
    """A device saved what it typed without a connection: a contact in it was typed earlier, and nobody knows
    when. ``inc`` is locked."""
    if not enabled() or edited_at is None or datetime.now(UTC) - aware(edited_at) < LATE:
        return
    link = await db.get(KpRueckLink, inc.id, with_for_update=True, populate_existing=True)
    if link is not None:
        meta = workspace.get("reportMeta")
        follow(link, inc, meta if isinstance(meta, dict) else {}, None)


async def out_fields(
    db: AsyncSession, inc: Incident, link: KpRueckLink, meta: dict[str, Any], attendance: dict[str, Any], now: datetime
) -> dict[str, Any]:
    """The shared values, who is present and the photos, for ``State``."""
    judged = follow(link, inc, meta, now)
    address, contact = _address(inc), _contact(meta)
    return {
        "address": address and address.model_copy(update={"mark": judged["address"][0].value.mark}),
        "contact": contact.model_copy(update={"mark": judged["contact"][0].value.mark}),
        "people": await _present(db, attendance),
        "photos": await _own_photos(db, inc.id),
    }


def _rev(track: Track, theirs: Address | Contact) -> str:
    """Names what was shown: both values, and whether it was still a question. So a late answer to one that was
    decided meanwhile is refused."""
    both = "".join(value.model_dump_json(exclude={"mark"}) for value in (track.value, theirs))
    return hashlib.sha256(f"{both}{live_link.judge(track.value, theirs) == 'apart'}".encode()).hexdigest()[:16]


# ---------------------------------------------------------------- the devices


async def _look(db: AsyncSession, inc: Incident, now: datetime) -> tuple[KpRueckLink, State, Judged] | None:
    """The link with both apps' values judged, or None while nothing of KP Rück is here."""
    link = await db.get(KpRueckLink, inc.id, with_for_update=True, populate_existing=True)
    state = state_of(link) if link is not None and not link.released else None
    if link is None or state is None or not enabled():
        return None
    return link, state, follow(link, inc, await report_meta(db, inc.id), now)


async def details(db: AsyncSession, inc: Incident) -> KpRueckDetails | None:
    """What KP Rück says about this Einsatz, for a device that writes the record. Not for a link."""
    from .alarm_update import handover_pending  # lazy: app.alarm_update imports half the app

    looked = await _look(db, inc, datetime.now(UTC))
    if looked is None:
        return None
    _link, state, judged = looked
    taken = {photo.id: photo.at for photo in state.photos or []}
    shown = KpRueckDetails(
        people=await _assigned(db, state.people or []),
        vehicles=state.vehicles or [],
        photos=sorted(
            (
                KpRueckPhoto(id=photo.id, at=taken.get(source))
                for photo, source in await _rueck_photos(db, inc.id, used=False)
            ),
            key=lambda photo: photo.at or datetime.max.replace(tzinfo=UTC),
        ),
    )
    track, verdict = judged["contact"]
    if (contact := state.contact) and verdict in ("theirs", "both", "apart"):
        shown.contact = KpRueckContact(
            name=contact.name,
            phone=contact.phone,
            conflict=verdict == "both",
            ask=verdict != "apart",
            at=contact.mark.when,
            rev=_rev(track, contact),
        )
    elif track.taken_at:
        shown.contact_from_rueck, shown.contact_from_rueck_at = True, track.value.mark.when
    track, verdict = judged["address"]
    if state.address and verdict in ("theirs", "both", "apart") and not handover_pending(inc):
        there = state.address
        ours = _address(inc)
        pin_only = ours is not None and live_link.same_value(ours.model_copy(update={"lat": None}), there)
        shown.address = KpRueckAddress(
            address=there.address,
            ask=verdict != "apart",
            at=there.mark.when,
            moved_m=round(live_link.metres(ours, there)) if ours and pin_only else None,
            rev=_rev(track, there),
        )
    return shown


async def _assigned(db: AsyncSession, people: list[Person]) -> list[KpRueckAssigned]:
    """Who of the Mannschaftsliste each one is, by an id both apps have."""
    members: dict[str, uuid.UUID] = {}
    wanted = {one for person in people for one in person.ids}
    if wanted:
        for row in await db.scalars(select(PersonnelExternalIdentity)):
            if (one := f"{row.provider}:{row.external_id}") in wanted:
                members[one] = row.personnel_id
    shown = []
    for person in people:
        fits = {members[one] for one in person.ids if one in members}
        shown.append(
            KpRueckAssigned(name=person.name, ref=person.ref, personnel_id=fits.pop() if len(fits) == 1 else None)
        )
    return shown


async def answer(
    db: AsyncSession, inc: Incident, field: Shared, *, rev: str, take: bool, user_id: uuid.UUID, source: str
) -> bool:
    """One tap on KP Rück's address or contact; ``inc`` is locked. The value and the answer are one
    change. False when the question is another one by now, or was answered."""
    now = datetime.now(UTC)
    looked = await _look(db, inc, now)
    if looked is None:
        return False
    link, state, judged = looked
    track, verdict = judged[field]
    there = state.address if field == "address" else state.contact
    # Kept apart, each app keeps its own: only «Übernehmen» is left to say.
    open_to = ("theirs", "both", "apart") if take else ("theirs", "both")
    if there is None or verdict not in open_to or _rev(track, there) != rev:
        return False
    if not take:
        track = live_link.keep(track, there)
    else:
        track = live_link.take(track, there, now)
        if isinstance(there, Address):
            await _take_address(db, inc, there, user_id)
        else:
            await _take_contact(db, inc, there, user_id, source)
    _keep(link, {name: one for name, (one, _verdict) in judged.items()} | {field: track})
    return True


async def _take_contact(db: AsyncSession, inc: Incident, there: Contact, user_id: uuid.UUID, source: str) -> None:
    from .incident_service import apply_workspace_put  # lazy: it imports half the app
    from .schemas import WorkspacePut

    stored = inc.map_workspace_json if isinstance(inc.map_workspace_json, dict) else {}
    meta = {
        name: value
        for name, value in (stored.get("reportMeta") or {}).items()
        if name not in ("kontaktperson", "kontaktpersonTelefon", "kontaktpersonNone")
    }
    filled = {"kontaktperson": there.name.strip(), "kontaktpersonTelefon": there.phone.strip()}
    meta |= {name: value for name, value in filled.items() if value}
    if there.none:
        meta["kontaktpersonNone"] = True
    body = WorkspacePut.model_construct(workspace={**stored, "reportMeta": meta}, base_rev=inc.workspace_rev)
    await apply_workspace_put(db, inc.id, body, user_id=user_id, source=source, inc=inc)


async def _take_address(db: AsyncSession, inc: Incident, there: Address, user_id: uuid.UUID) -> None:
    from . import audit  # lazy: app.api imports this module
    from .alarm_update import geocode
    from .api.journal import append_system_row

    before = {"address": inc.address, "lat": inc.lat, "lng": inc.lng}
    inc.address, inc.address_pin = there.address, "guess" if there.rough else None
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


# ---------------------------------------------------------------- photos


async def _photo_rows(db: AsyncSession, incident_id: uuid.UUID) -> list[dict[str, Any]]:
    """The rows of the Verlauf with a photo, as a device shows them (src/lib/journalStore · foldJournalRows).
    A photo from the camera has its address in a later row only: the upload patches it in."""
    mine, patches = JournalEntry.incident_id == incident_id, JournalEntry.row_json.has_key("patchOf")
    photo = cast(JournalEntry.row_json, Text).contains("/api/media/")
    patched = select(JournalEntry.row_json["patchOf"].as_string()).where(mine, patches, photo)
    found = await db.scalars(
        select(JournalEntry.row_json)
        .where(mine, or_(photo, patches, JournalEntry.client_id.in_(patched)))
        .order_by(JournalEntry.seq)
    )
    rows = found.all()
    shown = {str(row.get("id")): dict(row) for row in rows if not row.get("patchOf")}
    for patch in rows:
        if (row := shown.get(str(patch.get("patchOf")))) is not None:
            row |= {name: patch[name] for name in ("photoUrl", "photoUrls", "retracted") if name in patch}
            if time_of(patch.get("atEdit")) is not None:
                row["at"] = patch["atEdit"]
    return list(shown.values())


async def _own_photos(db: AsyncSession, incident_id: uuid.UUID) -> list[Photo]:
    """The photos the Verlauf and the Beilagen show, without those from KP Rück. Read here and not from a
    device, so no device with an old Verlauf can take one away."""
    from .incident_archive import beilage_ids  # lazy: it imports half the app

    at: dict[uuid.UUID, datetime | None] = {}
    for row in await _photo_rows(db, incident_id):
        urls = [] if row.get("retracted") else row.get("photoUrls") or [row.get("photoUrl")]
        for url in urls:
            if isinstance(url, str) and (photo := _uuid(url.removeprefix("/api/media/"))) is not None:
                at.setdefault(photo, time_of(row.get("at")))
    attachments = await db.scalar(select(Incident.map_workspace_json["attachments"]).where(Incident.id == incident_id))
    if isinstance(attachments, list):
        for one in attachments:
            for name in beilage_ids({"attachments": [one]}):
                if (photo := _uuid(name)) is not None:
                    at.setdefault(photo, time_of(one.get("at")))
    if not at:
        return []
    found = await db.scalars(
        select(Media)
        .where(
            Media.incident_id == incident_id,
            Media.id.in_(at),
            Media.kind == "photo",
            or_(Media.upload_id.is_(None), Media.upload_id.not_like(f"{PHOTO_MARK}%")),
        )
        .order_by(Media.created_at, Media.id)
    )
    return [Photo(id=photo.id, at=at[photo.id]) for photo in found]


async def _rueck_photos(
    db: AsyncSession, incident_id: uuid.UUID, *, used: bool | None = None
) -> list[tuple[Media, uuid.UUID]]:
    """The photos from KP Rück with their ids there. ``used``: the Verlauf or anything else of the
    Einsatz names them, also a row that was taken back."""
    photo = cast(Media.id, Text)
    named = or_(
        select(JournalEntry.id)
        .where(JournalEntry.incident_id == incident_id, cast(JournalEntry.row_json, Text).contains(photo))
        .exists(),
        select(Incident.id)
        .where(Incident.id == incident_id, cast(Incident.map_workspace_json, Text).contains(photo))
        .exists(),
    )
    query = select(Media).where(Media.incident_id == incident_id, Media.upload_id.like(f"{PHOTO_MARK}%"))
    if used is not None:
        query = query.where(named if used else ~named)
    return [
        (one, source)
        for one in await db.scalars(query.order_by(Media.created_at, Media.id))
        if (source := _uuid((one.upload_id or "").removeprefix(PHOTO_MARK))) is not None
    ]


async def _drop_photos(db: AsyncSession) -> None:
    """Remove the photos KP Rück names no more, also after «Verbindung lösen», but none that the Einsatz
    uses. Holds the Einsatz like ``take_photo``: a tap at the same moment comes before this or after it."""
    from .api.media import derived_keys  # lazy: app.api imports this module

    marked = select(Media.incident_id).where(Media.upload_id.like(f"{PHOTO_MARK}%")).distinct()
    for incident_id in (await db.scalars(marked)).all():
        unused = {source for _photo, source in await _rueck_photos(db, incident_id, used=False)}
        if not unused - await _named(db, incident_id):
            continue
        await _hold(db, incident_id)
        keep = await _named(db, incident_id)
        for photo, source in await _rueck_photos(db, incident_id, used=False):
            if source in keep:
                continue
            for one in (photo.storage_key, *derived_keys(photo.storage_key)):
                storage.delete_after_commit(db, one)
            await db.delete(photo)
        await db.commit()


async def _named(db: AsyncSession, incident_id: uuid.UUID) -> set[uuid.UUID]:
    """The photos KP Rück names for this Einsatz now."""
    link = await db.get(KpRueckLink, incident_id, populate_existing=True)
    state = state_of(link) if link is not None and not link.released else None
    return {photo.id for photo in state.photos or []} if state else set()


async def take_photo(db: AsyncSession, inc: Incident, photo_id: uuid.UUID) -> bool:
    """One tap puts a photo of KP Rück into the Verlauf, once however often it is tapped; ``inc`` is
    locked. False when it is gone."""
    from .api.journal import append_system_row  # lazy: app.api imports this module

    photo = await db.get(Media, photo_id, populate_existing=True)
    if photo is None or photo.incident_id != inc.id or not (photo.upload_id or "").startswith(PHOTO_MARK):
        return False
    link = await db.get(KpRueckLink, inc.id)
    state = state_of(link) if link else None
    at = (
        next((one.at for one in (state.photos or []) if f"{PHOTO_MARK}{one.id}" == photo.upload_id), None)
        if state
        else None
    )
    await append_system_row(
        db,
        inc.id,
        icon="photo",
        text="Foto aus KP Rück",
        at=at,
        row_id=photo.upload_id,
        photo_urls=[f"/api/media/{photo.id}"],
    )
    return True


async def photo_tick(
    factory: async_sessionmaker[AsyncSession] | None = None,
    *,
    now: datetime | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> None:
    """Bring the photos from KP Rück in line with what it names. A job of its own, so a slow photo holds up
    no state. No transaction is open while one is read."""
    from .alarms import is_demo_deployment  # lazy: app.alarms is imported by half the app

    if not enabled():
        return
    factory, now = factory or async_session_maker, now or datetime.now(UTC)
    wanted: list[tuple[uuid.UUID, uuid.UUID, Photo]] = []
    async with factory() as db:
        if await is_demo_deployment(db):
            return
        await _drop_photos(db)
        connected = await db.execute(
            select(KpRueckLink.incident_id, KpRueckLink.card_id, KpRueckLink.in_state["photos"]).where(
                KpRueckLink.card_id.is_not(None), KpRueckLink.released.is_(False), KpRueckLink.in_state.is_not(None)
            )
        )
        for incident_id, card_id, photos in connected.tuples().all():
            if card_id is None or photos is None:
                continue
            named = [Photo.model_validate(photo) for photo in photos]
            have = {source for _photo, source in await _rueck_photos(db, incident_id)}
            wanted += [(incident_id, card_id, photo) for photo in named if photo.id not in have]
    due = [entry for entry in wanted if _photo_wait.get(entry[2].id, now) <= now][:PHOTOS_PER_TICK]
    if not due:
        return
    async with httpx.AsyncClient(
        timeout=live_link.TIMEOUT_SECONDS, trust_env=False, follow_redirects=False, transport=transport
    ) as client:
        for incident_id, card_id, photo in due:
            _photo_wait[photo.id] = now + PHOTO_RETRY
            content = await _read_photo(client, card_id, photo.id)
            if content is not None and await _keep_photo(factory, incident_id, photo, content):
                _photo_wait.pop(photo.id, None)


async def _hold(db: AsyncSession, incident_id: uuid.UUID) -> None:
    await db.execute(select(Incident.id).where(Incident.id == incident_id).with_for_update(read=True, key_share=True))


async def _read_photo(client: httpx.AsyncClient, card_id: uuid.UUID, photo_id: uuid.UUID) -> bytes | None:
    url = live_link.photo_url(settings.kp_rueck_alarm_url, card_id, photo_id)
    content = bytearray()
    try:
        async with (
            asyncio.timeout(PHOTO_SECONDS),
            client.stream("GET", url, headers={"X-Webhook-Secret": settings.kp_rueck_link}) as response,
        ):
            if response.status_code != 200:
                return None
            async for chunk in response.aiter_bytes():
                content += chunk
                if len(content) > PHOTO_MAX_BYTES:
                    logger.warning("A photo of KP Rück was not kept: too large")
                    return None
    except (httpx.HTTPError, TimeoutError) as exc:
        logger.warning("KP Rück did not give a photo: %s", type(exc).__name__)
        return None
    return bytes(content)


async def _keep_photo(
    factory: async_sessionmaker[AsyncSession], incident_id: uuid.UUID, photo: Photo, content: bytes
) -> bool:
    from .api.media import refuse_too_many_pixels, stored_extension  # lazy: app.api imports this module

    try:
        stored = storage.new_key(f"media/{incident_id}", stored_extension("photo", "image/jpeg", content[:64]))
        await storage.aput_bytes(stored, content)
        await refuse_too_many_pixels(stored)
    except HTTPException as exc:
        logger.warning("A photo of KP Rück was not kept: %s", exc.status_code)
        return False
    async with factory() as db:
        storage.created_in_transaction(db, stored)
        await _hold(db, incident_id)
        mark = f"{PHOTO_MARK}{photo.id}"
        have = select(func.count()).where(Media.incident_id == incident_id, Media.upload_id == mark)
        if photo.id not in await _named(db, incident_id) or await db.scalar(have):
            await db.rollback()
            return False
        db.add(
            Media(incident_id=incident_id, kind="photo", storage_key=stored, content_type="image/jpeg", upload_id=mark)
        )
        await db.commit()
    return True


async def photo_for_rueck(db: AsyncSession, incident_id: uuid.UUID, photo_id: uuid.UUID) -> Media | None:
    """A photo of a connected Einsatz that its state names, for KP Rück. The caller loaded the credentials."""
    link = await db.get(KpRueckLink, incident_id)
    if not enabled() or link is None or link.released or link.withdrawn or link.card_id is None:
        return None
    named = {photo.id for photo in await _own_photos(db, incident_id)}
    return await db.get(Media, photo_id) if photo_id in named else None
