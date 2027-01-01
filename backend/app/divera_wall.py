"""Divera as a source of the wall monitor (app/wall · WallSource). Read-only.

Answers and waiting alarms are what the alarm poll already stored. Termine and Mitteilungen are read
here.

``GET /api/v2/events`` and ``/api/v2/news`` answer with ``{"data": {"items": {"<id>": {…}}}}`` and hold
only what is not archived. A Termin carries ``title``, ``address``, ``start``, ``end`` and ``fullday``; a
Mitteilung ``title``, ``text`` and ``date``.

⚠️ Both can be meant for ONE person: a poll to a member, a report to the IT. A wall is read by
everybody in the room, so :func:`_for_the_station` drops every private one and every one that is
addressed to fewer than :data:`MIN_PEOPLE` named people. Recipients and answers never leave this
module.

Who is «einsatzbereit» comes from ``GET /api/users``: every member with the status they set for
themselves. It needs the personnel key's right to see people. The alarm groups come from ``/pull/all``.
Both stay in memory and leave this module as counts.

The monitor never waits for Divera: the readers answer from memory and start a refresh in the
background when the copy is old.
"""

import asyncio
import logging
import time
import uuid
from collections import Counter
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .config import settings
from .connector_state import DIVERA_ALARMS
from .credentials import get as credential
from .divera import DiveraApiError, alarm_time, check_response, incident_answers, person_by_ucr
from .divera_responses import (
    cached_catalogue,
    cached_qualifications,
    classify,
    normalise_overrides,
    remember_catalogue,
    summarise,
)
from .models import ConnectorState, DiveraEmergency
from .personnel import DIVERA_PULL_BASE_URL, load_divera_response_kinds
from .wall import Answers, Categories, MonitorEvent, MonitorFeed, MonitorNews, Ready, WaitingAlarm

logger = logging.getLogger(__name__)

REFRESH_SECONDS = 5 * 60
RETRY_SECONDS = 2 * 60
#: After this long without a good answer a list is not shown: a cancelled Übung must not stand on the
#: wall for days.
MAX_AGE_SECONDS = 24 * 3600
#: A Termin stays at least this long after its start: people still arrive.
BEGUN = timedelta(minutes=15)
#: The status people set changes during the day: older numbers are not shown.
CREW_MAX_AGE_SECONDS = 15 * 60
#: Who is in which group changes a few times a year.
GROUPS_REFRESH_SECONDS = 3600
TIMEOUT_SECONDS = 10.0
#: What is addressed to selected people counts as «for the station» from this many on.
MIN_PEOPLE = 8
EVENTS_SHOWN = 4
NEWS_SHOWN = 3
#: Divera keeps a Mitteilung until somebody archives it; the wall lets go of it after this long.
NEWS_MAX_AGE = timedelta(days=14)
_SELECTED_PEOPLE = 4
#: A waiting alarm leaves the wall after this long: it is over, or somebody forgot to discard it.
WAITING_MAX_AGE = timedelta(hours=6)
#: Without a good answer for this long the connection counts as lost. The poll runs every 30 s, during
#: an Einsatz every 120 s.
FEED_STALE_AFTER = timedelta(minutes=5)


