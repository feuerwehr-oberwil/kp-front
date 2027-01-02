"""Where the station's vehicles are, for the wall monitor (api/monitor).

The times come from the Einsatz (``reportMeta.fahrzeuge``: the milestone webhook, the server's GPS
presence and what the crew typed). For a vehicle without any time the tracker can say that it stands at
the Magazin. ⚠️ No time and no usable position is «not known», never «has not left». The live position of
each vehicle outside the Magazin is on the maps (:func:`on_the_road`).

The monitor never waits for the tracking server: :func:`_positions` answers from memory and asks in the
background.
"""

import asyncio
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel

from .geo_util import haversine_m
from .schemas import FleetVehicle
from .traccar import VehiclePosition, cached_vehicle_positions, fake_positions, fleet_source
from .vehicle_presence import _utc, fleet_vehicle_for, parse_time

logger = logging.getLogger(__name__)

REFRESH_SECONDS = 15
#: An answer older than this no longer says where a vehicle is.
MAX_AGE_SECONDS = 120
#: A tracker on a parked vehicle sleeps and reports once an hour; it wakes when the vehicle moves. So a fix
#: counts for that hour and a margin, connected or not.
MAX_FIX_AGE = timedelta(minutes=75)
#: The Magazin's forecourt belongs to it, the street behind it does not.
AT_STATION_M = 80.0

type LngLat = tuple[float, float]
type Step = Literal["left", "on_scene", "back"]

#: the fields of a vehicle's times on the Rapport, in the order they happen
STEPS: tuple[tuple[str, Step], ...] = (("ausgerueckt", "left"), ("vorOrt", "on_scene"), ("zurueck", "back"))


class MonitorVehicle(BaseModel):
    label: str
    #: None = not known
    state: Literal["left", "on_scene", "back", "station"] | None
    #: since when; None for «station»
    at: datetime | None


class MonitorPosition(BaseModel):
    """Where a vehicle's tracker last saw it, outside the Magazin."""

    label: str
    lng: float
    lat: float
    at: datetime


_last: tuple[float, list[VehiclePosition]] | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests)."""
    global _last, _tried_at, _running
    _last = _tried_at = _running = None


async def _ask() -> None:
    global _last
    try:
        _last = (time.monotonic(), await cached_vehicle_positions())
    except Exception as e:  # noqa: BLE001 – the wall stands without the trackers too
        logger.warning("Vehicle positions for the monitor failed: %s", type(e).__name__)


def _positions() -> list[VehiclePosition]:
    global _tried_at, _running
    source = fleet_source()
    if source != "traccar":
        return list(fake_positions) if source else []
    clock = time.monotonic()
    if (_tried_at is None or clock - _tried_at >= REFRESH_SECONDS) and (_running is None or _running.done()):
        _tried_at = clock
        _running = asyncio.create_task(_ask())
    return _last[1] if _last and clock - _last[0] < MAX_AGE_SECONDS else []


def _fixes(fleet: list[FleetVehicle]) -> dict[str, VehiclePosition]:
    """The usable position of each of the station's vehicles, by its id."""
    oldest = datetime.now(UTC) - MAX_FIX_AGE
    return {
        vehicle: p
        for p in (_positions() if fleet else [])
        if _utc(p.last_update) > oldest and (vehicle := fleet_vehicle_for(p, fleet))
    }


def _stands_at(station: LngLat, p: VehiclePosition) -> bool:
    return haversine_m(p.latitude, p.longitude, station[1], station[0]) <= AT_STATION_M


def at_station(station: LngLat | None, fleet: list[FleetVehicle]) -> set[str]:
    """The ids of the vehicles whose tracker stands at the Magazin."""
    if station is None:
        return set()
    return {vehicle for vehicle, p in _fixes(fleet).items() if _stands_at(station, p)}


def on_the_road(station: LngLat | None, fleet: list[FleetVehicle]) -> list[MonitorPosition]:
    """The live position of every vehicle that is not at the Magazin; none while nobody knows where that is."""
    if station is None:
        return []
    label = {v.id: v.label for v in fleet}
    return [
        MonitorPosition(label=label[vehicle], lng=p.longitude, lat=p.latitude, at=_utc(p.last_update))
        for vehicle, p in _fixes(fleet).items()
        if not _stands_at(station, p)
    ]


def vehicles(workspace: Any, fleet: list[FleetVehicle], here: set[str]) -> list[MonitorVehicle]:
    """The station's vehicles in its order, each with the last thing that is known about it."""
    meta = workspace.get("reportMeta") if isinstance(workspace, dict) else None
    rows = meta.get("fahrzeuge") if isinstance(meta, dict) else None
    times = {row.get("id"): row for row in (rows if isinstance(rows, list) else []) if isinstance(row, dict)}
    out = []
    for vehicle in fleet:
        row = times.get(vehicle.id, {})
        known = [(at, state) for field, state in STEPS if (at := parse_time(row.get(field)))]
        if known:
            # to the minute, and the later step wins: a tracker can report two in one breath
            at, state = max(reversed(known), key=lambda s: s[0].replace(second=0, microsecond=0))
            out.append(MonitorVehicle(label=vehicle.label, state=state, at=at))
        else:
            out.append(MonitorVehicle(label=vehicle.label, state="station" if vehicle.id in here else None, at=None))
    return out
