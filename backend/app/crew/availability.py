"""Is somebody available? A planned absence beats what they set by hand with an end, that beats the
phone's fence, that beats the default (available).

What they set by hand without an end and the fence are the same strength: the newer one holds. So a
tap counts at once, and the fence takes over when the phone next crosses it.

⚠️ This never decides who rings. An alarm rings everybody the station put on the list.
"""

import hashlib
import uuid
from collections import defaultdict
from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import dialect_insert, execute_dml
from ..models import Personnel
from ..schemas import HomeArea
from . import people, press
from .auth import Member
from .models import CrewAbsence, CrewDevice, CrewStatus
from .schemas import (
    AbsenceIn,
    AbsenceOut,
    AvailabilityOut,
    GroupAvailability,
    PersonAvailability,
    StatusIn,
    StatusOut,
)

MAX_ABSENCES = 50


def resolve(row: CrewStatus | None, absences: list[CrewAbsence], *, fence: bool, now: datetime) -> StatusOut:
    """``fence`` = one of the person's phones still watches its location. Without it the last «out»
    would stand for ever."""
    absences = sorted((a for a in absences if a.ends_at > now), key=lambda a: a.starts_at)
    listed = [AbsenceOut.model_validate({"id": a.id, "from": a.starts_at, "to": a.ends_at}) for a in absences]
    running = [a for a in absences if a.starts_at <= now]
    if running:
        return StatusOut(
            available=False,
            source="absence",
            since=min(a.starts_at for a in running),
            until=max(a.ends_at for a in running),
            absences=listed,
        )
    if row is not None:
        manual, location = row.manual, row.location if fence else None
        if manual is not None and row.manual_until is not None:
            if row.manual_until > now:
                return StatusOut(
                    available=manual, source="manual", since=row.manual_at, until=row.manual_until, absences=listed
                )
            manual = None
        if manual is not None and location is not None and row.manual_at and row.location_at:
            if row.location_at > row.manual_at:
                manual = None
            else:
                location = None
        if manual is not None:
            return StatusOut(available=manual, source="manual", since=row.manual_at, until=None, absences=listed)
        if location is not None:
            return StatusOut(available=location, source="location", since=row.location_at, until=None, absences=listed)
    return StatusOut(available=True, source="default", since=None, until=None, absences=listed)


async def of_people(db: AsyncSession, person_ids: list[uuid.UUID]) -> dict[uuid.UUID, StatusOut]:
    rows = {
        r.person_id: r
        for r in (
            await db.execute(
                select(CrewStatus).where(CrewStatus.person_id.in_(person_ids)).execution_options(populate_existing=True)
            )
        ).scalars()
    }
    absences: dict[uuid.UUID, list[CrewAbsence]] = defaultdict(list)
    for a in (await db.execute(select(CrewAbsence).where(CrewAbsence.person_id.in_(person_ids)))).scalars():
        absences[a.person_id].append(a)
    phones = (await db.execute(people.live_phones().where(CrewDevice.person_id.in_(person_ids)))).scalars()
    fenced = {d.person_id for d in phones if d.checks.get("location")}
    now = datetime.now(UTC)
    return {p: resolve(rows.get(p), absences[p], fence=p in fenced, now=now) for p in person_ids}


async def of_member(db: AsyncSession, member: Member) -> StatusOut:
    return (await of_people(db, [member.person.id]))[member.person.id]


async def words(
    db: AsyncSession, person_ids: list[uuid.UUID]
) -> tuple[dict[uuid.UUID, StatusOut], dict[uuid.UUID, bool | None]]:
    """The status of these people, and whether that makes them available.

    Somebody without a phone who never said anything is «unknown» (None), not available: the default is
    for people who use the app.
    """
    phones = {d.person_id for d in (await db.execute(people.live_phones())).scalars()}
    status_of = await of_people(db, person_ids)
    return status_of, {p: s.available if s.source != "default" or p in phones else None for p, s in status_of.items()}


async def overview(db: AsyncSession, member: Member) -> AvailabilityOut:
    """Who is there. ⚠️ The names go to an officer only."""
    roster = dict(
        (
            await db.execute(
                select(Personnel.id, Personnel.display_name)
                .where(Personnel.is_active.is_(True))
                .order_by(Personnel.display_name)
            )
        )
        .tuples()
        .all()
    )
    status_of, word = await words(db, list(roster))
    groups = await people.groups(db)
    officer = any(g.officers and member.person.id in g.members for g in groups)
    counts = []
    for g in groups:
        if g.kind == "alarm":
            said = [word[p] for p in g.members]
            counts.append(
                GroupAvailability(
                    key=g.key,
                    name=g.name,
                    short=g.short,
                    available=said.count(True),
                    away=said.count(False),
                    unknown=said.count(None),
                )
            )
    named = [
        PersonAvailability(
            person_id=p, name=name, available=word[p], since=status_of[p].since, until=status_of[p].until
        )
        for p, name in roster.items()
    ]
    return AvailabilityOut(groups=counts, people=named if officer else None)


def home_area_version(area: HomeArea | None) -> str | None:
    return hashlib.sha256(area.model_dump_json().encode()).hexdigest()[:16] if area else None


async def put(db: AsyncSession, member: Member, body: StatusIn) -> None:
    """Store one source's word. An older one that arrives late changes nothing."""
    # The tap and the fence can write their first word at the same moment.
    await db.execute(dialect_insert(db)(CrewStatus).values(person_id=member.person.id).on_conflict_do_nothing())
    row = await db.get_one(CrewStatus, member.person.id, with_for_update=True, populate_existing=True)
    what = f"{body.source} {body.available} {body.until}"
    at, row.early = press.moment(row.early, what, body.at, datetime.now(UTC))
    if body.source == "manual":
        if press.wins(at, body.available, row.manual_at, row.manual):
            row.manual, row.manual_until, row.manual_at = body.available, body.until, at
    elif press.wins(at, body.available, row.location_at, row.location):
        row.location, row.location_at = body.available, at
    await db.flush()


async def add_absence(db: AsyncSession, member: Member, body: AbsenceIn) -> None:
    if body.to <= datetime.now(UTC):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Diese Abwesenheit ist schon vorbei")
    mine = await db.execute(select(CrewAbsence.id).where(CrewAbsence.person_id == member.person.id))
    if len(mine.all()) >= MAX_ABSENCES:
        raise HTTPException(status.HTTP_409_CONFLICT, "Zu viele Abwesenheiten")
    db.add(CrewAbsence(person_id=member.person.id, starts_at=body.from_, ends_at=body.to))
    await db.flush()


async def drop_absence(db: AsyncSession, member: Member, absence_id: uuid.UUID) -> None:
    done = await execute_dml(
        db, delete(CrewAbsence).where(CrewAbsence.id == absence_id, CrewAbsence.person_id == member.person.id)
    )
    if not done.rowcount:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Abwesenheit nicht gefunden")


async def prune(db: AsyncSession) -> None:
    """Delete absences that are over. The caller commits."""
    await execute_dml(
        db,
        delete(CrewAbsence).where(CrewAbsence.ends_at < datetime.now(UTC)).execution_options(synchronize_session=False),
    )
