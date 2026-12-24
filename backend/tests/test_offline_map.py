"""The station's slice of the two offline maps, read in parts from small local archives."""

import gzip
import io
import json
import sqlite3

import httpx
import pytest
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

from app import offline_map, storage
from app.models import DeploymentConfig, ReferenceDataset

BOX = (47.51, 7.54, 47.52, 7.56)


def _tile(z: int, x: int, y: int) -> bytes:
    return f"{z}/{x}/{y}".encode() * 9000


def _mbtiles(path) -> bytes:
    with sqlite3.connect(path) as db:
        db.executescript(
            "CREATE TABLE map (zoom_level, tile_column, tile_row, tile_id); CREATE TABLE images (tile_data, tile_id)"
        )
        for z, x, y in offline_map.tiles(BOX, offline_map.ZOOMS[offline_map.BASE]):
            db.execute("INSERT INTO map VALUES (?, ?, ?, ?)", (z, x, (1 << z) - 1 - y, f"{z}/{x}/{y}"))
            db.execute("INSERT INTO images VALUES (?, ?)", (gzip.compress(_tile(z, x, y), 0), f"{z}/{x}/{y}"))
    db.close()
    return path.read_bytes()


def _pmtiles() -> bytes:
    out = io.BytesIO()
    writer = Writer(out)
    wanted = offline_map.tiles(BOX, offline_map.ZOOMS[offline_map.PHOTO])
    for z, x, y in sorted(wanted, key=lambda t: zxy_to_tileid(*t)):
        writer.write_tile(zxy_to_tileid(z, x, y), f"{z}/{x}/{y}".encode())
    writer.finalize({"tile_type": TileType.JPEG, "tile_compression": Compression.NONE}, {})
    return out.getvalue()


@pytest.fixture
def web(tmp_path, monkeypatch):
    """swisstopo's server with both files; `files` can be changed, `asked` lists the parts."""
    files = {
        offline_map.URLS[offline_map.BASE]: _mbtiles(tmp_path / "base.mbtiles"),
        offline_map.URLS[offline_map.PHOTO]: _pmtiles(),
    }
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        body = files[str(request.url)]
        headers = {"etag": f'"{len(body)}"', "content-length": str(len(body))}
        if request.method == "HEAD":
            return httpx.Response(200, headers=headers)
        asked.append(request.headers["range"])
        start, end = map(int, request.headers["range"].removeprefix("bytes=").split("-"))
        part = {"etag": headers["etag"], "content-range": f"bytes {start}-{end}/{len(body)}"}
        return httpx.Response(206, content=body[start : end + 1], headers=part)

    client = httpx.Client
    monkeypatch.setattr(offline_map.httpx, "Client", lambda **_: client(transport=httpx.MockTransport(answer)))
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path / "storage"))
    return files, asked


def _unpack(blob: bytes) -> dict[tuple[int, int, int], bytes]:
    end = 4 + int.from_bytes(blob[:4])
    found = {}
    for z, x, y, size in json.loads(blob[4:end])["tiles"]:
        found[z, x, y] = blob[end : end + size]
        end += size
    assert end == len(blob)
    return found


async def test_station_slice_and_download(client, viewer, db_session, web, monkeypatch):
    borders: dict[int, list] = {2768: [[[(7.548, 47.514), (7.552, 47.514), (7.552, 47.516), (7.548, 47.514)]]]}

    async def boundary(_client, number):
        return borders.get(number, [])

    monkeypatch.setattr(offline_map.underground, "municipality_boundary", boundary)
    db_session.add(DeploymentConfig(id=1, config_json={"map": {"serviceArea": {"municipalities": [2768, 2769]}}}))
    await db_session.commit()
    await offline_map.refresh(db_session)
    assert await db_session.get(ReferenceDataset, offline_map.BASE) is None  # half the area is not the area
    borders[2769] = [[[]]]
    await offline_map.refresh(db_session)
    assert await db_session.get(ReferenceDataset, offline_map.BASE) is None  # …nor with an empty border
    borders[2769] = borders[2768]

    await offline_map.refresh(db_session)
    asked = len(web[1])
    await offline_map.refresh(db_session)
    assert len(web[1]) == asked  # current for a month

    login = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert login.status_code == 200
    for dataset_id, repeat in ((offline_map.BASE, 9000), (offline_map.PHOTO, 1)):
        response = await client.get(f"/api/reference/{dataset_id}")
        assert "content-encoding" not in response.headers
        found = _unpack(response.content)
        assert (17 if repeat == 1 else 14) in {z for z, _, _ in found}
        assert all(data == f"{z}/{x}/{y}".encode() * repeat for (z, x, y), data in found.items())
        again = await client.get(f"/api/reference/{dataset_id}", headers={"If-None-Match": response.headers["ETag"]})
        assert again.status_code == 304


def test_a_file_replaced_during_the_read_is_refused(web):
    files, _ = web
    with offline_map.httpx.Client() as http:
        remote = offline_map.RemoteFile(http, offline_map.URLS[offline_map.PHOTO])
        files[offline_map.URLS[offline_map.PHOTO]] += b"new"
        with pytest.raises(ValueError, match="changed"):
            remote.read(0, 127)


def test_a_server_that_sends_the_whole_file_is_not_read():
    class Whole(httpx.SyncByteStream):
        def __iter__(self):
            raise AssertionError("the 230 GB came in")

    def answer(request: httpx.Request) -> httpx.Response:
        headers = {"etag": '"a"', "content-length": "230000000000"}
        return httpx.Response(200, headers=headers, stream=None if request.method == "HEAD" else Whole())

    with httpx.Client(transport=httpx.MockTransport(answer)) as http, pytest.raises(ValueError, match="HTTP 200"):
        offline_map.RemoteFile(http, "https://maps.test/a").read(0, 127)


def test_the_file_does_not_pile_up_in_memory(web, monkeypatch):
    monkeypatch.setattr(offline_map, "MAX_BLOCKS", 2)
    with offline_map.httpx.Client() as http:
        remote = offline_map.RemoteFile(http, offline_map.URLS[offline_map.BASE])
        parts = [remote.read(i * offline_map.BLOCK, offline_map.BLOCK) for i in range(5)]
        assert len(remote.blocks) == 2
        assert b"".join(parts) == web[0][offline_map.URLS[offline_map.BASE]][: 5 * offline_map.BLOCK]
        with pytest.raises(ValueError, match="part of"):
            remote.read(0, offline_map.MAX_PART + 1)
        with pytest.raises(ValueError, match="part of"):
            remote.read(remote.size - 10, 11)


def test_a_packed_part_never_unpacks_without_a_limit():
    packed = gzip.compress(bytes(5000))
    assert offline_map.gunzip(packed, 5000) == bytes(5000)
    for part, limit in ((packed, 4999), (packed[:-9], 5000)):
        with pytest.raises(ValueError, match="gzip part"):
            offline_map.gunzip(part, limit)


def test_a_wide_area_gets_whole_coarser_levels():
    wide = (46.8, 6.9, 47.6, 8.4)
    found = offline_map.tiles(wide, offline_map.ZOOMS[offline_map.PHOTO])
    assert len(found) <= offline_map.MAX_TILES
    assert max(z for z, _, _ in found) < 17
