"""Traccar GPS integration — lifted from kp-rueck (severing the kp-rueck dependency).

One Traccar session, kept until Traccar refuses it or the credentials change. Speed converted
knots→km/h. The VehiclePosition shape is byte-for-byte what the frontend's useVehiclePositions
already consumes.

Two things sit in front of the client (24.09.2026, post-mortem of the Übung on 23.09.2026):

* ``cached_vehicle_positions`` — every open device polls ``/api/traccar/positions`` every 15 s,
  and each poll used to be one Traccar LOGIN plus two reads. One answer now serves every device
  for ``POSITIONS_CACHE_SECONDS``, single-flight.
* ``fleet_positions`` — the ONE source the scheduler's sweep reads: the injected fake fleet when
  ``TRACCAR_FAKE`` is on, else Traccar. The fake fleet used to be served to the map only, so
  nothing the server derives from the feed (the replay track, «vor Ort» / «verlassen») could be
  exercised on dev or demo data.
"""

import asyncio
import time
from datetime import datetime
from typing import Any
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel


class VehiclePosition(BaseModel):
    device_id: int
    device_name: str
    unique_id: str
    status: str
    latitude: float
    longitude: float
    speed: float | None = None  # km/h
    course: float | None = None
    last_update: datetime
    address: str | None = None


class VehicleTrail(BaseModel):
    device_id: int
    device_name: str
    points: list[dict]  # [{lat, lng, ts, course, speed}]


class TraccarClient:
    """Client whose credentials are resolved PER CALL, never at construction; the one state it
    keeps is the Traccar session of the last login (``_login``).

    ⚠️ They used to be read in ``__init__``, which ran at import — so the module-level
    ``traccar_client`` below froze whatever ``.env`` said at boot and a station could not
    connect its fleet tracking without a restart. Every read now goes through
    ``app.credentials``, which serves ``.env`` first and the admin-set value otherwise; the
    properties are the same three names, so nothing downstream changed.
    """

    #: (URL, account, password) of the last login and its session cookies. Reused until Traccar
    #: answers 401 or the credentials change, so a poll is two reads instead of a login and two
    #: reads. In memory only, like the credential snapshot it is keyed by.
    _login: tuple[tuple[str, str, str], httpx.Cookies] | None = None

    @property
    def base_url(self) -> str:
        from .credentials import get as credential

        return credential("traccar_url").rstrip("/")

    @property
    def email(self) -> str:
        from .credentials import get as credential

        return credential("traccar_email")

    @property
    def password(self) -> str:
        from .credentials import get as credential

        return credential("traccar_password")

    @property
    def host(self) -> str | None:
        """The Traccar server hostname (no scheme/credentials) for status display, or None."""
        return urlsplit(self.base_url).hostname if self.base_url else None

    @property
    def is_configured(self) -> bool:
        # SSRF defence-in-depth: the Traccar URL is config-driven (not user input), but pin
        # it to https so a mis-set TRACCAR_URL can't be aimed at an internal http
        # endpoint. All requests build off this single base_url, so guarding it here covers
        # every outbound call below.
        if not (self.base_url and self.email and self.password):
            return False
        return urlsplit(self.base_url).scheme == "https"

    def _kept(self, key: tuple[str, str, str]) -> httpx.Cookies | None:
        """The session of the last login, if it was made with these credentials."""
        login = self._login
        return login[1] if login is not None and login[0] == key else None

    async def _log_in(self, client: httpx.AsyncClient, key: tuple[str, str, str]) -> httpx.Cookies:
        self._login = None
        r = await client.post(f"{key[0]}/api/session", data={"email": key[1], "password": key[2]}, timeout=10.0)
        r.raise_for_status()
        self._login = (key, r.cookies)
        return r.cookies

    async def get_vehicle_positions(self) -> list[VehiclePosition]:
        if not self.is_configured:
            return []
        async with httpx.AsyncClient() as client:
            call = _Call(self, client)
            dev_r = await call.get("/api/devices")
            dev_r.raise_for_status()
            devices = {d["id"]: d for d in dev_r.json()}
            pos_r = await call.get("/api/positions")
            pos_r.raise_for_status()
            result: list[VehiclePosition] = []
            for pos in pos_r.json():
                device = devices.get(pos["deviceId"])
                if not device:
                    continue  # positions with no matching device are dropped
                speed_kmh = pos["speed"] * 1.852 if pos.get("speed") is not None else None
                result.append(
                    VehiclePosition(
                        device_id=pos["deviceId"],
                        device_name=device["name"],
                        unique_id=device["uniqueId"],
                        status=device.get("status", "unknown"),
                        latitude=pos["latitude"],
                        longitude=pos["longitude"],
                        speed=speed_kmh,
                        course=pos.get("course"),
                        last_update=pos["deviceTime"],
                        address=pos.get("address"),
                    )
                )
            return result

    async def get_trails(self, minutes: int = 30) -> list[VehicleTrail]:
        if not self.is_configured:
            return []
        from datetime import UTC, timedelta

        now = datetime.now(UTC)
        frm = now - timedelta(minutes=minutes)
        async with httpx.AsyncClient() as client:
            call = _Call(self, client)
            dev_r = await call.get("/api/devices")
            dev_r.raise_for_status()
            devices = dev_r.json()

            # One history request per device — run them concurrently instead of serially so
            # the endpoint's latency is ~one request, not N. Bounded by a semaphore so a large
            # fleet can't open an unbounded number of sockets against Traccar at once.
            sem = asyncio.Semaphore(8)

            async def fetch_one(d: dict) -> VehicleTrail | None:
                async with sem:
                    hr = await call.get(
                        "/api/positions",
                        params={"deviceId": d["id"], "from": frm.isoformat(), "to": now.isoformat()},
                        wait_s=15.0,
                    )
                if hr.status_code != 200:
                    return None
                pts = [
                    {
                        "lat": p["latitude"],
                        "lng": p["longitude"],
                        "ts": p["deviceTime"],
                        "course": p.get("course"),
                        "speed": (p["speed"] * 1.852 if p.get("speed") is not None else None),
                    }
                    for p in hr.json()
                ]
                if not pts:
                    return None
                return VehicleTrail(device_id=d["id"], device_name=d["name"], points=pts)

            results = await asyncio.gather(*(fetch_one(d) for d in devices))
            return [t for t in results if t is not None]


