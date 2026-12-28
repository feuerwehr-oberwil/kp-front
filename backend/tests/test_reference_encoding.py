"""What a station file costs a device: sent once, compressed well, and never again while it is the same.

- every stored file and the list answer `If-None-Match` with a 304 – across deploys, for the ETag
  names the bytes and the code that lays them out, never the build;
- `?form=c1` gets the columns (app/compact_reference), an old app the file as it is stored;
- a device that takes brotli gets it, one that takes gzip or nothing gets what it always got;
- one making per answer, however many devices ask, and the best quality comes behind the first.
"""

import asyncio
import gzip
import json
import time
from pathlib import Path

import brotli
import pytest

import app.storage as storage_mod
from app import compact_reference
from app.api import reference as reference_mod
from app.config import settings
from app.models import ReferenceDataset
from app.reference_encoding import WORTH_IMPROVING, EncodedCache

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "compact_reference.json").read_text())
LAYER = {
    "type": "FeatureCollection",
    "features": [
        {
            "type": "Feature",
            "properties": {"art": "Leitung", "nr": i % 5},
            "geometry": {
                "type": "LineString",
                "coordinates": [[round(7.45 + i * 0.0011 + k * 0.00013, 6), 47.5] for k in range(30)],
            },
        }
        for i in range(200)
    ],
}
BOX = {"bbox": "7.45,47.4,7.5,47.6"}
PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 8


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))
    reference_mod._crop_cache.clear()


async def _store(client, admin_login, dataset_id: str, data: bytes, content_type: str) -> None:
    await admin_login(client)
    r = await client.put(f"/api/reference/{dataset_id}", files={"file": ("f", data, content_type)})
    assert r.status_code == 200, r.text


async def _layer(client, admin_login, layer: object = LAYER) -> None:
    await _store(client, admin_login, "geo:wasser", json.dumps(layer).encode(), "application/geo+json")


async def _register(client, admin_login, db_session, name: str) -> bytes:
    """`gwr` and `addresses` are written by the weekly job, not uploaded."""
    await admin_login(client)
    body = json.dumps(FIXTURE["buildings" if name == "gwr" else "addresses"]["plain"]).encode()
    key = storage_mod.new_key("reference", f"{name}.json")
    storage_mod.put_bytes(key, body)
    db_session.add(
        ReferenceDataset(
            id=name, kind=name, source_type="register", storage_key=key, content_type="application/json",
            source_digest="abc", current_version=1,
        )
    )  # fmt: skip
    await db_session.commit()
    return body


# --- never twice -----------------------------------------------------------------------------------


@pytest.mark.parametrize("params", [{}, {"form": "c1"}, BOX, {**BOX, "form": "c1"}])
async def test_an_unchanged_layer_is_a_304_across_deploys(client, admin_login, monkeypatch, params):
    await _layer(client, admin_login)
    first = await client.get("/api/reference/geo:wasser", params=params)
    assert first.status_code == 200 and first.headers["cache-control"] == "private, no-cache"
    monkeypatch.setattr(settings, "git_sha", "the next deploy")
    again = await client.get(
        "/api/reference/geo:wasser", params=params, headers={"If-None-Match": first.headers["etag"]}
    )
    assert again.status_code == 304 and again.content == b""

    await _layer(client, admin_login, {**LAYER, "features": LAYER["features"][:20]})
    changed = await client.get(
        "/api/reference/geo:wasser", params=params, headers={"If-None-Match": first.headers["etag"]}
    )
    assert changed.status_code == 200 and changed.headers["etag"] != first.headers["etag"]


async def test_each_form_and_box_has_its_own_tag(client, admin_login):
    await _layer(client, admin_login)
    tags = [
        (await client.get("/api/reference/geo:wasser", params=p)).headers["etag"]
        for p in ({}, {"form": "c1"}, BOX, {**BOX, "form": "c1"}, {"bbox": "7.45,47.4,7.6,47.6"})
    ]
    assert len(set(tags)) == len(tags)


async def test_a_picture_and_a_template_are_304s_too(client, admin_login):
    await _store(client, admin_login, "checklists:leiter:p:1", PNG, "image/png")
    template = {"id": "leiter", "kind": "action", "title": "Leiter", "phases": [{"id": "p", "title": "P"}]}
    await _store(client, admin_login, "checklists:leiter", json.dumps(template).encode(), "application/json")
    for dataset_id in ("checklists:leiter:p:1", "checklists:leiter"):
        first = await client.get(f"/api/reference/{dataset_id}")
        assert first.status_code == 200, first.text
        again = await client.get(f"/api/reference/{dataset_id}", headers={"If-None-Match": first.headers["etag"]})
        assert again.status_code == 304 and again.content == b"", dataset_id
    # a picture goes out byte for byte, so part of it can be asked for against its tag
    tag = (await client.get("/api/reference/checklists:leiter:p:1")).headers["etag"]
    assert not tag.startswith("W/")
    part = await client.get("/api/reference/checklists:leiter:p:1", headers={"Range": "bytes=0-7", "If-Range": tag})
    assert part.status_code == 206 and part.content == PNG[:8]


async def test_the_list_is_a_304_until_something_is_replaced(client, admin_login):
    await _layer(client, admin_login)
    first = await client.get("/api/reference")
    assert [d["id"] for d in first.json()] == ["geo:wasser"]
    ask = {"If-None-Match": first.headers["etag"]}
    assert (await client.get("/api/reference", headers=ask)).status_code == 304
    await _layer(client, admin_login)
    assert (await client.get("/api/reference", headers=ask)).status_code == 200


