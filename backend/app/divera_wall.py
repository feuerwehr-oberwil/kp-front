"""The next Termine and the current Mitteilungen from Divera, for the wall monitor (api/monitor).
Read-only.

``GET /api/v2/events`` and ``/api/v2/news`` answer with ``{"data": {"items": {"<id>": {…}}}}`` and hold
only what is not archived. A Termin carries ``title``, ``address``, ``start``, ``end`` and ``fullday``; a
Mitteilung ``title``, ``text`` and ``date``.

⚠️ Both can be meant for ONE person: a poll to a member, a report to the IT. A wall is read by
everybody in the room, so :func:`_for_the_station` drops every private one and every one that is
addressed to fewer than :data:`MIN_PEOPLE` named people. Recipients and answers never leave this
module.

The monitor never waits for Divera: the readers answer from memory and start a refresh in the
background when the copy is old.
"""

import asyncio
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from .config import settings
from .credentials import get as credential
from .divera import DiveraApiError, check_response

logger = logging.getLogger(__name__)

REFRESH_SECONDS = 5 * 60
RETRY_SECONDS = 2 * 60
#: After this long without a good answer a list is not shown: a cancelled Übung must not stand on the
#: wall for days.
MAX_AGE_SECONDS = 24 * 3600
TIMEOUT_SECONDS = 10.0
#: What is addressed to selected people counts as «for the station» from this many on.
MIN_PEOPLE = 8
EVENTS_SHOWN = 4
NEWS_SHOWN = 3
#: Divera keeps a Mitteilung until somebody archives it; the wall lets go of it after this long.
NEWS_MAX_AGE = timedelta(days=14)
_SELECTED_PEOPLE = 4


class MonitorEvent(BaseModel):
    title: str
    place: str | None
    start: datetime
    end: datetime | None
    all_day: bool


class MonitorNews(BaseModel):
    title: str
    text: str | None
    at: datetime


_events: tuple[float, list[MonitorEvent]] | None = None
_news: tuple[float, list[MonitorNews]] | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests)."""
    global _events, _news, _tried_at, _running
    _events = _news = _tried_at = _running = None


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


async def _fetch(what: str) -> Any:
    """One list from Divera, or None. Never raises: the monitor does not depend on it."""
    url = f"{settings.divera_api_url}/{what}"
    try:
        if urlsplit(url).scheme != "https":
            raise DiveraApiError("Divera-API-Adresse ist nicht https")
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            r = await client.get(url, params={"accesskey": credential("divera_access_key")})
            check_response(r)
            data = r.json()
        if not isinstance(data, dict) or not data.get("success"):
            raise DiveraApiError("Divera hat den Abruf abgelehnt")
        return data
    except Exception as e:  # noqa: BLE001
        # An httpx error can carry the request URL, and the URL carries the key.
        logger.warning("Divera %s fetch failed: %s", what, e if isinstance(e, DiveraApiError) else type(e).__name__)
        return None


async def refresh() -> None:
    """Ask Divera once for both. Without an answer the last list stands until it is too old."""
    global _events, _news, _tried_at
    _tried_at = time.monotonic()
    events, news = await asyncio.gather(_fetch("events"), _fetch("news"))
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
        [e for e in events if (e.end or e.start) >= now][:EVENTS_SHOWN],
        [n for n in news if now - NEWS_MAX_AGE <= n.at <= now][:NEWS_SHOWN],
    )
