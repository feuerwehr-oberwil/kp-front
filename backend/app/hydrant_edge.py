"""Where the station's hydrant data ends – the thin line around it on both maps.

Past that line «no hydrant drawn» means «we have no data», not «there is none»
(src/components/HydrantEdge draws it while the Hydranten Ebene is on).

* **Inside** counts what lies near a hydrant of the station's own GeoJSON layers, and the whole
  Einsatzgebiet (``underground.station_area``: the configured municipalities, else the one at the
  map centre): the layer is taken as complete there, so a wood without a hydrant is a
  «none». Narrow gaps between villages close.
* **Made** by the scheduler (the footprint job, ``tick``): once, then when the hydrant file or the
  Einsatzgebiet changes. A line made from other inputs than today's is not served: none is better
  than one that is wrong.
* **Stored** as one GeoJSON MultiPolygon in ``reference/hydrant-edge.json``, **served** by
  ``GET /api/reference/hydrant-edge`` (api/station_reference). A station without a hydrant layer has none.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from urllib.parse import unquote, urlsplit

import httpx
import numpy as np

from . import storage
from .geo_util import M_PER_DEG_EQUATOR, M_PER_DEG_LAT, haversine_m
from .models import DeploymentConfig, ReferenceDataset
from .underground import (
    MAX_REGION_M,
    RETRY_S,
    TIMEOUT_S,
    Area,
    Polygon,
    municipality_at,
    municipality_boundary,
    station_area,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

STORE_KEY = "reference/hydrant-edge.json"
#: raise it when the shape below changes: every station's line is then made again
SHAPE = 1
#: the edge runs this far outside the last hydrant …
MARGIN_M = 120.0
#: … and this far outside the Einsatzgebiet
BORDER_MARGIN_M = 60.0
#: a gap or bay narrower than twice this closes
GAP_M = 600.0
#: … but no neck narrower than twice this is left between two areas: nothing in it is known
NECK_M = 200.0
CELL_M = 10.0
#: a wide region gets coarser cells, never a larger grid
MAX_CELLS = 2500

_USER_AGENT = "kp-front (+https://github.com/feuerwehr-oberwil/kp-front)"
Point = tuple[float, float]


def _is_hydrant_layer(layer: dict) -> bool:
    """The client's rule (src/lib/karte/places · isHydrantLayer)."""
    named = f"{layer.get('id')} {layer.get('label')} {layer.get('symbol') or ''}"
    return bool(layer.get("geojson")) and layer.get("vectorKind") == "point" and bool(re.search("hydrant", named, re.I))


async def _hydrant_datasets(db: AsyncSession) -> list[ReferenceDataset]:
    """The files of every hydrant layer; none when one of them is not here."""
    config = await db.get(DeploymentConfig, 1)
    raw = config.config_json if config and isinstance(config.config_json, dict) else {}
    rows = []
    for layer in raw.get("referenceLayers") or []:
        path = unquote(urlsplit(str(layer.get("geojson") or "")).path)
        if _is_hydrant_layer(layer):
            row = await db.get(ReferenceDataset, path.removeprefix("/api/reference/"))
            if row is None or not row.storage_key:
                return []
            rows.append(row)
    return rows


def _points(keys: list[str]) -> list[Point]:
    out: list[Point] = []
    for key in keys:
        for feature in json.loads(storage.get_bytes(key)).get("features", []):
            geometry = feature.get("geometry") or {}
            coords = geometry.get("coordinates") or []
            for p in (
                [coords] if geometry.get("type") == "Point" else coords if geometry.get("type") == "MultiPoint" else []
            ):
                if len(p) >= 2 and all(isinstance(v, int | float) and math.isfinite(v) for v in p[:2]):
                    out.append((float(p[0]), float(p[1])))
    return out


_near_points: tuple[tuple[str, ...], list[Point]] | None = None