_events: tuple[float, list[MonitorEvent]] | None = None
_news: tuple[float, list[MonitorNews]] | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None
#: Divera user id → the id of the status that person set
_crew: tuple[float, dict[str, str]] | None = None
#: the group's name → the Divera user ids in it
_groups: tuple[float, dict[str, frozenset[str]]] | None = None
_crew_tried_at: float | None = None
_crew_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests)."""
    global _events, _news, _tried_at, _running, _crew, _groups, _crew_tried_at, _crew_running
    _events = _news = _tried_at = _running = None
    _crew = _groups = _crew_tried_at = _crew_running = None


def _when(value: Any) -> datetime | None:
    try:
        return datetime.fromtimestamp(int(value), tz=UTC) if value else None
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def _for_the_station(item: dict) -> bool:
    if item.get("private_mode"):
        return False
    try:
        selected = int(item.get("notification_type") or 0) == _SELECTED_PEOPLE
    except (TypeError, ValueError):
        return False
    if not selected:
        return True
    people = item.get("user_cluster_relation") or item.get("ucr_addressed") or []
    return isinstance(people, list) and len(people) >= MIN_PEOPLE


def _items(data: Any) -> list[dict]:
    body = data.get("data") if isinstance(data, dict) else None
    items = body.get("items") if isinstance(body, dict) else None
    rows = items.values() if isinstance(items, dict) else items if isinstance(items, list) else []
    return [item for item in rows if isinstance(item, dict) and _for_the_station(item)]


def parse_events(data: Any) -> list[MonitorEvent]:
    """Every Termin of the answer that may stand on a wall, the earliest first."""
    out = []
    for item in _items(data):
        start, title = _when(item.get("start")), str(item.get("title") or "").strip()
        if start is None or not title:
            continue
        out.append(
            MonitorEvent(
                title=title,
                place=str(item.get("address") or "").strip() or None,
                start=start,
                end=_when(item.get("end")),
                all_day=bool(item.get("fullday")),
            )
        )
    return sorted(out, key=lambda e: e.start)


def parse_news(data: Any) -> list[MonitorNews]:
    """Every Mitteilung of the answer that may stand on a wall, the newest first."""
    out = []
    for item in _items(data):
        at, title = _when(item.get("date") or item.get("ts_create")), str(item.get("title") or "").strip()
        if at is not None and title:
            out.append(MonitorNews(title=title, text=str(item.get("text") or "").strip() or None, at=at))
    return sorted(out, key=lambda n: n.at, reverse=True)


async def _fetch(url: str, key: str) -> Any:
    """One answer from Divera, or None. Never raises: the monitor does not depend on it."""
    try:
        if urlsplit(url).scheme != "https":
            raise DiveraApiError("Divera-API-Adresse ist nicht https")
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            r = await client.get(url, params={"accesskey": key})
            check_response(r)
            data = r.json()
        if not isinstance(data, dict) or not data.get("success"):
            raise DiveraApiError("Divera hat den Abruf abgelehnt")
        return data
    except Exception as e:  # noqa: BLE001
        # An httpx error can carry the request URL, and the URL carries the key.
        logger.warning(
            "Divera %s fetch failed: %s", urlsplit(url).path, e if isinstance(e, DiveraApiError) else type(e).__name__
        )
        return None


async def refresh() -> None:
    """Ask Divera once for both. Without an answer the last list stands until it is too old."""
    global _events, _news, _tried_at
    _tried_at = time.monotonic()
    events, news = await asyncio.gather(
        *(_fetch(f"{settings.divera_api_url}/{what}", credential("divera_access_key")) for what in ("events", "news"))
    )
    if events is not None:
        _events = (time.monotonic(), parse_events(events))
    if news is not None:
        _news = (time.monotonic(), parse_news(news))


def _refresh_if_old() -> None:
    global _running
    clock = time.monotonic()
    old = any(kept is None or clock - kept[0] >= REFRESH_SECONDS for kept in (_events, _news))
    rested = _tried_at is None or clock - _tried_at >= RETRY_SECONDS
    if old and rested and (_running is None or _running.done()):
        _running = asyncio.create_task(refresh())


def for_the_wall(now: datetime) -> tuple[list[MonitorEvent], list[MonitorNews]]:
    """The next Termine that are not over and the newest Mitteilungen, as far as they are known."""
    if not credential("divera_access_key"):
        return [], []
    _refresh_if_old()
    alive = time.monotonic() - MAX_AGE_SECONDS
    events = _events[1] if _events and _events[0] > alive else []
    news = _news[1] if _news and _news[0] > alive else []
    return (
        [e for e in events if max(e.end or e.start, e.start + BEGUN) >= now][:EVENTS_SHOWN],
        [n for n in news if now - NEWS_MAX_AGE <= n.at <= now][:NEWS_SHOWN],
    )


def parse_crew(data: Any) -> dict[str, str]:
    """``/api/users`` → who set which status. Names in the answer are not kept."""
    people = data.get("data") if isinstance(data, dict) else None
    return {
        str(p["user_cluster_relation_id"]): str(p.get("status_id"))
        for p in (people if isinstance(people, list) else [])
        if isinstance(p, dict) and p.get("user_cluster_relation_id")
    }


def parse_groups(pull_all: Any) -> dict[str, frozenset[str]]:
    """``/pull/all`` → who is in which group."""
    cluster = (pull_all.get("data") or {}).get("cluster") or {}
    groups, consumer = cluster.get("group"), cluster.get("consumer")
    if not isinstance(groups, dict) or not isinstance(consumer, dict):
        return {}
    held = {
        str(ucr): {str(g) for g in info["groups"]}
        for ucr, info in consumer.items()
        if isinstance(info, dict) and isinstance(info.get("groups"), list)
    }
    return {
        str(g.get("name") or "").strip(): frozenset(ucr for ucr, ids in held.items() if str(gid) in ids)
        for gid, g in groups.items()
        if isinstance(g, dict)
    }


async def refresh_crew() -> None:
    """Ask Divera who set which status, and once an hour who is in which group."""
    global _crew, _groups, _crew_tried_at
    clock = _crew_tried_at = time.monotonic()
    key = credential("divera_personnel_access_key") or credential("divera_access_key")
    if _groups is None or clock - _groups[0] >= GROUPS_REFRESH_SECONDS:
        pull_all = await _fetch(f"{DIVERA_PULL_BASE_URL}/pull/all", key)
        if pull_all is not None and (groups := parse_groups(pull_all)):
            remember_catalogue(pull_all)
            _groups = (time.monotonic(), groups)
    # the list of people is in the first version of the API only
    crew = parse_crew(await _fetch(f"{settings.divera_api_url.removesuffix('/v2')}/users", key))
    if crew:
        _crew = (time.monotonic(), crew)


def _refresh_crew_if_old() -> None:
    global _crew_running
    clock = time.monotonic()
    old = _crew is None or _groups is None or clock - _crew[0] >= REFRESH_SECONDS
    rested = _crew_tried_at is None or clock - _crew_tried_at >= RETRY_SECONDS
    if old and rested and (_crew_running is None or _crew_running.done()):
        _crew_running = asyncio.create_task(refresh_crew())


def ready_now(overrides: Mapping[str, str]) -> Ready | None:
    """Who is ready, as far as it is known: a status that would mean «kommt» as an answer
    («einsatzbereit»), read by the same rules (divera_responses · classify). «Ich komme» counts too:
    who is on the way is available."""
    if not (credential("divera_personnel_access_key") or credential("divera_access_key")):
        return None
    _refresh_crew_if_old()
    status = (cached_catalogue() or {}).get("status")
    clock = time.monotonic()
    if not _crew or not _groups or not status:
        return None
    if clock - _crew[0] > CREW_MAX_AGE_SECONDS or clock - _groups[0] > MAX_AGE_SECONDS:
        return None
    crew, rules = _crew[1], normalise_overrides(overrides)
    ready = {ucr for ucr, sid in crew.items() if classify(sid, status.get(sid), rules) == "coming"}
    return Ready(
        ready=len(ready),
        total=len(crew),
        groups={name: (len(ready & people), len(crew.keys() & people)) for name, people in _groups[1].items()},
    )


def _aware(at: datetime) -> datetime:
    return at if at.tzinfo else at.replace(tzinfo=UTC)


def _answers(summary: dict, ucr_of: dict[str, str]) -> Answers | None:
    counts = summary.get("counts")
    if not counts:
        return None
    known = cached_qualifications()
    return Answers(
        coming=counts["coming"],
        not_coming=counts["not_coming"],
        by_category=None
        if known is None
        else Counter(name for person in summary["coming"] for name in known.of.get(ucr_of.get(person, ""), ())),
    )


async def _ucr_of(db: AsyncSession) -> dict[str, str]:
    return {person: ucr for ucr, person in (await person_by_ucr(db)).items()}


class _Divera:
    async def answers(self, db: AsyncSession, incident_id: uuid.UUID, now: datetime) -> Answers | None:
        return _answers(await incident_answers(db, incident_id, now), await _ucr_of(db))

    async def waiting(self, db: AsyncSession, now: datetime) -> list[WaitingAlarm]:
        rows = (
            await db.execute(
                select(DiveraEmergency).where(
                    DiveraEmergency.is_taken.is_(False),
                    DiveraEmergency.is_archived.is_(False),
                    DiveraEmergency.received_at >= now - WAITING_MAX_AGE,
                )
            )
        ).scalars()
        ucr_of = await _ucr_of(db)
        return [
            WaitingAlarm(
                id=em.id,
                title=em.title,
                address=em.address,
                text=em.text,
                lat=float(em.lat) if em.lat is not None else None,
                lng=float(em.lng) if em.lng is not None else None,
                alarmed_at=_aware(alarm_time(em.ts_create) or em.received_at),
                answers=_answers(summarise([em.responses_json or {}]), ucr_of),
            )
            for em in rows.all()
            if not em.closed
        ]

    def categories(self) -> Categories | None:
        known = cached_qualifications()
        return Categories(names=known.names, short=known.short) if known else None

    async def ready(self, db: AsyncSession) -> Ready | None:
        overrides = await load_divera_response_kinds(db)
        return None if overrides is None else ready_now(overrides)

    def board(self, now: datetime) -> tuple[list[MonitorEvent], list[MonitorNews]]:
        return for_the_wall(now)

    async def feed(self, db: AsyncSession, now: datetime) -> MonitorFeed | None:
        if not credential("divera_access_key"):
            return None
        row = await db.get(ConnectorState, DIVERA_ALARMS)
        last = _aware(row.last_success_at) if row and row.last_success_at else None
        return MonitorFeed(source="Divera", ok=last is not None and now - last < FEED_STALE_AFTER, last_success=last)


DIVERA = _Divera()
