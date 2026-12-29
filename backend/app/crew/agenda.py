"""A member's Termine, from the station's ``agenda`` file (crew/snapshots.py).

⚠️ Everything here starts from the events that name the person. A note is a line for one person and
never leaves with somebody else's event.
"""

import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import station_index
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..models import PersonnelExternalIdentity
from ..roster_snapshot_ingest import digest, read_source
from . import snapshots, source
from .schemas import EventOut

if TYPE_CHECKING:
    from .models import CrewSnapshot


async def _mine(db: AsyncSession, person_id: uuid.UUID, part: str = "events") -> list[tuple[dict[str, Any], str]]:
    """The person's events as the file has them, by start, each with their own note. ``part`` can be
    ``removed`` (snapshots._keep_removed)."""
    file: CrewSnapshot | None = await snapshots.stored(db, "agenda")
    if file is None:
        return []
    ids = dict(
        (
            await db.execute(
                select(PersonnelExternalIdentity.provider, PersonnelExternalIdentity.external_id).where(
                    PersonnelExternalIdentity.personnel_id == person_id
                )
            )
        )
        .tuples()
        .all()
    )
    mine = []
    for event in file.doc.get(part, []):
        me = ids.get(event.get("provider", file.provider))
        if me in event["people"]:
            mine.append((event, "\n".join(n["text"] for n in event["notes"] if n["external_id"] == me)))
    return sorted(mine, key=lambda e: datetime.fromisoformat(e[0]["start"]))


def _out(event: dict[str, Any], note: str) -> EventOut:
    return EventOut(
        uid=event["uid"],
        title=event["title"],
        start=event["start"],
        end=event["end"],
        all_day=event["all_day"],
        place=event["place"],
        text=event["text"],
        cancelled=event["cancelled"],
        note=note or None,
        attachments=[a["name"] for a in event["attachments"]],
    )


async def of_person(db: AsyncSession, person_id: uuid.UUID) -> list[EventOut]:
    """Every event the station publishes for this person, past ones too."""
    return [_out(event, note) for event, note in await _mine(db, person_id)]


async def for_calendar(db: AsyncSession, person_id: uuid.UUID) -> list[EventOut]:
    """``of_person``, and what they are no longer expected at as cancelled. A cancelled one goes when
    its day is over, also when the station's file did not change since."""
    events = await of_person(db, person_id)
    listed = {e.uid for e in events}
    removed = [_out({**event, "cancelled": True}, "") for event, _note in await _mine(db, person_id, "removed")]
    now = datetime.now(UTC)
    everything = events + [e for e in removed if e.uid not in listed]
    return [e for e in everything if not (e.cancelled and snapshots.day_over(e.end, now))]


async def coming(db: AsyncSession, person_id: uuid.UUID, limit: int) -> list[EventOut]:
    now = datetime.now(UTC)
    return [e for e in await of_person(db, person_id) if e.end > now][:limit]


async def attachment(db: AsyncSession, person_id: uuid.UUID, uid: str, name: str) -> bytes:
    """One attached file, fetched from the station's folder and checked against its checksum."""
    found = next(
        (
            a
            for e, _note in await _mine(db, person_id)
            if e["uid"] == uid
            for a in e["attachments"]
            if a["name"] == name
        ),
        None,
    )
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Anhang nicht gefunden")
    await load_credentials(db)
    try:
        index = credential("station_index_source")
        raw = await read_source(
            station_index.resolve(index, found["url_path"]),
            credential("station_index_token") or None,
            transport=source.transport(),
        )
        if digest(raw) != found["sha256"]:
            raise ValueError("checksum")
    except ValueError as e:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "Der Anhang ist gerade nicht erreichbar") from e
    return raw
