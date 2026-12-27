"""The way from the Magazin to an Einsatzort, for the wall monitor (api/monitor).

Any OSRM server answers it (``ROUTING_URL``; empty = no route). Only the two coordinates leave the
server, never the address or the alarm: the street is compared here.

⚠️ A car's way on OpenStreetMap: it knows no closed road, no bridge limit and no fire engine. The
monitor draws the line and its length and says where it comes from. It shows no driving time.

The monitor never waits for it: :func:`route` answers from memory and asks in the background, and
the next poll has the line. Without an answer the map shows the place alone.
"""

import asyncio
import logging
import time
from collections import OrderedDict
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from .config import settings
from .geocode import street_key
from .street_dictionary import split_street

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 8.0
RETRY_SECONDS = 60
KEPT = 50
NEAREST = 8
STREET_WITHIN_M = 80
_USER_AGENT = "kp-front/1.0 (+https://github.com/feuerwehr-oberwil/kp-front)"

type LngLat = tuple[float, float]


class MonitorRoute(BaseModel):
    metres: int
    line: list[LngLat]


#: start, end and the street of the address as `street_key` writes it
type Key = tuple[LngLat, LngLat, str]

_routes: OrderedDict[Key, MonitorRoute] = OrderedDict()
_failed: dict[Key, float] = {}
_running: dict[Key, asyncio.Task[None]] = {}


def reset() -> None:
    """Forget every route (tests)."""
    _routes.clear()
    _failed.clear()
    _running.clear()


def _base() -> str:
    return settings.routing_url.rstrip("/")


def _point(p: LngLat) -> LngLat:
    return round(p[0], 5), round(p[1], 5)


async def _on_its_street(client: httpx.AsyncClient, end: LngLat, street: str) -> LngLat:
    """The point on the address's own street. A pin lies in a house, and the closest road can be the
    lane behind it: the way then leads around the block to a house beside the Magazin."""
    if not street:
        return end
    r = await client.get(f"{_base()}/nearest/v1/driving/{end[0]},{end[1]}", params={"number": NEAREST})
    r.raise_for_status()
    for near in r.json()["waypoints"]:
        if near["distance"] <= STREET_WITHIN_M and street_key(near["name"]) == street:
            return near["location"][0], near["location"][1]
    return end


async def _ask(key: Key) -> None:
    start, end, street = key
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS, headers={"User-Agent": _USER_AGENT}) as client:
            goal = await _on_its_street(client, end, street)
            r = await client.get(
                f"{_base()}/route/v1/driving/{start[0]},{start[1]};{goal[0]},{goal[1]}",
                params={"overview": "full", "geometries": "geojson"},
            )
            r.raise_for_status()
            best = r.json()["routes"][0]
        _routes[key] = MonitorRoute(metres=round(best["distance"]), line=best["geometry"]["coordinates"])
        while len(_routes) > KEPT:
            _routes.popitem(last=False)
        _failed.pop(key, None)
    except Exception as e:  # noqa: BLE001 – the alarm stands on the wall without a route too
        _failed[key] = time.monotonic()
        logger.warning("Route fetch failed: %s", type(e).__name__)
    finally:
        _running.pop(key, None)


def route(start: LngLat | None, end: LngLat | None, address: str | None = None) -> MonitorRoute | None:
    """The way as far as it is known now. A missing one is asked for in the background."""
    if start is None or end is None or urlsplit(settings.routing_url).scheme != "https":
        return None
    key = (_point(start), _point(end), street_key(split_street((address or "").split(",")[0])[0]))
    if key in _routes:
        return _routes[key]
    if key not in _running and time.monotonic() - _failed.get(key, -RETRY_SECONDS) >= RETRY_SECONDS:
        _running[key] = asyncio.create_task(_ask(key))
    return None