class _Call:
    """The session of ONE positions or trails call. It starts on the kept session, or logs in.
    A 401 on the kept session means Traccar dropped it: the call logs in once – concurrent reads
    share that login – and repeats each refused read once. A 401 on a session made during this
    call is answered as it is, as it always was. The credentials are read once, so a change in
    /admin during the call cannot split it across two servers."""

    def __init__(self, traccar: TraccarClient, client: httpx.AsyncClient) -> None:
        self._traccar = traccar
        self._client = client
        self._key = (traccar.base_url, traccar.email, traccar.password)
        self._kept = traccar._kept(self._key)
        self._kept_refused = False
        self._fresh: asyncio.Task[httpx.Cookies] | None = None

    async def _cookies(self) -> httpx.Cookies:
        if self._kept is not None and not self._kept_refused:
            return self._kept
        if self._fresh is None:
            self._fresh = asyncio.ensure_future(self._traccar._log_in(self._client, self._key))
        return await self._fresh

    async def get(self, path: str, *, params: dict[str, Any] | None = None, wait_s: float = 10.0) -> httpx.Response:
        url = f"{self._key[0]}{path}"
        cookies = await self._cookies()
        r = await self._client.get(url, params=params, cookies=cookies, timeout=wait_s)
        if r.status_code == 401 and self._kept is not None and cookies is self._kept:
            self._kept_refused = True
            r = await self._client.get(url, params=params, cookies=await self._cookies(), timeout=wait_s)
        return r


