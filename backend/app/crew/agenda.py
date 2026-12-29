"""A member's Termine, from the station's ``agenda`` file (crew/snapshots.py).

⚠️ Everything here starts from the events that name the person. A note is a line for one person and
never leaves with somebody else's event.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from .. import station_index
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..roster_snapshot_ingest import digest, read_source
from . import snapshots, source
from .schemas import EventOut


async def _mine(db: AsyncSession, person_id: uuid.UUID) -> list[tuple[dict[str, Any], str]]:
    """The person's events as the file has them, by start, each with their own note."""
    file = await snapshots.stored(db, "agenda")
    if file is None:
        return []
    me = {e for e, p in file.people.items() if p == str(person_id)}
    mine = [
        (event, "\n".join(n["text"] for n in event["notes"] if n["external_id"] in me))
        for event in file.doc["events"]
        if me.intersection(event["people"])
    ]
    return sorted(mine, key=lambda e: datetime.fromisoformat(e[0]["start"]))


async def _removed(db: AsyncSession, person_id: uuid.UUID) -> list[EventOut]:
    """What they are no longer expected at, as cancelled (snapshots._keep_removed)."""
    file = await snapshots.stored(db, "agenda")
    gone = file.doc.get("removed", []) if file else []
    return [_out({**event, "cancelled": True}, "") for event in gone if str(person_id) in event["persons"]]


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
    now = datetime.now(UTC)
    everything = events + [e for e in await _removed(db, person_id) if e.uid not in listed]
    return [e for e in everything if not (e.cancelled and snapshots.day_over(e.start, e.end, now))]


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
