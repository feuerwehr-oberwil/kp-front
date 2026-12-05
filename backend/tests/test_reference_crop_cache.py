"""The kept crop: GET /api/reference/geo:*?bbox= cuts a layer once per (stored bytes, box).

At alarm time every installed device warms the same layers for the same box at once, and a
service-worker revalidation repeats it on every app start. The contract:

- the decoded body is exactly the cut `_cropped_geojson` makes, with or without
  `Accept-Encoding: gzip`, the first time and every time after;
- five devices at once cause ONE cut;
- `If-None-Match` with the crop's ETag is a 304 without any cut;
- a replaced layer (new storage key) never gets the old crop or a 304 for it;
- the cache holds at most its byte cap, oldest crop out first.

The cut itself (which features stay) is test_reference_api's subject.
"""

import asyncio
import json
import time

import pytest
from sqlalchemy import select

import app.storage as storage_mod
from app.api import reference as reference_mod
from app.models import ReferenceDataset

STATION = (7.55, 47.51)


def _point(nr: int, x: float, y: float) -> dict:
    return {
        "type": "Feature",
        "properties": {"nr": f"H{nr}", "name": "Hydrant Äussere Gasse"},
        "geometry": {"type": "Point", "coordinates": [x, y]},
    }


def _line(nr: int, x: float, y: float) -> dict:
    coords = [[x + i * 0.001, y + (i % 3) * 0.0007] for i in range(40)]
    return {
        "type": "Feature",
        "properties": {"nr": f"L{nr}"},
        "geometry": {"type": "LineString", "coordinates": coords},
    }


# Two layers spread over ~0.2° around the station, big enough that the middleware would gzip them.
LAYERS = {
    "geo:hydrant": {
        "type": "FeatureCollection",
        "name": "Hydranten",
        "features": [_point(i, 7.45 + i * 0.002, 47.41 + i * 0.002) for i in range(100)],
    },
    "geo:wasser": {
        "type": "FeatureCollection",
        "features": [_line(i, 7.45 + i * 0.01, 47.45 + (i % 7) * 0.02) for i in range(20)],
    },
}
BOXES = ["7.53,47.49,7.57,47.53", "7.57,47.53,7.53,47.49", "7.4,47.3,7.7,47.7", "9.0,46.0,9.1,46.1"]
BOX = BOXES[0]


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))


@pytest.fixture(autouse=True)
def empty_crop_cache():
    reference_mod._crop_cache.clear()


@pytest.fixture
def cuts(monkeypatch) -> list[str]:
    """Count the cuts; each one takes 0.2 s, so concurrent requests really overlap."""
    seen: list[str] = []
    real = reference_mod._cropped_geojson

    def counting(storage_key: str, qbox: tuple[float, float, float, float]) -> bytes | None:
        seen.append(storage_key)
        time.sleep(0.2)
        return real(storage_key, qbox)

    monkeypatch.setattr(reference_mod, "_cropped_geojson", counting)
    return seen


async def _upload(client, admin_login, viewer, dataset_id: str, layer: dict) -> None:
    await admin_login(client)
    r = await client.put(
        f"/api/reference/{dataset_id}",
        files={"file": ("upload.geojson", json.dumps(layer).encode(), "application/geo+json")},
    )
    assert r.status_code == 200, r.text
    r = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert r.status_code == 200, r.text


async def _storage_key(db_session, dataset_id: str) -> str:
    return (
        await db_session.execute(select(ReferenceDataset.storage_key).where(ReferenceDataset.id == dataset_id))
    ).scalar_one()


def _main_cut(storage_key: str, bbox: str) -> bytes:
    """What main sends: the uncached cut of the same box."""
    w, s, e, n = (float(v) for v in bbox.split(","))
    body = reference_mod._cropped_geojson(storage_key, (min(w, e), min(s, n), max(w, e), max(s, n)))
    assert body is not None
    return body