async def near(db: AsyncSession, place: Point, radius_m: float) -> list[Point]:
    """The hydrants around a place, for the wall monitor's close-up. The points stay in memory until the
    station loads another file. A layer that cannot be read is no hydrants, never a wall without its alarm."""
    global _near_points
    keys = tuple(row.storage_key for row in await _hydrant_datasets(db) if row.storage_key)
    if _near_points is None or _near_points[0] != keys:
        try:
            _near_points = (keys, await asyncio.to_thread(_points, list(keys)))
        except Exception as e:  # noqa: BLE001
            logger.warning("Hydrants for the monitor failed: %s", type(e).__name__)
            return []
    return [p for p in _near_points[1] if haversine_m(p[1], p[0], place[1], place[0]) <= radius_m]


def _grow(mask: np.ndarray, cells: float) -> np.ndarray:
    import cv2

    return cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_PRECISE) <= cells


def _shrink(mask: np.ndarray, cells: float) -> np.ndarray:
    return ~_grow(~mask, cells)


def _round_corners(ring: np.ndarray, step: float) -> np.ndarray:
    """Two passes of corner cutting: a line that is no road, border or house reads as drawn by hand.
    The sides are split at `step` first, so a corner moves by a part of that, not of a long side."""
    sides = []
    for a, b in zip(ring, np.roll(ring, -1, axis=0), strict=True):
        parts = math.ceil(float(np.hypot(*(b - a))) / step)
        sides.append(a + (b - a) * np.arange(parts)[:, None] / parts)
    ring = np.concatenate(sides)
    for _ in range(2):
        ahead = np.roll(ring, -1, axis=0)
        ring = np.stack([0.75 * ring + 0.25 * ahead, 0.25 * ring + 0.75 * ahead], axis=1).reshape(-1, 2)
    return ring


def edge(hydrants: list[Point], municipalities: list[Polygon]) -> list[list[list[Point]]]:
    """The area around the hydrants and the municipalities as closed polygon rings, a gap inside it as
    a hole; [] without a hydrant."""
    import cv2  # an optional extra (pyproject · georef): without it there is no line, and all else runs

    if not hydrants:
        return []
    borders = [[np.array(ring, float) for ring in poly] for poly in municipalities]
    every = np.concatenate([np.array(hydrants, float), *(poly[0] for poly in borders)])
    west, south = every.min(axis=0)
    east, north = every.max(axis=0)
    scale = np.array([M_PER_DEG_EQUATOR * math.cos(math.radians((south + north) / 2)), M_PER_DEG_LAT])
    span = float((np.array([east - west, north - south]) * scale).max())
    if span > MAX_REGION_M:
        raise ValueError(f"the hydrants span {span / 1000:.0f} km")
    pad = GAP_M + MARGIN_M
    cell = max(CELL_M, (span + 2 * pad) / MAX_CELLS)
    origin = np.array([west, south]) - pad / scale

    def to_cells(p: np.ndarray) -> np.ndarray:
        return np.rint((p - origin) * scale / cell).astype(np.int32)

    width, height = to_cells(np.array([[east, north]]))[0] + math.ceil(pad / cell) + 1
    near = np.zeros((height, width), bool)
    x, y = to_cells(np.array(hydrants, float)).T
    near[y, x] = True
    around = near = _grow(near, MARGIN_M / cell)
    home = np.zeros((height, width), np.uint8)
    enclaves = np.zeros((height, width), np.uint8)
    for poly in borders:
        cv2.fillPoly(home, [to_cells(ring) for ring in poly], 1)
        for hole in poly[1:]:
            cv2.fillPoly(enclaves, [to_cells(hole)], 1)
    if borders:
        near = near | _grow(home.astype(bool), BORDER_MARGIN_M / cell)
    closed = _shrink(_grow(near, GAP_M / cell), GAP_M / cell)
    near = near | _grow(_shrink(closed, NECK_M / cell), NECK_M / cell)
    # another brigade's village inside the municipality is known only where it has hydrants
    near &= (enclaves == 0) | (home == 1) | around
    contours, tree = cv2.findContours(near.astype(np.uint8), cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    polygons: dict[int, list[list[Point]]] = {}
    # outer rings first (parent -1), then each hole to its own
    for i in sorted(range(len(contours)), key=lambda i: int(tree[0][i][3])):
        corners = cv2.approxPolyDP(contours[i], 1.5, True).reshape(-1, 2).astype(float)
        if len(corners) < 3:
            continue
        ring = [
            (round(float(a), 6), round(float(b), 6))
            for a, b in _round_corners(corners, BORDER_MARGIN_M / cell) * cell / scale + origin
        ]
        parent = int(tree[0][i][3])
        polygons.setdefault(i if parent < 0 else parent, []).append([*ring, ring[0]])
    return list(polygons.values())


# --- the store -----------------------------------------------------------------------------------

#: the inputs that failed last, and when: another file does not wait for them
_failed: tuple[str, float] | None = None


def _load() -> dict | None:
    if not storage.exists(STORE_KEY):
        return None
    try:
        data = json.loads(storage.get_bytes(STORE_KEY))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("geometry"), dict) else None


