"""The next Termine from Divera, for the wall monitor (api/monitor). Read-only.

``GET /api/v2/events`` answers with ``{"data": {"items": {"<id>": {…}}}}``. Each item carries
``title``, ``address``, ``start``, ``end`` and ``fullday``.

⚠️ A Termin can be meant for ONE person: a poll to a member, a talk with the Kommando. A wall is
read by everybody in the room, so :func:`parse_events` drops every private Termin and every one
that is addressed to fewer than :data:`MIN_PEOPLE` named people. Only title, place and time leave
this module – never the text, the recipients or their answers.

The monitor never waits for Divera: :func:`upcoming` answers from memory and starts a refresh in
the background when the copy is old.
"""

import asyncio
import logging
import time
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from .config import settings
from .credentials import get as credential
from .divera import DiveraApiError, check_response

logger = logging.getLogger(__name__)

REFRESH_SECONDS = 10 * 60
RETRY_SECONDS = 2 * 60
#: After this long without a good answer the list is not shown: a cancelled Übung must not stand
#: on the wall for days.
MAX_AGE_SECONDS = 24 * 3600
TIMEOUT_SECONDS = 10.0
#: A Termin for selected people counts as «for the station» from this many on.
MIN_PEOPLE = 8
SHOWN = 4
_SELECTED_PEOPLE = 4


class MonitorEvent(BaseModel):
    title: str
    place: str | None
    start: datetime
    end: datetime | None
    all_day: bool


_events: tuple[float, list[MonitorEvent]] | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests, a changed key)."""
    global _events, _tried_at, _running
    _events = _tried_at = _running = None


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


def parse_events(data: Any) -> list[MonitorEvent]:
    """Every Termin of the answer that may stand on a wall, the earliest first."""
    body = data.get("data") if isinstance(data, dict) else None
    items = body.get("items") if isinstance(body, dict) else None
    rows = items.values() if isinstance(items, dict) else items if isinstance(items, list) else []
    out = []
    for item in rows:
        if not isinstance(item, dict) or not _for_the_station(item):
            continue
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


async def refresh() -> None:
    """Ask Divera once. Never raises: without an answer the last list stands until it is too old."""
    global _events, _tried_at
    _tried_at = time.monotonic()
    url = f"{settings.divera_api_url}/events"
    try:
        if urlsplit(url).scheme != "https":
            raise DiveraApiError("Divera-API-Adresse ist nicht https")
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            r = await client.get(url, params={"accesskey": credential("divera_access_key")})
            check_response(r)
            data = r.json()
        if not isinstance(data, dict) or not data.get("success"):
            raise DiveraApiError("Divera hat den Abruf der Termine abgelehnt")
        _events = (time.monotonic(), parse_events(data))
    except Exception as e:  # noqa: BLE001 – the monitor does not depend on the Termine
        # An httpx error can carry the request URL, and the URL carries the key.
        logger.warning("Divera events fetch failed: %s", e if isinstance(e, DiveraApiError) else type(e).__name__)


def upcoming(now: datetime) -> list[MonitorEvent] | None:
    """The next Termine that are not over, or None while there is no list to show."""
    global _running
    if not credential("divera_access_key"):
        return None
    clock = time.monotonic()
    old = _events is None or clock - _events[0] >= REFRESH_SECONDS
    rested = _tried_at is None or clock - _tried_at >= RETRY_SECONDS
    if old and rested and (_running is None or _running.done()):
        _running = asyncio.create_task(refresh())
    if _events is None or clock - _events[0] >= MAX_AGE_SECONDS:
        return None
    return [e for e in _events[1] if (e.end or e.start) >= now][:SHOWN]
