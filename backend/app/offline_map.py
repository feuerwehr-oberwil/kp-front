"""The station's slice of swisstopo's offline maps: the base map (vector tiles) and the air photo.

swisstopo asks offline users to take its download files instead of the tile services (geo.admin.ch,
general terms 2.3). The files hold the whole country (1 GB and 230 GB), so only the parts with the
station's tiles are read, with HTTP range requests: about 6 MB and 13 MB for one municipality.

One reference dataset per map (`map:base`, `map:photo`): 4 bytes big-endian length, a JSON index
`{"tiles": [[z, x, y, size], …]}`, then the tiles one after the other (a vector tile without its gzip: the
older web views have no way to undo it). The app unpacks it into its own tile store
(src/lib/native/basemapSync.ts). Run `python -m app.offline_map` for a manual refresh.
"""

import asyncio
import json
import logging
import math
import zlib
from collections.abc import Iterator
from contextlib import closing
from datetime import UTC, datetime
from functools import lru_cache

import apsw
import httpx
from pmtiles.tile import deserialize_directory, deserialize_header, find_tile, zxy_to_tileid
from sqlalchemy.ext.asyncio import AsyncSession

from . import offline_addresses as addresses
from . import storage, underground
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
MAX_BYTES = 100_000_000
MAX_AGE_DAYS = 30
MARGIN_M = 350
BLOCK = 1 << 16
#: The import runs beside the live API: at most 32 MB of the file stay in memory, 8 MB come in one part
#: (or out of one tile's gzip), and a directory of the photo has at most 1 MB.
MAX_BLOCKS, MAX_PART, MAX_DIRECTORY = 512, 1 << 23, 1 << 20
#: Its own type: app/gzip_response.py sends it as it is.
CONTENT_TYPE = "application/vnd.kp-front.map-slice"
type Tile = tuple[int, int, int]

logger = logging.getLogger(__name__)


class RemoteFile:
    """Random access to one file on the web; the last blocks are kept. A file replaced during the read is an error."""

    def __init__(self, client: httpx.Client, url: str) -> None:
        head = client.head(url).raise_for_status()
        self.client, self.url = client, url
        self.size, self.etag = int(head.headers["content-length"]), head.headers["etag"]
        self.blocks: dict[int, bytes] = {}

    def _part(self, start: int, end: int) -> bytes:
        # The answer is judged by its headers: a server that ignores the range would send the whole file.
        expected = (self.etag, f"bytes {start}-{end}/{self.size}", str(end - start + 1))
        with self.client.stream("GET", self.url, headers={"Range": f"bytes={start}-{end}"}) as part:
            got = tuple(part.headers.get(name) for name in ("etag", "content-range", "content-length"))
            if part.status_code != 206 or got != expected:
                raise ValueError(f"Map file changed or refused a part: HTTP {part.status_code}")
            return part.read()

    def read(self, offset: int, length: int) -> bytes:
        if length > MAX_PART or offset + length > self.size:
            raise ValueError(f"Map file asks for a part of {length} bytes at {offset}")
        first, last = offset // BLOCK, (offset + length - 1) // BLOCK
        missing = [i for i in range(first, last + 1) if i not in self.blocks]
        if missing:
            part = self._part(missing[0] * BLOCK, min((missing[-1] + 1) * BLOCK, self.size) - 1)
            for i in range(missing[0], missing[-1] + 1):
                self.blocks[i] = part[(i - missing[0]) * BLOCK : (i - missing[0] + 1) * BLOCK]
        data = b"".join(self.blocks[i] for i in range(first, last + 1))
        for oldest in list(self.blocks)[:-MAX_BLOCKS]:
            del self.blocks[oldest]
        return data[offset - first * BLOCK :][:length]


class _RemoteDatabase(apsw.VFS):
    """SQLite over a RemoteFile, read only."""

    def __init__(self, file: RemoteFile) -> None:
        self.file, self.vfs = file, f"remote-{id(self)}"
        super().__init__(self.vfs, "")

    def xOpen(self, name, flags):  # noqa: N802
        return _RemoteDatabaseFile(self.file)

    def xAccess(self, _path, flags):  # noqa: N802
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

    def xFileControl(self, op, _pointer):  # noqa: N802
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


def gunzip(data: bytes, limit: int) -> bytes:
    """Unpack, but never more than `limit` bytes."""
    unpack = zlib.decompressobj(wbits=31)
    out = unpack.decompress(data, limit)
    if not unpack.eof:
        raise ValueError("Map file has a cut or oversized gzip part")
    return out


