"""The station's slice of swisstopo's offline maps: the base map (vector tiles) and the air photo.

swisstopo asks offline users to take its download files instead of the tile services (geo.admin.ch,
general terms 2.3). The files hold the whole country (1 GB and 230 GB), so only the parts with the
station's tiles are read, with HTTP range requests: about 13 MB and 23 MB for a small station.

One reference dataset per map (`map:base`, `map:photo`): 4 bytes big-endian length, a JSON index
`{"tiles": [[z, x, y, size], …]}`, then the tiles one after the other (a vector tile without its gzip: the
older web views have no way to undo it). The app unpacks it into its own tile store
(src/lib/native/basemapSync.ts). Run `python -m app.offline_map` for a manual refresh.
"""

import asyncio
import gzip
import json
import logging
import math
from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from functools import lru_cache

import apsw
import httpx
from pmtiles.tile import deserialize_directory, deserialize_header, find_tile, zxy_to_tileid
from sqlalchemy.ext.asyncio import AsyncSession

from . import offline_addresses as addresses
from . import storage
from .database import async_session_maker
from .models import ReferenceDataset
from .reference_buildings import bbox_of

BASE, PHOTO = "map:base", "map:photo"
URLS = {
    BASE: "https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/ch.swisstopo.base.vt.mbtiles",
    PHOTO: "https://data.geo.admin.ch/ch.swisstopo.swissimage/swissimage/ch.swisstopo.swissimage_3857_0.5.pmtiles",
}
#: The base map's deepest tiles draw sharp at every closer zoom; the photo stops where one tile pixel is a metre.
ZOOMS = {BASE: range(15), PHOTO: range(8, 18)}
#: A wide area gets a coarser photo, never a download without end (about 24 KB per tile).
MAX_TILES = 2_500
MAX_AGE_DAYS = 30
MARGIN_M = 350
BLOCK = 1 << 16
type Tile = tuple[int, int, int]


class RemoteFile:
    """Random access to one file on the web, in blocks that are kept. A file replaced during the read is an error."""

    def __init__(self, client: httpx.Client, url: str) -> None:
        head = client.head(url).raise_for_status()
        self.client, self.url = client, url
        self.size, self.etag = int(head.headers["content-length"]), head.headers["etag"]
        self.blocks: dict[int, bytes] = {}

    def read(self, offset: int, length: int) -> bytes:
        first, last = offset // BLOCK, (offset + length - 1) // BLOCK
        missing = [i for i in range(first, last + 1) if i not in self.blocks]
        if missing:
            start, end = missing[0] * BLOCK, min((missing[-1] + 1) * BLOCK, self.size) - 1
            part = self.client.get(self.url, headers={"Range": f"bytes={start}-{end}"})
            if part.status_code != 206 or part.headers.get("etag") != self.etag or len(part.content) != end - start + 1:
                raise ValueError(f"Map file changed or refused a part: HTTP {part.status_code}")
            for i in range(missing[0], missing[-1] + 1):
                self.blocks[i] = part.content[(i - missing[0]) * BLOCK : (i - missing[0] + 1) * BLOCK]
        data = b"".join(self.blocks[i] for i in range(first, last + 1))
        return data[offset - first * BLOCK :][:length]


class _RemoteDatabase(apsw.VFS):
    """SQLite over a RemoteFile, read only."""

    def __init__(self, file: RemoteFile) -> None:
        self.file, self.vfs = file, f"remote-{id(self)}"
        super().__init__(self.vfs, "")

    def xOpen(self, name, flags):  # noqa: N802
        return _RemoteDatabaseFile(self.file)

    def xAccess(self, pathname, flags):  # noqa: N802
        return False

    def xFullPathname(self, name):  # noqa: N802
        return name


class _RemoteDatabaseFile:
    def __init__(self, file: RemoteFile) -> None:
        self.file = file

    def xRead(self, amount, offset):  # noqa: N802
        return self.file.read(offset, amount)

    def xFileSize(self):  # noqa: N802
        return self.file.size

    def xDeviceCharacteristics(self):  # noqa: N802
        return apsw.SQLITE_IOCAP_IMMUTABLE

    def xFileControl(self, op, ptr):  # noqa: N802
        return False

    def xCheckReservedLock(self):  # noqa: N802
        return False

    def xSectorSize(self):  # noqa: N802
        return 4096

    def xLock(self, level):  # noqa: N802
        pass

    xUnlock = xLock  # noqa: N815

    def xClose(self):  # noqa: N802
        pass