async def test_every_answer_decodes_to_mains_cut(client, viewer, admin_login, db_session):
    for dataset_id, layer in LAYERS.items():
        await _upload(client, admin_login, viewer, dataset_id, layer)
        key = await _storage_key(db_session, dataset_id)
        for bbox in BOXES:
            expected = _main_cut(key, bbox)
            # first (cut), second (kept), and a client that takes no gzip (kept, decompressed)
            for accept in ("gzip, deflate", "gzip", "identity"):
                r = await client.get(
                    f"/api/reference/{dataset_id}", params={"bbox": bbox}, headers={"Accept-Encoding": accept}
                )
                assert r.status_code == 200
                assert r.content == expected, (dataset_id, bbox, accept)
                assert r.headers["x-raw-bytes"] == str(len(expected))
                assert r.headers["content-type"].startswith("application/geo+json")
                # gzip exactly once: the middleware passes the kept gzip through untouched
                assert r.headers.get("content-encoding") == ("gzip" if "gzip" in accept else None)
                assert "Accept-Encoding" in r.headers["vary"]


async def test_five_devices_at_once_cause_one_cut(client, viewer, admin_login, cuts):
    await _upload(client, admin_login, viewer, "geo:hydrant", LAYERS["geo:hydrant"])
    answers = await asyncio.gather(*(client.get("/api/reference/geo:hydrant", params={"bbox": BOX}) for _ in range(5)))
    assert [r.status_code for r in answers] == [200] * 5
    assert len({r.content for r in answers}) == 1
    assert len(cuts) == 1
    assert reference_mod._crop_locks == {}  # no lock outlives its cut


async def test_a_matching_etag_is_a_304_without_a_cut(client, viewer, admin_login, cuts):
    await _upload(client, admin_login, viewer, "geo:hydrant", LAYERS["geo:hydrant"])
    first = await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})
    assert first.headers["cache-control"] == "private, no-cache"
    etag = first.headers["etag"]
    reference_mod._crop_cache.clear()  # a restarted process still answers the revalidation for free

    again = await client.get(
        "/api/reference/geo:hydrant", params={"bbox": BOX}, headers={"If-None-Match": f'"other", {etag}'}
    )
    assert again.status_code == 304
    assert again.content == b""
    assert again.headers["etag"] == etag
    assert again.headers["vary"] == "Accept-Encoding"
    assert len(cuts) == 1

    other_box = await client.get(
        "/api/reference/geo:hydrant", params={"bbox": BOXES[2]}, headers={"If-None-Match": etag}
    )
    assert other_box.status_code == 200


async def test_a_replaced_layer_gets_the_new_cut(client, viewer, admin_login, db_session):
    await _upload(client, admin_login, viewer, "geo:hydrant", LAYERS["geo:hydrant"])
    old = await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})

    replaced = {**LAYERS["geo:hydrant"], "features": [_point(999, *STATION)]}
    await _upload(client, admin_login, viewer, "geo:hydrant", replaced)
    new = await client.get(
        "/api/reference/geo:hydrant", params={"bbox": BOX}, headers={"If-None-Match": old.headers["etag"]}
    )
    assert new.status_code == 200
    assert new.content == _main_cut(await _storage_key(db_session, "geo:hydrant"), BOX)
    assert [f["properties"]["nr"] for f in new.json()["features"]] == ["H999"]
    assert new.headers["etag"] != old.headers["etag"]


async def test_the_cache_drops_the_oldest_crop_past_its_cap(client, viewer, admin_login, cuts, monkeypatch):
    await _upload(client, admin_login, viewer, "geo:hydrant", LAYERS["geo:hydrant"])
    await client.get("/api/reference/geo:hydrant", params={"bbox": BOXES[2]})
    one_crop = reference_mod._crop_cache.size
    monkeypatch.setattr(reference_mod._crop_cache, "max_bytes", one_crop + 1)

    await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})  # pushes BOXES[2] out
    await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})  # kept
    await client.get("/api/reference/geo:hydrant", params={"bbox": BOXES[2]})  # cut again
    assert len(cuts) == 3
    assert reference_mod._crop_cache.size <= one_crop + 1


async def test_a_crop_over_the_cap_leaves_the_kept_ones_alone(client, viewer, admin_login, cuts, monkeypatch):
    await _upload(client, admin_login, viewer, "geo:hydrant", LAYERS["geo:hydrant"])
    await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})
    small = reference_mod._crop_cache.size
    monkeypatch.setattr(reference_mod._crop_cache, "max_bytes", small + 1)

    big = await client.get("/api/reference/geo:hydrant", params={"bbox": BOXES[2]})  # all 100 points
    assert big.status_code == 200
    assert reference_mod._crop_cache.size == small
    await client.get("/api/reference/geo:hydrant", params={"bbox": BOX})  # still kept
    assert len(cuts) == 2