def read_mbtiles(file: RemoteFile, wanted: list[Tile]) -> Iterator[tuple[Tile, bytes]]:
    vfs = _RemoteDatabase(file)
    with closing(apsw.Connection("map", flags=apsw.SQLITE_OPEN_READONLY, vfs=vfs.vfs)) as db:
        for z, x, y in wanted:
            for (data,) in db.execute(
                "SELECT tile_data FROM images WHERE tile_id ="
                " (SELECT tile_id FROM map WHERE zoom_level = ? AND tile_column = ? AND tile_row = ?)",
                (z, x, (1 << z) - 1 - y),  # MBTiles count the rows from the south
            ):
                yield (z, x, y), gunzip(data, MAX_PART)


def read_pmtiles(file: RemoteFile, wanted: list[Tile]) -> Iterator[tuple[Tile, bytes]]:
    header = deserialize_header(file.read(0, 127))

    @lru_cache(maxsize=8)  # a station's tiles lie in one or two directories per zoom level
    def directory(offset: int, length: int):
        packed = file.read(offset, length)
        gunzip(packed, MAX_DIRECTORY)  # the library unpacks without a limit
        return deserialize_directory(packed)

    for z, x, y in wanted:
        tile_id = zxy_to_tileid(z, x, y)
        offset, length = header["root_offset"], header["root_length"]
        for _ in range(4):  # the format's deepest directory
            entry = find_tile(directory(offset, length), tile_id)
            if entry is None:
                break
            if entry.run_length:
                yield (z, x, y), file.read(header["tile_data_offset"] + entry.offset, entry.length)
                break
            offset, length = header["leaf_directory_offset"] + entry.offset, entry.length


def cut(dataset_id: str, box: addresses.Box) -> tuple[bytes, int]:
    """One map's slice as the bytes of its dataset, and its number of tiles."""
    index, body = [], bytearray()
    # `identity`: a compressed answer would have another length than the parts are checked for
    with httpx.Client(timeout=30, headers={"Accept-Encoding": "identity"}) as http:
        read = read_mbtiles if dataset_id == BASE else read_pmtiles
        for (z, x, y), data in read(RemoteFile(http, URLS[dataset_id]), tiles(box, ZOOMS[dataset_id])):
            index.append([z, x, y, len(data)])
            body += data
            if len(body) > MAX_BYTES:
                raise ValueError("Map slice exceeds size limit")
    if not index:
        raise ValueError("No map tiles in the station area")
    head = json.dumps({"tiles": index}, separators=(",", ":")).encode()
    return len(head).to_bytes(4) + head + bytes(body), len(index)


async def station_box(municipalities: set[str], extent: addresses.Box | None) -> addresses.Box | None:
    """The area as a box; for municipalities the one around their borders, woods and fields included."""
    if not municipalities:
        return extent
    async with httpx.AsyncClient(timeout=30) as client:
        borders = [await underground.municipality_boundary(client, int(number)) for number in sorted(municipalities)]
    points = [[point for rings in polygons for ring in rings for point in ring] for polygons in borders]
    if not all(points):
        raise ValueError("A municipality of the station area has no border")  # never a part of the area as the whole
    return bbox_of([point for border in points for point in border], MARGIN_M)


async def refresh(db: AsyncSession, *, force: bool = False) -> None:
    """Import each map that is a month old or was cut for another area; one that fails keeps its last slice."""
    municipalities, extent = await addresses.area(db)
    note, now = addresses.area_note(municipalities, extent), datetime.now(UTC)
    rows = {dataset_id: await db.get(ReferenceDataset, dataset_id) for dataset_id in (BASE, PHOTO)}
    due = {
        dataset_id: row
        for dataset_id, row in rows.items()
        if force or not addresses.is_current(row, now, municipalities, extent, days=MAX_AGE_DAYS)
    }
    try:
        box = await station_box(municipalities, extent) if due else None
    except (httpx.HTTPError, RuntimeError, ValueError):
        logger.warning("Offline map: no station area", exc_info=True)
        return
    if box is None:
        return
    for dataset_id, row in due.items():
        try:
            body, count = await asyncio.to_thread(cut, dataset_id, box)
        except (httpx.HTTPError, OSError, EOFError, ValueError, KeyError, zlib.error, apsw.Error):
            logger.warning("Offline map %s unavailable", dataset_id, exc_info=True)
            continue
        await addresses.publish(db, dataset_id, row, body, count, now, note, content_type=CONTENT_TYPE)


async def run(*, force: bool = False) -> None:
    with storage.map_import_guard() as acquired:
        if acquired:
            async with async_session_maker() as db:
                await refresh(db, force=force)


if __name__ == "__main__":
    asyncio.run(run(force=True))
