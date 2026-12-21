"""Possible duplicates of an Einsatz that a tablet opened offline.

A tablet opens an Einsatz without a connection. Meanwhile an alarm, or a second offline tablet,
opens an Einsatz for the same event on the server. `api/incidents · create_incident` asks
`open_matches` before it publishes the offline one, and holds it while a match is unreviewed
(field test 21.12.2026, owner pick «Vor dem Senden prüfen»).

A match is a question for the crew, never an answer: place and time alone do not prove one
event. So nothing here merges, re-keys or drops a record.
"""

import re
import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from .alarms import lock_alarm_identity
from .divera import SPLIT_DISPATCH_WINDOW
from .geo_util import haversine_m
from .models import INCIDENT_ACTIVE_STATUSES, Incident

#: `{code}` of the refusal that holds an offline Einsatz – mirrored by src/lib/api/localIncidents.ts.
POSSIBLE_DUPLICATE_CODE = "possible_duplicate"

#: How far apart two Einsätze may start and still be one event: the horizon of the
#: split-dispatch guard, for the same reason. An Einsatz left open for days is no match.
MATCH_WINDOW = SPLIT_DISPATCH_WINDOW

#: Two positions this close are one place. Geocoders put one address tens of metres apart.
SAME_PLACE_M = 150.0


def _street_line(address: str | None) -> str | None:
    """«Teststrasse 2, 4104 Oberwil» and «teststrasse  2» name one house: the part before the
    first comma, case and spacing folded."""
    line = re.sub(r"\s+", " ", (address or "").split(",")[0]).strip().casefold()
    return line or None


def same_place(address: str | None, lat: float | None, lng: float | None, other: Incident) -> bool:
    """Two coordinates decide by distance. Without a coordinate on either side the street lines
    decide. An Einsatz without any place matches nothing."""
    if lat is not None and lng is not None and other.lat is not None and other.lng is not None:
        return haversine_m(lat, lng, float(other.lat), float(other.lng)) <= SAME_PLACE_M
    mine = _street_line(address)
    return mine is not None and mine == _street_line(other.address)


def _aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


async def lock_offline_publications(db: AsyncSession) -> None:
    """Serialize match-then-create for every offline Einsatz until this transaction completes.

    Two tablets at one scene get their connection back together. Without the lock both read
    «no match» and both create their Einsatz.
    """
    await lock_alarm_identity(db, "offline-create", "duplicate-guard")


async def open_matches(
    db: AsyncSession,
    *,
    own_id: uuid.UUID | None,
    is_exercise: bool,
    started_at: datetime,
    address: str | None,
    lat: float | None,
    lng: float | None,
) -> list[Incident]:
    """Every running Einsatz that may be the same event, nearest start first.

    An Übung matches only an Übung and a real Einsatz only a real one: a real alarm during a
    drill is a second Einsatz.
    """
    started_at = _aware(started_at)
    rows = (
        await db.execute(
            select(Incident)
            .options(defer(Incident.map_workspace_json), defer(Incident.details_json))
            .where(
                Incident.is_archived.is_(False),
                Incident.status.in_(INCIDENT_ACTIVE_STATUSES),
                Incident.is_exercise.is_(is_exercise),
                Incident.started_at >= started_at - MATCH_WINDOW,
                Incident.started_at <= started_at + MATCH_WINDOW,
            )
        )
    ).scalars()
    found = [i for i in rows if i.id != own_id and same_place(address, lat, lng, i)]
    return sorted(found, key=lambda i: (abs(_aware(i.started_at) - started_at), str(i.id)))