async def _inputs(db: AsyncSession) -> tuple[str, list[ReferenceDataset], Area | None]:
    """What today's line is made from, and its signature. No network."""
    layers = await _hydrant_datasets(db)
    area = await station_area(db)
    # the station's objects have no part in it
    where = [area.municipalities, None if area.municipalities else area.centre] if area else None
    return json.dumps([SHAPE, where, [[row.id, row.storage_key] for row in layers]]), layers, area


async def _borders(client: httpx.AsyncClient, area: Area) -> list[Polygon]:
    numbers = area.municipalities
    if not numbers and area.centre is not None:
        home = await municipality_at(client, *area.centre)
        if home is None:
            raise ValueError("no municipality at the map centre")
        numbers = [home]
    out: list[Polygon] = []
    for number in numbers:
        border = await municipality_boundary(client, number)
        if not border or not all(poly and poly[0] for poly in border):
            raise ValueError(f"municipality {number} has no border")  # never a part as the whole
        out += border
    return out


def _payload(have: str | None, key: str) -> bytes:
    data = _load()
    if data is None or data.get("key") != key or not data.get("count"):
        return json.dumps({"enabled": False}).encode()
    head = {"enabled": True, "fetchedAt": data["fetchedAt"], "count": data["count"]}
    body = {**head, "unchanged": True} if have == data["fetchedAt"] else {**head, "geometry": data["geometry"]}
    return json.dumps(body, separators=(",", ":")).encode()


async def payload(db: AsyncSession, have: str | None) -> bytes:
    """The answer of ``GET /api/reference/hydrant-edge``, in the shape of ``houses.payload``."""
    key, _, _ = await _inputs(db)
    return await asyncio.to_thread(_payload, have, key)


async def tick(db: AsyncSession, *, client: httpx.AsyncClient | None = None) -> int:
    """Make the line again when the hydrant data or the Einsatzgebiet changed. Returns the number of
    areas stored (0 = nothing to do, or failed)."""
    global _failed
    key, layers, area = await _inputs(db)
    held = await asyncio.to_thread(_load)
    if (held.get("key") if held else None) == key or (held is None and not layers):
        return 0
    if _failed is not None and _failed[0] == key and time.monotonic() - _failed[1] < RETRY_S:
        return 0
    own = client is None
    cli = client or httpx.AsyncClient(timeout=TIMEOUT_S, headers={"User-Agent": _USER_AGENT})
    try:
        borders = await _borders(cli, area) if area and layers else []
        hydrants = await asyncio.to_thread(_points, [row.storage_key for row in layers if row.storage_key])
        polygons = await asyncio.to_thread(edge, hydrants, borders)
    except (ImportError, httpx.HTTPError, OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError) as e:
        _failed = (key, time.monotonic())
        logger.warning("hydrant edge: not made: %s", e)
        return 0
    finally:
        if own:
            await cli.aclose()
    _failed = None
    out: dict[str, Any] = {
        "key": key,
        "fetchedAt": datetime.now(UTC).isoformat(),
        # the hydrants, not the areas: the app draws the line only around the same number of them
        "count": len(hydrants) if polygons else 0,
        "geometry": {"type": "MultiPolygon", "coordinates": polygons},
    }
    await asyncio.to_thread(storage.put_bytes, STORE_KEY, json.dumps(out, separators=(",", ":")).encode())
    logger.info("hydrant edge: %d area(s) around %d hydrants", len(polygons), len(hydrants))
    return len(polygons)
