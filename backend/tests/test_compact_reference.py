"""The column form of the station's large JSON files (app/compact_reference): the same values, or None.

`fixtures/compact_reference.json` is the contract with `src/lib/compactReference.ts`, whose test reads
the same file: this side writes exactly those columns, that side reads them back to exactly the plain
answer. All of it is made up.
"""

import json
import random
from pathlib import Path

import pytest

from app import compact_reference as compact

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "compact_reference.json").read_text())
WRITERS = {
    "geo": compact.compact_geojson,
    "geometry": lambda plain: compact.dump(compact.compact_geometry(plain)),
    "addresses": compact.compact_addresses,
    "buildings": compact.compact_buildings,
}


@pytest.mark.parametrize("name", list(WRITERS))
def test_writes_the_columns_the_browser_reads(name):
    body = WRITERS[name](FIXTURE[name]["plain"])
    assert body == compact.dump(FIXTURE[name]["compact"])


def test_a_million_coordinates_come_back_as_the_same_doubles():
    """Up to seven decimals, `n / 10**scale` is the double the decimal text parses to."""
    rng = random.Random(7)
    line = [[round(rng.uniform(5.9, 10.5), 7), round(rng.uniform(45.8, 47.9), 7)] for _ in range(50_000)]
    out = compact.compact_geometry({"type": "LineString", "coordinates": line})
    assert out is not None and out["scale"] == 7
    x = y = 0
    back = []
    for dx, dy in zip(out["c"][::2], out["c"][1::2], strict=True):
        x, y = x + dx, y + dy
        back.append([x / 10**7, y / 10**7])
    assert back == line


def _layer(geometry: object, **feature: object) -> dict:
    return {
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {}, "geometry": geometry, **feature}],
    }


@pytest.mark.parametrize(
    "layer",
    [
        _layer({"type": "Point", "coordinates": [7.5, 47.5, 312.0]}),  # a height
        _layer({"type": "Point", "coordinates": [7.12345678, 47.5]}),  # finer than the columns
        _layer({"type": "Point", "coordinates": [1e300, 47.5]}),
        _layer({"type": "Point", "coordinates": [True, 47.5]}),
        _layer({"type": "Point", "coordinates": ["7.5", 47.5]}),
        _layer({"type": "Point", "coordinates": "75"}),
        _layer({"type": "Point", "coordinates": [-0.0, 47.5]}),
        _layer({"type": "Point", "coordinates": [10**400, 47]}),
        _layer({"type": "LineString", "coordinates": [7.5, 47.5]}),  # nested wrongly
        _layer({"type": "Polygon", "coordinates": [[7.5, 47.5], [7.6, 47.6]]}),
        _layer({"type": "GeometryCollection", "geometries": []}),
        _layer(None),
        {"type": "FeatureCollection", "features": [None]},
        {"type": "FeatureCollection", "features": "none"},
        {"type": "FeatureCollection", "features": [], "compact": "mine"},
        [],
    ],
)
def test_what_the_columns_cannot_say_stays_as_it_is(layer):
    assert compact.compact_geojson(layer) is None


@pytest.mark.parametrize(
    "rows",
    [
        [["Weg", "1", 9999, "Ort", 7.5]],
        [["Weg", "1", 9999, "Ort", 7.5, 47.5, "more"]],
        [["Weg", "1", 9999, "Ort", None, 47.5]],
        [["Weg", "1", 9999, "Ort", "7.5", "47.5"]],
        ["Weg"],
        {"1": []},
    ],
)
def test_an_unknown_address_row_stays_as_it_is(rows):
    assert compact.compact_addresses({"rows": rows}) is None


@pytest.mark.parametrize(
    "rows",
    [
        {"01": {"gwr": {}, "entrances": [], "plants": []}},  # the number would lose its zero
        {"x": {"gwr": {}, "entrances": [], "plants": []}},
        {str(2**53 + 1): {"gwr": {}, "entrances": [], "plants": []}},  # the browser would round it
        {"1": {"gwr": {}, "entrances": [], "plants": [], "more": 1}},
        {"1": {"gwr": {"a": 1}, "entrances": [], "plants": []}, "2": {"gwr": {}, "entrances": [], "plants": []}},
        {"1": {"gwr": {}, "entrances": [[7.5, 47.5, None, "Ort"]], "plants": []}},
        {"1": {"gwr": {}, "entrances": [[7.5, 47.5, "Weg 1"]], "plants": []}},
        [],
    ],
)
def test_an_unknown_building_row_stays_as_it_is(rows):
    assert compact.compact_buildings({"rows": rows}) is None


def test_an_empty_register_and_layer_are_columns_too():
    assert compact.compact_addresses({"rows": []}) is not None
    assert compact.compact_buildings({"rows": {}}) is not None
    assert compact.compact_geojson({"type": "FeatureCollection", "features": []}) is not None
