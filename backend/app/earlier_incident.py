"""«Hier schon im Einsatz»: the latest earlier Einsatz at the building of this one.

Strict on purpose: no line is harmless, a wrong one is not. Two things count, nothing is inferred:

- «Gleiches Objekt»: the crew picked the same Einsatzobjekt by hand in both.
- «Gleiche Adresse»: both addresses say the same street, the exact house number and the same place,
  which is a postcode or the alarm centre's «Oberwil (BL)». A name alone is no place.

With an object picked by hand the card speaks for that one, so this alarm's address is not asked. An
Einsatz counts when it began before this one and is closed. An Übung never counts: nobody was «im
Einsatz» there. (An Übung that runs now does see the earlier Einsätze, as the real one would.)

The caller decides who may read it (api/building).
"""

import re
import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from .geocode import has_house_number, split_label, street_key
from .models import Incident
from .schemas import BuildingEarlierOut

_POSTCODE_TOWN = re.compile(r"(\d{4})\s+\D+")
_TOWN = re.compile(r"[^\d(]+\([A-Z]{2}\)")

_PICKED = Incident.map_workspace_json["pickedObjectId"].astext


def address_key(address: str | None) -> tuple[str, str] | None:
    """(street + number, place) of an address, None unless it names exactly one of each."""
    houses, places = [], []
    for part in (address or "").split(","):
        street, postcode, _ = split_label(part.strip())
        if has_house_number(street):
            # word by word: «Am Rain 8» is not «Amrain 8»
            houses.append(" ".join(street_key(w) for w in re.split(r"[\s-]+", street)))
            places += [postcode] if postcode else []
        elif m := _POSTCODE_TOWN.fullmatch(part.strip()):
            places.append(m[1])
        elif _TOWN.fullmatch(part.strip()):
            places.append(part.strip().lower())
    return (houses[0], places[0]) if len(houses) == len(places) == 1 else None


async def earlier_incident(db: AsyncSession, inc: Incident, object_id: uuid.UUID | None) -> BuildingEarlierOut | None:
    """The latest earlier Einsatz at the object picked by hand, or without a pick at this address."""
    key = address_key(inc.address)
    if object_id is None and key is None:
        return None
    rows = await db.scalars(
        select(Incident)
        .options(
            load_only(Incident.title, Incident.address, Incident.started_at, Incident.is_archived, Incident.status)
        )
        .where(
            Incident.id != inc.id,
            Incident.is_exercise.is_(False),
            Incident.started_at < inc.started_at,
            *([str(object_id) == _PICKED] if object_id else []),
        )
        .order_by(Incident.started_at.desc())
    )
    past = next((p for p in rows if not p.is_open and (object_id or address_key(p.address) == key)), None)
    if past is None:
        return None
    summary = await db.scalar(
        select(Incident.map_workspace_json["reportMeta"]["summary"].astext).where(Incident.id == past.id)
    )
    return BuildingEarlierOut(
        started_at=past.started_at,
        title=past.title,
        address=past.address,
        match="object" if object_id else "address",
        summary=(summary or "").strip() or None,
    )
