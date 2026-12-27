"""The wall monitor in the Magazin (`GET /api/monitor`, page `/monitor`).

One read for a screen nobody operates: the running alarms with the NUMBER of people who said they
are coming, and the Mitteilungen and next Termine while nothing runs. The credential is the Stations-Terminal's
device cookie (api/incident_link · enrolled_terminal), so a PC that is set up as a terminal shows
the monitor too, and renewing the terminal key ends both.

⚠️ Numbers only, never a name or a personnel id: the screen hangs where
everybody can read it. ⚠️ It opens no link session and writes nothing.

An alarm that waits in the Divera pool is shown like a running Einsatz. A second alarm during an
Einsatz is not opened by itself, and the wall must not keep quiet about it.
"""

import datetime
import uuid
from collections import Counter

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import connector_state, divera_wall, routing
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import get_db
from ..divera import alarm_time, incident_answers, person_by_ucr
from ..divera_responses import cached_qualifications, summarise
from ..models import ConnectorState, DiveraEmergency, Incident
from ..schemas import MonitorConfig
from .config import stored_document
from .incident_link import enrolled_terminal, open_incident_rows

router = APIRouter(prefix="/monitor", tags=["monitor"])

#: A waiting alarm leaves the wall after this long: it is over, or somebody forgot to discard it.
WAITING_MAX_AGE = datetime.timedelta(hours=6)
#: Without a list of its own a station sees at most this many Qualifikationen.
CATEGORIES_SHOWN = 8
#: Without a good answer from Divera for this long, the monitor says so. The poll runs every
#: 30 s, during an Einsatz every 120 s.
FEED_STALE_AFTER = datetime.timedelta(minutes=5)


class MonitorCategory(BaseModel):
    name: str
    count: int


class MonitorAlarm(BaseModel):
    id: uuid.UUID
    title: str
    address: str | None
    text: str | None
    lat: float | None
    lng: float | None
    alarmed_at: datetime.datetime
    is_exercise: bool
    #: None = no answers known, which is not the same as «nobody is coming»
    coming: int | None
    not_coming: int | None

    #: how many of those coming hold each Qualifikation; one person counts in each of theirs
    categories: list[MonitorCategory]
    route: routing.MonitorRoute | None


class MonitorFeed(BaseModel):
    ok: bool
    last_success: datetime.datetime | None


class MonitorOut(BaseModel):
    alarms: list[MonitorAlarm]
    events: list[divera_wall.MonitorEvent]
    news: list[divera_wall.MonitorNews]
    #: None = this station has no Divera key, so there is no connection to report
    feed: MonitorFeed | None
    #: the station's CARTO browser key. `/api/config` gives it to a session only, and this page has
    #: none; a set-up terminal may have it (api/config · get_config).
    map_key: str | None


def _aware(at: datetime.datetime) -> datetime.datetime:
    return at if at.tzinfo else at.replace(tzinfo=datetime.UTC)


def count_categories(coming: list[str], ucr_of: dict[str, str], chosen: list[str]) -> list[MonitorCategory]:
    """How many of `coming` (our personnel ids) hold each Qualifikation. `chosen` names the station's
    own list, shown at 0 too; a name Divera does not know is left out, because its 0 would be a lie."""
    known = cached_qualifications()
    if known is None or not coming:
        return []
    count = Counter(name for person in coming for name in known.of.get(ucr_of.get(person, ""), ()))
    if not chosen:
        return [MonitorCategory(name=n, count=count[n]) for n in known.names if count[n]][:CATEGORIES_SHOWN]
    by_fold = known.short | {n.casefold(): n for n in known.names}
    names = [by_fold[c.strip().casefold()] for c in chosen if c.strip().casefold() in by_fold]
    return [MonitorCategory(name=n, count=count[n]) for n in names]


def _alarm(
    row: Incident | DiveraEmergency,
    at: datetime.datetime,
    answers: dict,
    exercise: bool,
    ucr_of: dict[str, str],
    config: MonitorConfig,
) -> MonitorAlarm:
    counts = answers.get("counts") or {}
    lat, lng = (float(row.lat), float(row.lng)) if row.lat is not None and row.lng is not None else (None, None)
    return MonitorAlarm(
        id=row.id,
        title=row.title,
        address=row.address,
        text=row.text,
        lat=lat,
        lng=lng,
        alarmed_at=_aware(at),
        is_exercise=exercise,
        coming=counts.get("coming"),
        not_coming=counts.get("not_coming"),
        categories=count_categories(answers.get("coming") or [], ucr_of, config.categories),
        route=routing.route(config.station, (lng, lat) if lng is not None and lat is not None else None, row.address),
    )


async def _alarms(db: AsyncSession, now: datetime.datetime) -> list[MonitorAlarm]:
    """Everything that runs or waits: a real alarm before an Übung, then the newest first."""
    config = (await stored_document(db))[0].monitor
    ucr_of = {person: ucr for ucr, person in (await person_by_ucr(db)).items()}
    out = [
        _alarm(inc, inc.started_at, await incident_answers(db, inc.id, now), inc.is_exercise, ucr_of, config)
        for inc in await open_incident_rows(db)
    ]
    waiting = (
        await db.execute(
            select(DiveraEmergency).where(
                DiveraEmergency.is_taken.is_(False),
                DiveraEmergency.is_archived.is_(False),
                DiveraEmergency.received_at >= now - WAITING_MAX_AGE,
            )
        )
    ).scalars()
    out += [
        _alarm(
            em, alarm_time(em.ts_create) or em.received_at, summarise([em.responses_json or {}]), False, ucr_of, config
        )
        for em in waiting.all()
    ]
    return sorted(out, key=lambda a: (a.is_exercise, -a.alarmed_at.timestamp()))


async def _feed(db: AsyncSession, now: datetime.datetime) -> MonitorFeed | None:
    if not credential("divera_access_key"):
        return None
    row = await db.get(ConnectorState, connector_state.DIVERA_ALARMS)
    last = _aware(row.last_success_at) if row and row.last_success_at else None
    return MonitorFeed(ok=last is not None and now - last < FEED_STALE_AFTER, last_success=last)


@router.get("", response_model=MonitorOut)
async def monitor(request: Request, response: Response, db: AsyncSession = Depends(get_db)) -> MonitorOut:
    """What the wall shows now. 401 = this device is not set up as a terminal, 403 = the station
    has switched the terminal off."""
    await enrolled_terminal(request, response, db)
    await load_credentials(db)
    now = datetime.datetime.now(datetime.UTC)
    events, news = divera_wall.for_the_wall(now)
    return MonitorOut(
        alarms=await _alarms(db, now),
        events=events,
        news=news,
        feed=await _feed(db, now),
        map_key=credential("carto_api_key") or None,
    )
