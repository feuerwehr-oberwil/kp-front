"""Possible duplicates of an Einsatz that a tablet opened offline.

A tablet opens an Einsatz without a connection. Meanwhile an alarm, or a second offline tablet,
opens an Einsatz for the same event on the server. `api/incidents · create_incident` asks
`open_matches` before it publishes the offline one, and holds it while a match is unreviewed
(field test 21.12.2026, owner pick «Vor dem Senden prüfen»).

A match is a question for the crew, never an answer: place and time alone do not prove one
event. So nothing here merges, re-keys or drops a record.

The crew answers in one of two ways. «Eigener Einsatz»: the publish names the matches it
compared (`X-Create-Reviewed`). «Derselbe Einsatz»: `api/offline_attachment` files the offline
original as a Beilage of the match. An offline Einsatz takes one of the two, never both
(`filed_original`).
"""

import re
import uuid
from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from .alarms import lock_alarm_identity
from .divera import SPLIT_DISPATCH_WINDOW
from .geo_util import haversine_m
from .models import INCIDENT_ACTIVE_STATUSES, Incident, Media
from .schemas import IncidentMeta

#: `{code}` of the refusal that holds an offline Einsatz – mirrored by src/lib/api/localIncidents.ts.
POSSIBLE_DUPLICATE_CODE = "possible_duplicate"

#: `{code}` of the refusal for an offline Einsatz that is already a Beilage. The answer names
#: the Einsatz that holds it (`incident_id`).
OFFLINE_ATTACHED_CODE = "offline_attached"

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
            # the place is compared on the row as it is NOW: a caller that asks twice in one
            # request (api/offline_attachment) must not get this session's earlier copy
            .execution_options(populate_existing=True)
        )
    ).scalars()
    found = [i for i in rows if i.id != own_id and same_place(address, lat, lng, i)]
    return sorted(found, key=lambda i: (abs(_aware(i.started_at) - started_at), str(i.id)))


def match_views(matches: list[Incident]) -> list[dict]:
    """The matches as a refusal names them: the list view plus the Alarmmeldung flag the
    comparison shows. Never the blob."""
    return [{**IncidentMeta.model_validate(m).model_dump(mode="json"), "has_alarm_text": bool(m.text)} for m in matches]


async def filed_original(db: AsyncSession, source_id: uuid.UUID) -> Media | None:
    """The Beilage an offline Einsatz was filed as, or None. Its ZIP carries the Einsatz's own id
    as `Media.id` (api/offline_attachment), so one id is an Einsatz or a Beilage, never both."""
    return (await db.execute(select(Media).where(Media.id == source_id))).scalar_one_or_none()


def already_filed(filed: Media) -> HTTPException:
    """The refusal for a publish, or a second and different filing, of an offline Einsatz that is
    a Beilage already."""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": OFFLINE_ATTACHED_CODE,
            "message": "Das Original ist bereits als Beilage gesichert",
            "incident_id": str(filed.incident_id),
        },
    )