traccar_client = TraccarClient()


#: How long one Traccar answer serves every device. The map polls every 15 s per device; three
#: devices on one login were three Traccar logins every 15 s for the same fleet.
POSITIONS_CACHE_SECONDS = 10.0

# (whose answer — the credential identity, so a changed URL, account OR password is a miss —,
# monotonic time, answer). Only ANSWERS are cached: an error is handed to every request that
# was waiting on the same fetch (single-flight, below) and forgotten, so the next poll asks
# Traccar again instead of repeating a stale failure for ten seconds.
_positions_cache: tuple[tuple[str, str, str], float, list[VehiclePosition]] | None = None
_positions_inflight: tuple[tuple[str, str, str], asyncio.Future[list[VehiclePosition]]] | None = None


def _credential_identity() -> tuple[str, str, str]:
    """Who the answer belongs to: URL, account and password, compared in memory only. Never
    logged, never stored anywhere but this process — where the credential snapshot
    (`app.credentials`) holds the same password already; a digest of it would add nothing but a
    weak-hash finding."""
    return (traccar_client.base_url, traccar_client.email, traccar_client.password)


async def cached_vehicle_positions() -> list[VehiclePosition]:
    """``traccar_client.get_vehicle_positions()``, answered at most once per
    ``POSITIONS_CACHE_SECONDS`` for everybody. Single-flight: a request that arrives while a fetch
    for the same credentials is running waits for THAT fetch — its answer or its error."""
    global _positions_cache, _positions_inflight
    key = _credential_identity()
    hit = _positions_cache
    if hit is not None and hit[0] == key and time.monotonic() - hit[1] < POSITIONS_CACHE_SECONDS:
        return list(hit[2])
    flight = _positions_inflight
    if flight is not None and flight[0] == key and not flight[1].done():
        try:
            return list(await asyncio.shield(flight[1]))
        except asyncio.CancelledError:
            # the FETCHING request was cancelled (its client went away) — not this one: fetch
            task = asyncio.current_task()
            if not flight[1].cancelled() or (task is not None and task.cancelling()):
                raise
    future: asyncio.Future[list[VehiclePosition]] = asyncio.get_running_loop().create_future()
    _positions_inflight = (key, future)
    try:
        answer = await traccar_client.get_vehicle_positions()
    except Exception as e:
        future.set_exception(e)
        future.exception()  # retrieved: nobody waiting is not an «exception never retrieved»
        raise
    else:
        _positions_cache = (key, time.monotonic(), answer)
        future.set_result(answer)
    finally:
        if not future.done():
            future.cancel()  # this fetch was cancelled; a waiter fetches for itself
        if _positions_inflight is not None and _positions_inflight[1] is future:
            _positions_inflight = None
    return list(answer)


def reset_positions_cache() -> None:
    """Tests, and nothing else."""
    global _positions_cache, _positions_inflight
    _positions_cache = None
    _positions_inflight = None


#: The injected fake fleet (``POST /api/traccar/fake``) — in memory only, a restart clears it and
#: the scenario CLI re-injects. Never consulted while ``TRACCAR_FAKE`` is off.
fake_positions: list[VehiclePosition] = []


def fleet_source() -> str | None:
    """Where the vehicle feed comes from: ``"fake"``, ``"traccar"``, or None (no feed)."""
    from .config import settings

    if settings.traccar_fake:
        return "fake"
    return "traccar" if traccar_client.is_configured else None


async def fleet_positions() -> list[VehiclePosition]:
    """The fleet as the SERVER sees it — the same list the map is served, fake or real.

    Uncached on purpose: the sweep asks every 30 s, and a sweep that read a 10 s old answer
    would stamp nothing wrong but would make its own tests order-dependent for no gain."""
    source = fleet_source()
    if source == "fake":
        return list(fake_positions)
    if source == "traccar":
        return await traccar_client.get_vehicle_positions()
    return []