async def test_only_the_version_that_was_asked_for_is_kept_for_a_year(client, admin_login):
    await _layer(client, admin_login)
    await _layer(client, admin_login, {**LAYER, "features": LAYER["features"][:20]})
    kept = await client.get("/api/reference/geo:wasser", params={"v": 2})
    assert "immutable" in kept.headers["cache-control"]
    # asked for by the list of a moment ago: the answer is the new file, under the old address
    replaced = await client.get("/api/reference/geo:wasser", params={"v": 1})
    assert len(replaced.json()["features"]) == 20
    assert replaced.headers["cache-control"] == "private, no-cache"


async def test_a_byte_range_is_still_answered_from_the_file(client, admin_login):
    await _layer(client, admin_login)
    r = await client.get("/api/reference/geo:wasser", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and r.content == json.dumps(LAYER).encode()[:10]


# --- columns, and the plain file for everybody else --------------------------------------------------


async def test_columns_say_what_the_file_says_in_less_than_half(client, admin_login):
    await _layer(client, admin_login)
    plain = await client.get("/api/reference/geo:wasser", headers={"Accept-Encoding": "gzip"})
    columns = await client.get("/api/reference/geo:wasser", params={"form": "c1"}, headers={"Accept-Encoding": "br"})
    assert plain.json() == LAYER
    assert columns.content == compact_reference.compact_geojson(LAYER)
    assert columns.headers["content-type"] == "application/json"
    assert columns.headers["x-raw-bytes"] == str(len(columns.content))
    assert int(columns.headers["content-length"]) * 2 < int(plain.headers["content-length"])


async def test_a_crop_in_columns_is_the_same_cut(client, admin_login):
    await _layer(client, admin_login)
    plain = await client.get("/api/reference/geo:wasser", params=BOX)
    columns = await client.get("/api/reference/geo:wasser", params={**BOX, "form": "c1"})
    assert 0 < len(plain.json()["features"]) < len(LAYER["features"])
    assert columns.content == compact_reference.compact_geojson(plain.json())


@pytest.mark.parametrize("params", [{"form": "c1"}, {**BOX, "form": "c1"}])
async def test_a_layer_the_columns_cannot_say_comes_as_it_is(client, admin_login, params):
    height = {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [7.46, 47.5, 300]}}
    layer = {**LAYER, "features": [*LAYER["features"][:10], height]}
    await _layer(client, admin_login, layer)
    assert (await client.get("/api/reference/geo:wasser", params=params)).json() == layer


async def test_an_unknown_form_is_the_plain_file(client, admin_login):
    await _layer(client, admin_login)
    assert (await client.get("/api/reference/geo:wasser", params={"form": "c9"})).json() == LAYER


@pytest.mark.parametrize(("name", "fixture"), [("gwr", "buildings"), ("addresses", "addresses")])
async def test_the_registers_in_columns(client, admin_login, db_session, name, fixture):
    stored = await _register(client, admin_login, db_session, name)
    plain = await client.get(f"/api/reference/{name}")
    assert plain.content == stored and plain.headers["etag"] == 'W/"abc"'
    columns = await client.get(f"/api/reference/{name}", params={"form": "c1"})
    assert columns.json() == FIXTURE[fixture]["compact"]
    # a device's plain copy never answers for the columns, nor the other way round
    assert columns.headers["etag"] != plain.headers["etag"]


# --- compressed once -----------------------------------------------------------------------------------


@pytest.mark.parametrize("accept", ["br, gzip", "gzip", "identity", "br;q=0, gzip"])
async def test_every_client_gets_a_coding_it_takes(client, admin_login, accept):
    await _layer(client, admin_login)
    r = await client.get("/api/reference/geo:wasser", headers={"Accept-Encoding": accept})
    coding = "br" if accept.startswith("br,") else "gzip" if "gzip" in accept else None
    assert r.headers.get("content-encoding") == coding
    assert "Accept-Encoding" in r.headers["vary"]
    assert r.json() == LAYER


async def test_five_devices_cause_one_making_and_the_best_quality_follows():
    cache = EncodedCache(max_bytes=1_000_000)
    raw = json.dumps(LAYER).encode()
    made = []

    def make() -> bytes:
        made.append(1)
        return raw

    answers = await asyncio.gather(*(cache.answer(("layer",), "br", make, improve=True) for _ in range(5)))
    assert len(made) == 1 and len({a.body for a in answers if a}) == 1 and cache.locks == {}
    await asyncio.gather(*cache._improving)
    best = await cache.answer(("layer",), "br", make, improve=True)
    assert best is not None and answers[0] is not None
    assert len(best.body) < len(answers[0].body) and brotli.decompress(best.body) == raw
    assert len(made) == 1 and cache.size == len(best.body)


async def test_two_answers_are_made_at_once_and_no_more():
    cache = EncodedCache(max_bytes=1_000_000)
    running, most = [], []

    def make() -> bytes:
        running.append(1)
        most.append(len(running))
        time.sleep(0.02)
        running.pop()
        return b"x" * 5000

    await asyncio.gather(*(cache.answer((n,), "br", make) for n in range(6)))
    assert len(most) == 6 and max(most) == 2


async def test_a_plain_file_is_not_compressed_for_half_a_minute():
    # what the columns could not say comes as it is, and may be tens of megabytes
    cache = EncodedCache(max_bytes=1_000_000)
    await cache.answer(("plain",), "br", lambda: b"x" * WORTH_IMPROVING.stop, improve=True)
    assert not cache._improving


async def test_a_gzip_client_and_a_brotli_client_do_not_share_an_answer():
    cache = EncodedCache(max_bytes=1_000_000)
    zipped = await cache.answer(("a",), "gzip", lambda: b"x" * 5000)
    brotlied = await cache.answer(("a",), "br", lambda: b"x" * 5000)
    assert zipped and brotlied
    assert gzip.decompress(zipped.body) == brotli.decompress(brotlied.body) == b"x" * 5000
