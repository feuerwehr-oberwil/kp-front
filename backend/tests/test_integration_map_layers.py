"""KP Rück's copy of the map layers and the offline map over a read key of its own."""

import json

import pytest

from app import credentials, storage
from app.api import integrations
from app.models import ReferenceDataset
from tests.ov_support import bearer as organizer
from tests.ov_support import set_config
from tests.ov_support import set_key as set_organizer_key

LIST = "/api/integrations/map-layers"
PIPES = json.dumps(
    {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {}, "geometry": None}]}
).encode()

READ_KEY = "map-read-key-0123456789abcdef"

pytestmark = pytest.mark.asyncio


def bearer() -> dict[str, str]:
    return {"Authorization": f"Bearer {READ_KEY}"}


async def set_key(db) -> None:
    await credentials.set_value(db, "map_layers_read_key", READ_KEY, actor_id=None)
    await db.commit()


@pytest.fixture
async def layers(db_session, tmp_path, monkeypatch):
    """One pipe layer with its file, one without, one of a map service, and the base map's slice."""
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    await set_config(
        db_session,
        {"enabled": False},
        referenceLayers=[
            {"id": "pipes", "group": "Wasser", "label": "Leitungen", "kind": "geojson", "color": "#0f52b5"}
            | {"geojson": "/api/reference/geo:pipes?v=3", "vectorKind": "line"},
            {"id": "gone", "group": "Gas", "label": "Leitungen", "geojson": "/api/reference/geo:gone?v=1"},
            {"id": "lost", "group": "Gas", "label": "Schieber", "geojson": "/api/reference/geo:lost?v=1"},
            {"id": "named", "group": "Gas", "label": "Schächte", "geojson": "/api/reference/geo:schächte+süd?v=1"},
            {"group": "Gas", "label": "Ohne Kennung", "geojson": "/api/reference/geo:private?v=1"},
            {"id": "flood", "group": "Gefahren", "label": "Hochwasser", "kind": "wms"}
            | {"tiles": ["https://maps.example.test/wms?bbox={bbox-epsg-3857}"], "autoActivate": ["Elementarereignis"]},
        ],
    )
    files = (
        ("geo:pipes", PIPES, 3),
        ("geo:schächte+süd", PIPES, 1),
        ("geo:private", b"{}", 1),
        ("map:base", b"slice", 2),
    )
    for name, data, version in files:
        key = f"reference/{name.replace(':', '-')}"
        storage.put_bytes(key, data)
        db_session.add(
            ReferenceDataset(id=name, kind="geojson", storage_key=key, size_bytes=len(data), current_version=version)
        )
    db_session.add(ReferenceDataset(id="geo:lost", kind="geojson", storage_key="reference/lost", current_version=1))
    await db_session.commit()


async def test_needs_the_key(client, layers, db_session):
    assert (await client.get(LIST, headers=bearer())).status_code == 403
    await set_key(db_session)
    assert (await client.get(LIST)).status_code == 401
    assert (await client.get(f"{LIST}/files/geo:pipes")).status_code == 401
    assert READ_KEY not in (await client.get(LIST, headers=bearer())).text


async def test_the_read_key_and_the_organizer_key_open_only_their_own_routes(client, layers, db_session):
    await set_organizer_key(db_session)
    assert (await client.get(LIST, headers=organizer())).status_code == 403
    await set_key(db_session)
    assert (await client.get(LIST, headers=organizer())).status_code == 401
    assert (await client.get("/api/integrations/object-visits/catalogue", headers=bearer())).status_code == 401
    assert (await client.put("/api/integrations/visit-lists/x", headers=bearer(), json={})).status_code == 401


async def test_lists_what_can_be_copied_without_the_objektbesuche(client, layers, db_session):
    await set_key(db_session)
    body = (await client.get(LIST, headers=bearer())).json()
    assert [layer["id"] for layer in body["layers"]] == ["pipes", "named", "flood"]
    pipes, named, flood = body["layers"]
    assert (pipes["file"]["dataset_id"], pipes["file"]["version"]) == ("geo:pipes", 3)
    assert pipes["file"]["updated_at"] and pipes["tiles"] is None
    assert named["file"]["dataset_id"] == "geo:schächte+süd"
    assert flood["file"] is None and flood["autoActivate"] == ["Elementarereignis"]
    assert [m["dataset_id"] for m in body["maps"]] == ["map:base"]


async def test_sends_only_listed_files(client, layers, db_session):
    await set_key(db_session)
    got = await client.get(f"{LIST}/files/geo:pipes?v=3", headers=bearer())
    assert got.status_code == 200 and got.content == PIPES
    # Replaced since the reader's list: never the new bytes under the old version.
    assert (await client.get(f"{LIST}/files/geo:pipes?v=2", headers=bearer())).status_code == 409
    assert (await client.get(f"{LIST}/files/map:base", headers=bearer())).content == b"slice"
    for other in ("geo:private", "geo:gone", "geo:lost", "gwr", "map:photo"):
        assert (await client.get(f"{LIST}/files/{other}", headers=bearer())).status_code == 404


async def test_a_file_replaced_during_the_request_is_not_sent_under_the_old_version(
    client, layers, db_session, session_factory, monkeypatch
):
    await set_key(db_session)
    send = integrations.download_reference

    async def replaced_first(*args, **kwargs):
        storage.put_bytes("reference/new", b"new")
        async with session_factory() as other:
            row = await other.get(ReferenceDataset, "geo:pipes")
            row.storage_key, row.current_version = "reference/new", 4
            await other.commit()
        return await send(*args, **kwargs)

    monkeypatch.setattr(integrations, "download_reference", replaced_first)
    assert (await client.get(f"{LIST}/files/geo:pipes?v=3", headers=bearer())).content == PIPES
