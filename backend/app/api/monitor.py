"""The wall monitor in the Magazin (`GET /api/monitor`, page `/monitor`).

One read for a screen nobody operates: the running alarms with the NUMBER of people who said they
are coming, and the Mitteilungen and next Termine while nothing runs. The credential is the
Stations-Terminal's device cookie (api/incident_link · enrolled_terminal), so a PC that is set up as a
terminal shows the monitor too, and renewing the terminal key ends both.

The Einsätze are KP Front's own, whatever system alarmed them. Everything else comes from the alerting
system through app/wall · WallSource. ⚠️ No vendor's name or module belongs in this file.

⚠️ Numbers only, never a name or a personnel id: the screen hangs where everybody can read it.
⚠️ It opens no link session and writes nothing.

An alarm that waits to be opened is shown like a running Einsatz. A second alarm during an Einsatz is
not opened by itself, and the wall must not keep quiet about it.
"""

import datetime
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from .. import alarm_path, forecast, routing
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import get_db
from ..models import Incident
from ..schemas import MonitorConfig, MonitorGroup
from ..wall import Answers, Categories, MonitorEvent, MonitorFeed, MonitorNews, Ready, WaitingAlarm, WallSource, source
from .config import stored_document
from .incident_link import enrolled_terminal, open_incident_rows

router = APIRouter(prefix="/monitor", tags=["monitor"])

#: Without a list of its own a station sees at most this many categories.
CATEGORIES_SHOWN = 8


class MonitorCategory(BaseModel):
    name: str
    #: for a narrow place on the screen
    short: str | None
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
    #: how many of those coming belong to each category; one person counts in each of theirs
    categories: list[MonitorCategory]
    route: routing.MonitorRoute | None


class MonitorReadyGroup(BaseModel):
    label: str
    color: Literal["red", "green", "blue", "amber"] | None
    ready: int
    total: int


class MonitorReady(BaseModel):
    """How many people could come now. One person counts in each of their groups."""

    ready: int
    total: int
    groups: list[MonitorReadyGroup]


class MonitorOut(BaseModel):
    alarms: list[MonitorAlarm]
    events: list[MonitorEvent]
    news: list[MonitorNews]
    #: None = no alerting system that answers, so there is no connection and nobody to count
    feed: MonitorFeed | None
    #: None = the station shows no groups, or the numbers are not known now
    ready: MonitorReady | None
    #: the station's own page for the waiting screen (monitor.embed)
    embed: str | None
    #: None = switched off, or not known now
    weather: forecast.MonitorWeather | None
    #: whether alarms still get through as far as KP Front; None = the station does not watch it
    alarm_path: alarm_path.MonitorAlarmPath | None
    #: the station's CARTO browser key. `/api/config` gives it to a session only, and this page has
    #: none; a set-up terminal may have it (api/config · get_config).
    map_key: str | None


def count_categories(answers: Answers | None, known: Categories | None, chosen: list[str]) -> list[MonitorCategory]:
    """The categories of those who are coming. `chosen` is the station's own list, by name or short
    form, shown at 0 too; one the alerting system does not know is left out, because its 0 would be a
    lie."""
    if answers is None or answers.by_category is None or known is None or answers.coming == 0:
        return []
    count = answers.by_category
    if not chosen:
        names = [n for n in known.names if count[n]][:CATEGORIES_SHOWN]
    else:
        by_fold = {s.casefold(): n for n, s in known.short.items()} | {n.casefold(): n for n in known.names}
        names = [by_fold[c.strip().casefold()] for c in chosen if c.strip().casefold() in by_fold]
    return [MonitorCategory(name=n, short=known.short.get(n), count=count[n]) for n in names]


def count_ready(ready: Ready | None, chosen: list[MonitorGroup]) -> MonitorReady | None:
    """The station's groups in its order. One the alerting system does not know is left out."""
    if ready is None:
        return None
    by_fold = {name.casefold(): counts for name, counts in ready.groups.items()}
    known = [(g, by_fold[g.group.strip().casefold()]) for g in chosen if g.group.strip().casefold() in by_fold]
    return MonitorReady(
        ready=ready.ready,
        total=ready.total,
        groups=[MonitorReadyGroup(label=g.label or g.group, color=g.color, ready=n, total=of) for g, (n, of) in known],
    )


def _alarm(
    row: Incident | WaitingAlarm,
    at: datetime.datetime,
    answers: Answers | None,
    known: Categories | None,
    config: MonitorConfig,
) -> MonitorAlarm:
    lat, lng = (float(row.lat), float(row.lng)) if row.lat is not None and row.lng is not None else (None, None)
    return MonitorAlarm(
        id=row.id,
        title=row.title,
        address=row.address,
        text=row.text,
        lat=lat,
        lng=lng,
        alarmed_at=at if at.tzinfo else at.replace(tzinfo=datetime.UTC),
        is_exercise=isinstance(row, Incident) and row.is_exercise,
        coming=answers.coming if answers else None,
        not_coming=answers.not_coming if answers else None,
        categories=count_categories(answers, known, config.categories),
        route=routing.route(config.station, (lng, lat) if lng is not None and lat is not None else None, row.address),
    )


async def _alarms(
    db: AsyncSession, wall: WallSource | None, config: MonitorConfig, now: datetime.datetime
) -> list[MonitorAlarm]:
    """Everything that runs or waits: a real alarm before an Übung, then the newest first."""
    known = wall.categories() if wall else None
    out = [
        _alarm(inc, inc.started_at, await wall.answers(db, inc.id, now) if wall else None, known, config)
        for inc in await open_incident_rows(db)
    ]
    out += [_alarm(w, w.alarmed_at, w.answers, known, config) for w in (await wall.waiting(db, now) if wall else [])]
    return sorted(out, key=lambda a: (a.is_exercise, -a.alarmed_at.timestamp()))


@router.get("", response_model=MonitorOut)
async def monitor(request: Request, response: Response, db: AsyncSession = Depends(get_db)) -> MonitorOut:
    """What the wall shows now. 401 = this device is not set up as a terminal, 403 = the station
    has switched the terminal off."""
    await enrolled_terminal(request, response, db)
    await load_credentials(db)
    now = datetime.datetime.now(datetime.UTC)
    wall = source()
    config = (await stored_document(db))[0].monitor
    events, news = wall.board(now) if wall else ([], [])
    return MonitorOut(
        alarms=await _alarms(db, wall, config, now),
        events=events,
        news=news,
        feed=await wall.feed(db, now) if wall else None,
        ready=count_ready(await wall.ready(db), config.groups) if wall and config.groups else None,
        embed=config.embed,
        weather=forecast.forecast(config.station) if config.weather and not config.embed else None,
        alarm_path=alarm_path.state(),
        map_key=credential("carto_api_key") or None,
    )
