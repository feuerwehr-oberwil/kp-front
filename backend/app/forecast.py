"""The weather for the wall monitor's waiting screen (api/monitor): now, the next hours, the next days.

Open-Meteo answers it (``OPEN_METEO_URL``, the one app/weather uses; empty = no weather) for
``monitor.station``, and only while ``monitor.weather`` is on. The coordinate that leaves the server is the
Magazin's, never an Einsatz's.

The monitor never waits for it: :func:`forecast` answers from memory and asks in the background. An old
answer is not shown, because «Jetzt» would be a lie.
"""

import asyncio
import logging
import time
from datetime import UTC, date, datetime
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel

from .config import settings

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 10.0
REFRESH_SECONDS = 15 * 60
RETRY_SECONDS = 2 * 60
MAX_AGE_SECONDS = 60 * 60
STEP_HOURS = 3
STEPS = 6
DAYS = 4
#: The strongest gusts of the day ahead, for the storm card: 12 steps of 2 hours.
GUST_STEP_HOURS = 2
GUST_STEPS = 12
#: From here on a WMO code means something falls; 95 and up is a thunderstorm.
_WET, _THUNDER = 51, 95
_OVERCAST = 3
_HOURLY = "temperature_2m,precipitation,weather_code,wind_gusts_10m,wind_direction_10m,is_day"
_DAILY = "temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,wind_gusts_10m_max"

type LngLat = tuple[float, float]


class WeatherNow(BaseModel):
    temp: float
    wind: float
    gust: float
    #: where the wind comes from, 0 = north
    wind_dir: float
    code: int
    is_day: bool


class WeatherHour(BaseModel):
    #: the start of a step of three hours; rain and gust are those of the whole step
    at: datetime
    temp: float
    rain: float
    gust: float
    wind_dir: float
    code: int
    is_day: bool


class WeatherDay(BaseModel):
    day: date
    high: float
    low: float
    rain: float
    gust: float
    code: int


class WeatherGust(BaseModel):
    #: the start of a step of two hours
    at: datetime
    gust: float


class MonitorWeather(BaseModel):
    now: WeatherNow
    hours: list[WeatherHour]
    days: list[WeatherDay]
    gusts: list[WeatherGust]


_last: tuple[float, LngLat, MonitorWeather] | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests)."""
    global _last, _tried_at, _running
    _last = _tried_at = _running = None


def _dry(code: int, rain: float) -> int:
    """No rain cloud above «0 mm»."""
    return _OVERCAST if _WET <= code < _THUNDER and rain < 0.1 else code


def parse(data: dict) -> MonitorWeather:
    """Open-Meteo's answer as the wall shows it. Raises on one that is not complete."""
    cur, h, d, offset = data["current"], data["hourly"], data["daily"], data["utc_offset_seconds"]
    hours = []
    for i, at in enumerate(h["time"]):
        # in the station's own clock: 0, 3, 6 …
        if at <= cur["time"] or (at + offset) // 3600 % STEP_HOURS:
            continue
        # rain and gusts of an hour are those of the hour BEFORE its stamp
        step = slice(i + 1, i + 1 + STEP_HOURS)
        rain = sum(h["precipitation"][step])
        hours.append(
            WeatherHour(
                at=datetime.fromtimestamp(at, UTC),
                temp=h["temperature_2m"][i],
                rain=rain,
                gust=max(h["wind_gusts_10m"][step]),
                wind_dir=h["wind_direction_10m"][i],
                code=_dry(max(h["weather_code"][i : i + STEP_HOURS]), rain),
                is_day=bool(h["is_day"][i]),
            )
        )
        if len(hours) == STEPS:
            break
    days = [
        WeatherDay(
            day=datetime.fromtimestamp(d["time"][i] + offset, UTC).date(),
            high=d["temperature_2m_max"][i],
            low=d["temperature_2m_min"][i],
            rain=d["precipitation_sum"][i],
            gust=d["wind_gusts_10m_max"][i],
            code=_dry(d["weather_code"][i], d["precipitation_sum"][i]),
        )
        for i in range(1, 1 + DAYS)
    ]
    now = WeatherNow(
        temp=cur["temperature_2m"],
        wind=cur["wind_speed_10m"],
        gust=cur["wind_gusts_10m"],
        wind_dir=cur["wind_direction_10m"],
        code=cur["weather_code"],
        is_day=bool(cur["is_day"]),
    )
    first = next(i for i, at in enumerate(h["time"]) if at + 3600 > cur["time"])
    gusts = [
        WeatherGust(
            at=datetime.fromtimestamp(h["time"][i], UTC), gust=max(h["wind_gusts_10m"][i + 1 : i + 1 + GUST_STEP_HOURS])
        )
        for i in range(first, first + GUST_STEPS * GUST_STEP_HOURS, GUST_STEP_HOURS)
    ]
    return MonitorWeather(now=now, hours=hours, days=days, gusts=gusts)


async def _ask(place: LngLat) -> None:
    global _last
    params: dict[str, str | float] = {
        "longitude": place[0],
        "latitude": place[1],
        "current": "temperature_2m,wind_speed_10m,wind_gusts_10m,wind_direction_10m,weather_code,is_day",
        "hourly": _HOURLY,
        "daily": _DAILY,
        "wind_speed_unit": "kmh",
        "timezone": "auto",
        "timeformat": "unixtime",
        "forecast_days": 1 + DAYS,
    }
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            r = await client.get(settings.open_meteo_url, params=params)
            r.raise_for_status()
            _last = (time.monotonic(), place, parse(r.json()))
    except Exception as e:  # noqa: BLE001 – a wall without weather is still a wall
        logger.warning("Forecast fetch failed: %s", type(e).__name__)


def forecast(station: LngLat | None) -> MonitorWeather | None:
    """The weather at the Magazin as far as it is known and not old."""
    global _tried_at, _running
    if station is None or urlsplit(settings.open_meteo_url).scheme != "https":
        return None
    place = (round(station[0], 2), round(station[1], 2))
    clock = time.monotonic()
    kept = _last if _last and _last[1] == place else None
    old = kept is None or clock - kept[0] >= REFRESH_SECONDS
    rested = _tried_at is None or clock - _tried_at >= RETRY_SECONDS
    if old and rested and (_running is None or _running.done()):
        _tried_at = clock
        _running = asyncio.create_task(_ask(place))
    return kept[2] if kept and clock - kept[0] < MAX_AGE_SECONDS else None
