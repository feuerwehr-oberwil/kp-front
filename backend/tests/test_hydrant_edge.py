"""Where the hydrant data ends (`app/hydrant_edge.py`): what lies inside the line, and when it is
made again. The municipality 9999 is app/underground's synthetic 2 × 2 km square."""

from __future__ import annotations

import json

import httpx
import numpy as np
import pytest

from app import hydrant_edge, storage
from app.models import DeploymentConfig, ReferenceDataset
from tests.test_building_facts import _login
from tests.test_underground import TOWN, at

cv2 = pytest.importorskip("cv2")


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    monkeypatch.setattr(hydrant_edge, "_failed", None)


def inside(areas: list, e: float, n: float) -> bool:
    x0, y0 = at(0, 0)

    def px(p) -> tuple[float, float]:
        return ((p[0] - x0) * 1e5, (p[1] - y0) * 1e5)

    def holds(ring) -> bool:
        return cv2.pointPolygonTest(np.array([px(p) for p in ring], np.float32), px(at(e, n)), False) >= 0

    return any(holds(outer) and not any(map(holds, holes)) for outer, *holes in areas)


def test_the_line_holds_every_hydrant_and_the_whole_municipality():
    village = [at(3000 + 100 * i, 700 + 100 * j) for i in range(6) for j in range(7)]
    alone = at(9000, 9000)
    rings = hydrant_edge.edge([at(1500, 1000), *village, alone], [[[(p[0], p[1]) for p in TOWN]]])
    assert len(rings) == 2  # the farm far away has its own
    assert all(inside(rings, e, 1000) for e in (1500, 2500, 3000, 3500))  # the gap to the village is closed
    assert inside(rings, 50, 1950)  # a wood of the municipality: no hydrant, but known
    assert inside(rings, 9000, 9000)
    assert not inside(rings, 3800, 1000)  # past the village's last hydrant
    assert not inside(rings, 3000, 1700)


def test_a_lone_hydrant_beside_the_area_is_not_joined_by_a_narrow_neck():
    rings = hydrant_edge.edge([at(1000, 1000), at(3000, 1000)], [[[(p[0], p[1]) for p in TOWN]]])
    assert len(rings) == 2
    assert inside(rings, 3000, 1000) and not inside(rings, 2500, 1000)


def test_no_neck_between_two_lone_hydrants_and_an_enclave_stays_out():
    areas = hydrant_edge.edge([at(0, 0), at(600, 0)], [])
    assert len(areas) == 2 and not inside(areas, 300, 0)
    ring = [
        [at(x * s + o, y * s + o) for x, y in ((0, 0), (1, 0), (1, 1), (0, 1))] for s, o in ((8000, 0), (3000, 2500))
    ]
    areas = hydrant_edge.edge([at(1000, 1000)], [ring])
    assert inside(areas, 1500, 4000) and not inside(areas, 2900, 2900)
    assert inside(areas, 30, 30) and inside(areas, 7970, 7970)  # no corner is cut off


def test_a_wide_gap_inside_the_area_is_a_hole():
    around = [
        at(4000 + 4000 * np.cos(a) + 300 * k, 4000 + 4000 * np.sin(a))
        for a in np.arange(0, 6.3, 0.05)
        for k in (0, 1, 2)
    ]
    areas = hydrant_edge.edge(around, [])
    assert len(areas) == 1 and len(areas[0]) == 2
    assert inside(areas, 8300, 4000) and not inside(areas, 4300, 4000)


def test_no_hydrant_no_line_and_a_stray_coordinate_is_refused():
    assert hydrant_edge.edge([], [[[(p[0], p[1]) for p in TOWN]]]) == []
    with pytest.raises(ValueError, match="span"):
        hydrant_edge.edge([at(0, 0), (0.0, 0.0)], [])


async def test_made_once_then_again_with_a_new_file_and_served(client, db_session, editor):
    layer = {
        "id": "lk-hydrant",
        "label": "Hydranten",
        "vectorKind": "point",
        "geojson": "/api/reference/geo%3Ahydrant?v=1",
    }
    config = await db_session.get(DeploymentConfig, 1) or DeploymentConfig(id=1)
    config.config_json = {"map": {"serviceArea": {"municipalities": [9999]}}, "referenceLayers": [layer]}
    points = [{"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": at(500, 500)}}]
    storage.put_bytes("reference/h.json", json.dumps({"type": "FeatureCollection", "features": points}).encode())
    row = ReferenceDataset(
        id="geo:hydrant", kind="geo", source_type="upload", current_version=1, storage_key="reference/h.json"
    )
    db_session.add_all([config, row])
    await db_session.commit()
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.url.path)
        if request.url.path.endswith("/404"):
            return httpx.Response(404)
        return httpx.Response(200, json={"feature": {"geometry": {"type": "Polygon", "coordinates": [TOWN]}}})

    await _login(client, editor)
    assert (await client.get("/api/reference/hydrant-edge")).json() == {"enabled": False}
    async with httpx.AsyncClient(transport=httpx.MockTransport(answer)) as c:
        assert await hydrant_edge.tick(db_session, client=c) == 1
        assert await hydrant_edge.tick(db_session, client=c) == 0
        assert len(asked) == 1  # nothing changed: nobody asked
        body = (await client.get("/api/reference/hydrant-edge")).json()
        assert body["count"] == 1 and body["geometry"]["type"] == "MultiPolygon"
        held = (await client.get("/api/reference/hydrant-edge", params={"have": body["fetchedAt"]})).json()
        assert held["unchanged"] is True and "geometry" not in held

        storage.put_bytes("reference/h2.json", b"not json")
        row.storage_key = "reference/h2.json"
        await db_session.commit()
        # a new file: the old line is not served for it, and a broken one makes none
        assert (await client.get("/api/reference/hydrant-edge")).json() == {"enabled": False}
        assert await hydrant_edge.tick(db_session, client=c) == 0

        storage.put_bytes("reference/h3.json", storage.get_bytes("reference/h.json"))
        row.storage_key = "reference/h3.json"
        await db_session.commit()
        assert await hydrant_edge.tick(db_session, client=c) == 1  # the corrected file does not wait
        assert (await client.get("/api/reference/hydrant-edge")).json()["count"] == 1

        config.config_json = {**config.config_json, "map": {"serviceArea": {"municipalities": [9999, 404]}}}
        await db_session.commit()
        assert await hydrant_edge.tick(db_session, client=c) == 0  # one border missing: no line around the rest
        assert (await client.get("/api/reference/hydrant-edge")).json() == {"enabled": False}

        gone = {**layer, "id": "hydrant-2", "geojson": "/api/reference/geo:gone"}
        config.config_json = {
            "map": {"serviceArea": {"municipalities": [9999]}},
            "referenceLayers": [layer, gone],
        }
        await db_session.commit()
        assert (await client.get("/api/reference/hydrant-edge")).json() == {"enabled": False}

        config.config_json = {**config.config_json, "referenceLayers": []}
        await db_session.commit()
        await hydrant_edge.tick(db_session, client=c)
        assert (await client.get("/api/reference/hydrant-edge")).json() == {"enabled": False}
