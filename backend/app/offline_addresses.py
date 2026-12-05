"""Publish the station's slice of swisstopo's address register in the reference store.

Run python -m app.offline_addresses [register.zip] for a manual refresh.
"""

import argparse
import asyncio
import csv
import hashlib
import io
import json
import math
import tempfile
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import unquote, urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import storage
from .database import async_session_maker
from .geo_util import lv95_to_wgs84
from .models import DeploymentConfig, ObjectSite, ReferenceDataset
from .reference_buildings import bbox_of
from .schemas import load_stored_config
from .swiss_projection import address_coordinates

ID = "addresses"
ROOT = "https://data.geo.admin.ch/ch.swisstopo.amtliches-gebaeudeadressverzeichnis/"
URL = ROOT + "amtliches-gebaeudeadressverzeichnis_ch/amtliches-gebaeudeadressverzeichnis_ch_2056.csv.zip"
type Box = tuple[float, float, float, float]


def _extent(node: object, bounds: list[float]) -> None:
    """Collect GeoJSON coordinates, ignoring properties and foreign members."""
    if isinstance(node, dict):
        for key in ("features", "geometry", "geometries", "coordinates"):
            _extent(node.get(key), bounds)
    elif isinstance(node, list):
        if len(node) >= 2 and all(isinstance(n, (int, float)) for n in node[:2]):
            x, y = node[:2]
            if abs(x) <= 180 and abs(y) <= 85:
                bounds[:] = [min(bounds[0], x), min(bounds[1], y), max(bounds[2], x), max(bounds[3], y)]
        else:
            for part in node:
                _extent(part, bounds)


def _layer_extent(key: str, bounds: list[float]) -> None:
    _extent(json.loads(storage.get_bytes(key)), bounds)


async def area(db: AsyncSession) -> tuple[set[str], Box | None]:
    """Prefer BFS municipality codes, else match the native basemap fallback extent."""
    raw = await db.get(DeploymentConfig, 1)
    config = load_stored_config(raw.config_json if raw else {})
    municipalities = set(map(str, config.map.serviceArea.municipalities))
    if municipalities:
        return municipalities, None
    bounds = [math.inf, math.inf, -math.inf, -math.inf]
    for lng, lat in await db.execute(select(ObjectSite.lng, ObjectSite.lat)):
        if lat is not None and lng is not None:
            _extent([float(lng), float(lat)], bounds)
    for layer in config.referenceLayers:
        path = unquote(urlsplit(layer.geojson or "").path)
        if path.startswith("/api/reference/"):
            row = await db.get(ReferenceDataset, path.removeprefix("/api/reference/"))
            if row and row.storage_key:
                await asyncio.to_thread(_layer_extent, row.storage_key, bounds)
    w, s, e, n = bounds
    return set(), bbox_of([(w, s), (e, n)], 350) if math.isfinite(w) else None


def read_register(path: Path, municipalities: set[str], box: Box | None) -> tuple[list[tuple], set[str]]:
    """Stream national CSV rows and retain existing addresses inside the selected area."""
    rows = []
    cantons: set[str] = set()
    with zipfile.ZipFile(path) as archive:
        (name,) = [n for n in archive.namelist() if n.lower().endswith(".csv")]
        with archive.open(name) as file:
            for row in csv.DictReader(io.TextIOWrapper(file, encoding="utf-8-sig"), delimiter=";"):
                if row["ADR_STATUS"] != "real" or (municipalities and row["COM_FOSNR"] not in municipalities):
                    continue
                east, north = float(row["ADR_EASTING"]), float(row["ADR_NORTHING"])
                if box:
                    # Cheap national prefilter, with 100 m slack for the polynomial approximation.
                    lat, lng = lv95_to_wgs84(east, north)
                    if not (box[0] - 0.001 <= lat <= box[2] + 0.001 and box[1] - 0.002 <= lng <= box[3] + 0.002):
                        continue
                lat, lng = address_coordinates(east, north)
                if not municipalities and not (box and box[0] <= lat <= box[2] and box[1] <= lng <= box[3]):
                    continue
                cantons.add(row["COM_CANTON"].lower())
                postal, _, place = row["ZIP_LABEL"].partition(" ")
                rows.append((row["STN_LABEL"], row["ADR_NUMBER"], postal, place, round(lat, 7), round(lng, 7)))
    return sorted(rows), cantons


def download(path: Path, url: str = URL) -> None:
    partial = path.with_suffix(".part")
    with httpx.stream("GET", url, timeout=120, follow_redirects=True) as response, partial.open("wb") as out:
        response.raise_for_status()
        for chunk in response.iter_bytes():
            out.write(chunk)
    partial.replace(path)


async def refresh(db: AsyncSession, path: Path | None = None, *, force: bool = False) -> None:
    """Atomically replace the reference blob after a complete register import."""
    row = await db.get(ReferenceDataset, ID, with_for_update=True)
    now = datetime.now(UTC)
    if (
        row
        and row.source_note is not None
        and not force
        and now - row.updated_at.replace(tzinfo=UTC) < timedelta(days=7)
    ):
        return
    municipalities, box = await area(db)
    if not municipalities and not box:
        return
    with tempfile.TemporaryDirectory() as folder:
        if path is None:
            path = Path(folder) / "register.zip"
            await asyncio.to_thread(download, path)
        rows, cantons = await asyncio.to_thread(read_register, path, municipalities, box)
    await publish(
        db, ID, row, {"generatedAt": now.isoformat(), "rows": rows}, len(rows), now, ",".join(sorted(cantons))
    )


async def publish(
    db: AsyncSession,
    dataset_id: str,
    row: ReferenceDataset | None,
    payload: dict,
    count: int,
    now: datetime,
    note: str | None = None,
) -> None:
    """Replace one complete station register using the reference store's transaction hooks."""
    body = (
        await asyncio.to_thread(json.dumps, payload, ensure_ascii=False, separators=(",", ":"), default=str)
    ).encode()
    if row is None:
        row = ReferenceDataset(id=dataset_id, kind=dataset_id, source_type="register", current_version=0)
        db.add(row)
    key = storage.new_key("reference", ".json")
    await storage.aput_bytes(key, body)
    storage.replaced_in_transaction(db, new_key=key, old_key=row.storage_key)
    row.source_note = note
    row.storage_key = key
    row.content_type = "application/json"
    row.source_digest = hashlib.sha256(body).hexdigest()
    row.feature_count = count
    row.size_bytes = len(body)
    row.current_version += 1
    row.updated_at = now
    await db.commit()


async def run(path: Path | None = None, *, force: bool = False) -> None:
    async with async_session_maker() as db:
        await refresh(db, path, force=force)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, nargs="?")
    asyncio.run(run(parser.parse_args().archive, force=True))