def tiles(box: addresses.Box, zooms: range, limit: int = MAX_TILES) -> list[Tile]:
    """Every tile that covers the box, whole zoom levels only, up to `limit`."""
    south, west, north, east = box

    def row(lat: float, n: int) -> int:
        return int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)

    found: list[Tile] = []
    for z in zooms:
        n = 1 << z
        level = [
            (z, x, y)
            for x in range(int((west + 180) / 360 * n), int((east + 180) / 360 * n) + 1)
            for y in range(row(north, n), row(south, n) + 1)
        ]
        if len(found) + len(level) > limit:
            break
        found += level
    return found


def read_mbtiles(file: RemoteFile, wanted: list[Tile]) -> Iterator[tuple[Tile, bytes]]:
    vfs = _RemoteDatabase(file)
    with closing(apsw.Connection("map", flags=apsw.SQLITE_OPEN_READONLY, vfs=vfs.vfs)) as db:
        for z, x, y in wanted:
            for (data,) in db.execute(
                "SELECT tile_data FROM images WHERE tile_id ="
                " (SELECT tile_id FROM map WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?)",
                (z, x, (1 << z) - 1 - y),  # MBTiles count the rows from the south
            ):
                yield (z, x, y), gzip.decompress(data)


def read_pmtiles(file: RemoteFile, wanted: list[Tile]) -> Iterator[tuple[Tile, bytes]]:
    header = deserialize_header(file.read(0, 127))

    @lru_cache(maxsize=64)
    def directory(offset: int, length: int):
        return deserialize_directory(file.read(offset, length))

    for z, x, y in wanted:
        tile_id = zxy_to_tileid(z, x, y)
        offset, length = header["root_offset"], header["root_length"]
        while (entry := find_tile(directory(offset, length), tile_id)) is not None:
            if entry.run_length:
                yield (z, x, y), file.read(header["tile_data_offset"] + entry.offset, entry.length)
                break
            offset, length = header["leaf_directory_offset"] + entry.offset, entry.length


def cut(dataset_id: str, box: addresses.Box, client: httpx.Client | None = None) -> tuple[bytes, int]:
    """One map's slice as the bytes of its dataset, and its number of tiles."""
    index, body = [], bytearray()
    with client or httpx.Client(timeout=30) as http:
        read = read_mbtiles if dataset_id == BASE else read_pmtiles
        for (z, x, y), data in read(RemoteFile(http, URLS[dataset_id]), tiles(box, ZOOMS[dataset_id])):
            index.append([z, x, y, len(data)])
            body += data
    if not index:
        raise ValueError("No map tiles in the station area")
    head = json.dumps({"tiles": index}, separators=(",", ":")).encode()
    return len(head).to_bytes(4) + head + bytes(body), len(index)


async def station_box(db: AsyncSession, municipalities: set[str], box: addresses.Box | None) -> addresses.Box | None:
    """The area as a box; for municipalities the one around their addresses (their register is imported first)."""
    if box or not municipalities:
        return box
    register = await db.get(ReferenceDataset, addresses.ID)
    if not register or not register.storage_key:
        return None
    rows = json.loads(await asyncio.to_thread(storage.get_bytes, register.storage_key))["rows"]
    return bbox_of([(lng, lat) for *_, lat, lng in rows], MARGIN_M)


async def refresh(db: AsyncSession, *, force: bool = False) -> None:
    """Import each map that is a month old or was cut for another area; one that fails keeps its last slice."""
    municipalities, extent = await addresses.area(db)
    for dataset_id in (BASE, PHOTO):
        row, now = await db.get(ReferenceDataset, dataset_id), datetime.now(UTC)
        if not force and addresses.is_current(row, now, municipalities, extent, days=MAX_AGE_DAYS):
            continue
        box = await station_box(db, municipalities, extent)
        if box is None:
            return
        try:
            body, count = await asyncio.to_thread(cut, dataset_id, box)
        except (httpx.HTTPError, OSError, ValueError, KeyError, apsw.Error):
            logging.getLogger(__name__).warning("Offline map %s unavailable", dataset_id, exc_info=True)
            continue
        note = addresses.area_note(municipalities, extent)
        await addresses.publish(db, dataset_id, row, body, count, now, note, content_type="application/octet-stream")


async def run(*, force: bool = False) -> None:
    with storage.register_import_guard() as acquired:
        if acquired:
            async with async_session_maker() as db:
                await refresh(db, force=force)


if __name__ == "__main__":
    asyncio.run(run(force=True))
