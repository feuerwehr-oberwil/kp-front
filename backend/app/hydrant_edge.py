"""Where the station's hydrant data ends – the thin line around it on both maps.

Past that line «no hydrant drawn» means «we have no data», not «there is none»
(src/components/HydrantEdge draws it while the Hydranten Ebene is on).

* **Inside** counts what lies near a hydrant of the station's own GeoJSON layers, and the whole
  Einsatzgebiet (``underground.station_area`` / ``resolve``: the configured municipalities, else the
  one at the map centre): the layer is taken as complete there, so a wood without a hydrant is a
  «none». Narrow gaps between villages close.
* **Made** by the scheduler (the footprint job, ``tick``): once, then when the hydrant file or the
  Einsatzgebiet changes. A failed ask for the municipality's border keeps the stored line.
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

import cv2
import httpx
import numpy as np

from . import storage
from .geo_util import M_PER_DEG_EQUATOR, M_PER_DEG_LAT
from .models import DeploymentConfig, ReferenceDataset
from .underground import MAX_REGION_M, RETRY_S, TIMEOUT_S, Polygon, Ring, as_geojson, resolve, station_area

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

STORE_KEY = "reference/hydrant-edge.json"
#: raise it when the shape below changes: every station's line is then made again
SHAPE = 1
#: hydrants up to twice this apart belong to one area …
REACH_M = 500.0
#: … whose edge runs this far outside the last hydrant
MARGIN_M = 120.0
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
    config = await db.get(DeploymentConfig, 1)
    raw = config.config_json if config and isinstance(config.config_json, dict) else {}
    rows = []
    for layer in raw.get("referenceLayers") or []:
        path = unquote(urlsplit(str(layer.get("geojson") or "")).path)
        if _is_hydrant_layer(layer) and path.startswith("/api/reference/"):
            row = await db.get(ReferenceDataset, path.removeprefix("/api/reference/"))
            if row and row.storage_key:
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


def _grow(mask: np.ndarray, cells: float) -> np.ndarray:
    return cv2.distanceTransform((~mask).astype(np.uint8), cv2.DIST_L2, cv2.DIST_MASK_PRECISE) <= cells


def _shrink(mask: np.ndarray, cells: float) -> np.ndarray:
    return ~_grow(~mask, cells)


def _round_corners(ring: np.ndarray) -> np.ndarray:
    """Two passes of corner cutting: a line that is no road, border or house reads as drawn by hand."""
    for _ in range(2):
        ahead = np.roll(ring, -1, axis=0)
        ring = np.stack([0.75 * ring + 0.25 * ahead, 0.25 * ring + 0.75 * ahead], axis=1).reshape(-1, 2)
    return ring


def edge(hydrants: list[Point], municipalities: list[Polygon]) -> list[Ring]:
    """The outer rings around the hydrants and the municipalities; [] without a hydrant."""
    if not hydrants:
        return []
    borders = [np.array(poly[0], float) for poly in municipalities if poly]
    every = np.concatenate([np.array(hydrants, float), *borders])
    west, south = every.min(axis=0)
    east, north = every.max(axis=0)
    scale = np.array([M_PER_DEG_EQUATOR * math.cos(math.radians((south + north) / 2)), M_PER_DEG_LAT])
    span = float((np.array([east - west, north - south]) * scale).max())
    if span > MAX_REGION_M:
        raise ValueError(f"the hydrants span {span / 1000:.0f} km")
    pad = REACH_M + GAP_M + MARGIN_M
    cell = max(CELL_M, (span + 2 * pad) / MAX_CELLS)
    origin = np.array([west, south]) - pad / scale

    def to_cells(p: np.ndarray) -> np.ndarray:
        return np.rint((p - origin) * scale / cell).astype(np.int32)

    width, height = to_cells(np.array([[east, north]]))[0] + math.ceil(pad / cell) + 1
    near = np.zeros((height, width), bool)
    x, y = to_cells(np.array(hydrants, float)).T
    near[y, x] = True
    near = _shrink(_grow(near, REACH_M / cell), (REACH_M - MARGIN_M) / cell)
    home = np.zeros((height, width), np.uint8)
    for border in borders:
        cv2.fillPoly(home, [to_cells(border)], 1)
    if borders:
        near |= _grow(home.astype(bool), BORDER_MARGIN_M / cell)
    closed = _shrink(_grow(near, GAP_M / cell), GAP_M / cell)
    near |= _grow(_shrink(closed, NECK_M / cell), NECK_M / cell)
    contours, _ = cv2.findContours(near.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    rings = []
    for contour in contours:
        corners = cv2.approxPolyDP(contour, 1.5, True).reshape(-1, 2).astype(float)
        if len(corners) >= 3:
            rings.append([(float(a), float(b)) for a, b in _round_corners(corners) * cell / scale + origin])
    return rings


# --- the store -----------------------------------------------------------------------------------

_failed_at: float | None = None


def _load() -> dict | None:
    if not storage.exists(STORE_KEY):
        return None
    try:
        data = json.loads(storage.get_bytes(STORE_KEY))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("geometry"), dict) else None


def payload(have: str | None) -> bytes:
    """The answer of ``GET /api/reference/hydrant-edge``, in the shape of ``houses.payload``."""
    data = _load()
    if data is None or not data.get("count"):
        return json.dumps({"enabled": False}).encode()
    head = {"enabled": True, "fetchedAt": data["fetchedAt"], "count": data["count"]}
    body = {**head, "unchanged": True} if have == data["fetchedAt"] else {**head, "geometry": data["geometry"]}
    return json.dumps(body, separators=(",", ":")).encode()


async def tick(db: AsyncSession, *, client: httpx.AsyncClient | None = None) -> int:
    """Make the line again when the hydrant data or the Einsatzgebiet changed. Returns the number of
    rings stored (0 = nothing to do, or failed)."""
    global _failed_at
    layers = await _hydrant_datasets(db)
    area = await station_area(db)
    # the station's objects have no part in it
    where = [area.municipalities, None if area.municipalities else area.centre] if area else None
    key = json.dumps([SHAPE, where, [[row.id, row.current_version] for row in layers]])
    held = await asyncio.to_thread(_load)
    if (held.get("key") if held else None) == key or (held is None and not layers):
        return 0
    if _failed_at is not None and time.monotonic() - _failed_at < RETRY_S:
        return 0
    own = client is None
    cli = client or httpx.AsyncClient(timeout=TIMEOUT_S, headers={"User-Agent": _USER_AGENT})
    try:
        polygons = (await resolve(cli, area)).polygons if area and layers else []
        hydrants = await asyncio.to_thread(_points, [row.storage_key for row in layers if row.storage_key])
        rings = await asyncio.to_thread(edge, hydrants, polygons)
    except (httpx.HTTPError, OSError, ValueError, KeyError, TypeError, AttributeError, RuntimeError) as e:
        _failed_at = time.monotonic()
        logger.warning("hydrant edge: not made: %s", e)
        return 0
    finally:
        if own:
            await cli.aclose()
    _failed_at = None
    out: dict[str, Any] = {
        "key": key,
        "fetchedAt": datetime.now(UTC).isoformat(),
        "count": len(rings),
        "geometry": as_geojson(rings),
    }
    await asyncio.to_thread(storage.put_bytes, STORE_KEY, json.dumps(out, separators=(",", ":")).encode())
    logger.info("hydrant edge: %d ring(s) around %d hydrants", len(rings), len(hydrants))
    return len(rings)
