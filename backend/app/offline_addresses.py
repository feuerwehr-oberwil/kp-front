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
from collections.abc import Iterable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import unquote, urlsplit

import httpx
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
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
MAX_DOWNLOAD_BYTES = 400_000_000
MAX_CSV_BYTES = 1_000_000_000
MAX_ROWS = 100_000
type Address = tuple[str, str, str, str, float, float]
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


def area_note(municipalities: set[str], box: Box | None, cantons: Iterable[str] = ()) -> str:
    """What a stored register covers (`source_note`): its cantons, «#», a digest of the station area."""
    digest = hashlib.sha256(json.dumps([sorted(municipalities), box]).encode()).hexdigest()[:12]
    return f"{','.join(sorted(cantons))}#{digest}"


def is_current(
    row: ReferenceDataset | None, now: datetime, municipalities: set[str], box: Box | None, *, days: int = 7
) -> bool:
    """Whether a stored slice can stay: under `days` old and cut from today's station area."""
    return (
        row is not None
        and (row.source_note or "").endswith(area_note(municipalities, box))
        and now - row.updated_at.replace(tzinfo=UTC) < timedelta(days=days)
    )


def read_register(path: Path, municipalities: set[str], box: Box | None) -> tuple[list[Address], set[str]]:
    """Stream national CSV rows and retain existing addresses inside the selected area, plus the
    cantons they lie in (the building register is downloaded per canton)."""
    rows: list[Address] = []
    cantons: set[str] = set()
    if path.stat().st_size > MAX_DOWNLOAD_BYTES:
        raise ValueError("Register archive exceeds size limit")
    with zipfile.ZipFile(path) as archive:
        (name,) = [n for n in archive.namelist() if n.lower().endswith(".csv")]
        if archive.getinfo(name).file_size > MAX_CSV_BYTES:
            raise ValueError("Register CSV exceeds size limit")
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
                if len(rows) >= MAX_ROWS:
                    raise ValueError("Station register exceeds row limit")
                cantons.add(row["COM_CANTON"].lower())
                postal, _, place = row["ZIP_LABEL"].partition(" ")
                rows.append((row["STN_LABEL"], row["ADR_NUMBER"], postal, place, round(lat, 7), round(lng, 7)))
    return sorted(rows), cantons


#: The only origins a register download may reach, redirects included.
HOSTS = {"data.geo.admin.ch", "public.madd.bfs.admin.ch"}


def download(path: Path, url: str = URL) -> None:
    """Stream one official archive to `path` (via a .part file), bounded in bytes and origin."""
    target = httpx.URL(url)
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        _download_to(path, target, Path(folder) / "download.part")


def _download_to(path: Path, target: httpx.URL, partial: Path) -> None:
    for _ in range(6):
        if target.scheme != "https" or target.host not in HOSTS or target.port is not None or target.userinfo:
            raise ValueError("Unexpected register download origin")
        with httpx.stream("GET", target, timeout=120, headers={"Accept-Encoding": "identity"}) as response:
            if response.has_redirect_location:
                target = target.join(response.headers["location"])
                continue
            response.raise_for_status()
            size = 0
            with partial.open("wb") as out:
                for chunk in response.iter_raw():
                    size += len(chunk)
                    if size > MAX_DOWNLOAD_BYTES:
                        raise ValueError("Register archive exceeds size limit")
                    out.write(chunk)
            partial.replace(path)
            return
    raise ValueError("Too many register redirects")


async def refresh(db: AsyncSession, path: Path | None = None, *, force: bool = False) -> None:
    """Atomically replace the reference blob after a complete register import."""
    row = await db.get(ReferenceDataset, ID)
    now = datetime.now(UTC)
    municipalities, box = await area(db)
    if (not municipalities and not box) or (not force and is_current(row, now, municipalities, box)):
        return
    with tempfile.TemporaryDirectory() as folder:
        if path is None:
            path = Path(folder) / "register.zip"
            await asyncio.to_thread(download, path)
        rows, cantons = await asyncio.to_thread(read_register, path, municipalities, box)
    if not rows:
        raise ValueError("Station register contains no addresses")
    note = area_note(municipalities, box, cantons)
    body = await asyncio.to_thread(json_body, {"generatedAt": now.isoformat(), "rows": rows})
    await publish(db, ID, row, body, len(rows), now, note)


def json_body(payload: dict) -> bytes:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str).encode()


async def publish(
    db: AsyncSession,
    dataset_id: str,
    row: ReferenceDataset | None,
    body: bytes,
    count: int,
    now: datetime,
    note: str,
    *,
    content_type: str = "application/json",
) -> None:
    """Replace one complete station register. The row lock is taken here, after the download,
    never across it; a concurrent import that already published something newer wins."""
    digest = await asyncio.to_thread(lambda: hashlib.sha256(body).hexdigest())
    # Concurrent first imports must have a row to lock before either writes a blob.
    if row is None:
        await db.execute(
            insert(ReferenceDataset)
            .values(id=dataset_id, kind=dataset_id, source_type="register", current_version=0)
            .on_conflict_do_nothing(index_elements=["id"])
        )
    row = (
        await db.scalars(
            select(ReferenceDataset)
            .where(ReferenceDataset.id == dataset_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).one()
    if row.current_version and row.updated_at.replace(tzinfo=UTC) >= now:
        return
    key = storage.new_key("reference", ".json" if content_type == "application/json" else ".bin")
    await storage.aput_bytes(key, body)
    storage.replaced_in_transaction(db, new_key=key, old_key=row.storage_key)
    row.source_note = note
    row.storage_key = key
    row.content_type = content_type
    row.source_digest = digest
    row.feature_count = count
    row.size_bytes = len(body)
    row.current_version += 1
    row.updated_at = now
    await db.commit()


async def run(path: Path | None = None, *, force: bool = False) -> None:
    with storage.register_import_guard() as acquired:
        if acquired:
            async with async_session_maker() as db:
                await refresh(db, path, force=force)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, nargs="?")
    asyncio.run(run(parser.parse_args().archive, force=True))
