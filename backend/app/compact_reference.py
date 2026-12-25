"""The station's large JSON files in columns – the same values in less than half the bytes.

A Leitungen layer says ``{"type":"Feature","geometry":{"type":"LineString","coordinates":[[7.5238…``
for each of its 45 000 lines, the building register its 16 field names for each building. Written as
columns – every repeated part once, every coordinate as its distance from the one before – the
station's nine layers go out in 1.6 MB instead of 3.5 MB, and a device parses a sixth of the text
(measured 25.12.2026: gzip level 6 of the file against brotli of the columns, app/reference_encoding).

⚠️ **Lossless or not at all.** Every function here returns None when a file has something the columns
cannot say exactly (a height, more than seven decimals, a geometry collection, an unknown field);
the caller then sends the file as it is. A coordinate is a whole number of 10^-scale degrees, and
`n / 10**scale` is the very double the decimal text parses to, in Python and in the browser.

A device asks for it (``?form=c1``, api/reference · api/station_reference) and tells the two apart by
the ``compact`` key, so an old app keeps the old answer and a new app understands an old server. The
other half is ``src/lib/compactReference.ts``; ``tests/fixtures/compact_reference.json`` holds both to
the same bytes. ⚠️ A change of the layout is a new form (``c2``), never a new meaning of ``c1``:
devices keep these answers for weeks.
"""

import json
from collections.abc import Iterable, Iterator
from itertools import chain
from typing import Any

import numpy as np

FORM = "c1"
#: 10^-7 degrees is about a centimetre, and what the registers are stored with.
MAX_DECIMALS = 7
#: The browser adds up whole numbers exactly as far as this.
MAX_WHOLE = 2**53 - 1


def dump(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


class _Column:
    """Values that repeat: each distinct one once (``d``), and per row which one it is (``i``)."""

    def __init__(self) -> None:
        self._seen: dict[bytes, int] = {}
        self.values: list[object] = []
        self.index: list[int] = []

    def add(self, value: object) -> None:
        at = self._seen.setdefault(dump(value), len(self.values))
        if at == len(self.values):
            self.values.append(value)
        self.index.append(at)

    def out(self) -> dict[str, list]:
        return {"d": self.values, "i": self.index}


def _deltas(pairs: list[float]) -> tuple[int, list[int]] | None:
    """``x, y, x, y …`` as (decimals, whole-number steps from the pair before); None when more than
    `MAX_DECIMALS` would be needed, or the list is no list of finite pairs."""
    if not pairs:
        return 0, []
    # `type`, not isinstance: JSON's true is no coordinate, and in Python it is an int. A text would
    # become a number here.
    if len(pairs) % 2 or not set(map(type, pairs)) <= {int, float}:
        return None
    try:
        values = np.array(pairs, dtype=np.float64)
    except OverflowError:  # a whole number longer than a double
        return None
    # 180 degrees and Swiss metres both fit; beyond, a step would not fit a whole number. A whole number
    # has no -0 either.
    if not (np.abs(values) < 1e8).all() or np.signbit(values[values == 0]).any():
        return None
    for decimals in range(MAX_DECIMALS + 1):
        whole = np.rint(values * 10**decimals)
        if (whole / 10**decimals == values).all():
            steps = whole.astype(np.int64).reshape(-1, 2)
            steps[1:] -= steps[:-1].copy()
            return decimals, steps.ravel().tolist()
    return None


#: How deep `coordinates` nests around its points, per geometry type.
_DEPTH = {"Point": 0, "MultiPoint": 1, "LineString": 1, "MultiLineString": 2, "Polygon": 2, "MultiPolygon": 3}


class _UnevenError(ValueError):
    """The coordinates are not plain [x, y] pairs at the depth the geometry type says."""


def _flatten(node: Any, depth: int, counts: list[int], points: list[float]) -> None:
    """Append `node`'s points to `points`, and the length of every list around them to `counts`."""
    if depth == 0:
        node = [node]
    else:
        counts.append(len(node))
    if depth <= 1:
        if any(len(point) != 2 for point in node):
            raise _UnevenError
        points.extend(chain.from_iterable(node))
        return
    for child in node:
        _flatten(child, depth - 1, counts, points)


def _geometry_columns(geometries: Iterable[dict]) -> dict[str, Any] | None:
    counts: list[int] = []
    points: list[float] = []
    try:
        for geometry in geometries:
            _flatten(geometry["coordinates"], _DEPTH[geometry["type"]], counts, points)
    except (_UnevenError, KeyError, TypeError):
        return None
    packed = _deltas(points)
    return None if packed is None else {"scale": packed[0], "n": counts, "c": packed[1]}


def compact_geometry(geometry: object) -> dict[str, Any] | None:
    """One geometry: ``{compact, type, scale, n, c}``."""
    if not isinstance(geometry, dict) or set(geometry) != {"type", "coordinates"}:
        return None
    columns = _geometry_columns([geometry])
    return None if columns is None else {"compact": "geometry/1", "type": geometry["type"], **columns}


def compact_geojson(collection: object) -> bytes | None:
    """A FeatureCollection: ``f`` is each distinct feature without its coordinates, ``i`` which one
    each feature is, and the coordinates of all of them are one run of steps."""
    features = collection.get("features") if isinstance(collection, dict) else None
    if not isinstance(collection, dict) or not isinstance(features, list) or "compact" in collection:
        return None
    kinds = _Column()
    geometries: list[dict] = []
    for feature in features:
        geometry = feature.get("geometry") if isinstance(feature, dict) else None
        if not isinstance(geometry, dict) or "coordinates" not in geometry:
            return None
        kinds.add({**feature, "geometry": {k: v for k, v in geometry.items() if k != "coordinates"}})
        geometries.append(geometry)
    columns = _geometry_columns(geometries)
    if columns is None:
        return None
    head = {k: v for k, v in collection.items() if k != "features"}
    return dump({"compact": "geo/1", "head": head, "f": kinds.values, "i": kinds.index, **columns})


def compact_addresses(register: object) -> bytes | None:
    """The address register (app/offline_addresses): one column per part of an address."""
    rows = register.get("rows") if isinstance(register, dict) else None
    if not isinstance(register, dict) or not isinstance(rows, list) or "compact" in register:
        return None
    street, postal, place = _Column(), _Column(), _Column()
    numbers: list[object] = []
    points: list[float] = []
    for row in rows:
        if not isinstance(row, list) or len(row) != 6:
            return None
        street.add(row[0])
        numbers.append(row[1])
        postal.add(row[2])
        place.add(row[3])
        points += row[4:]
    packed = _deltas(points)
    if packed is None:
        return None
    return dump(
        {
            **{k: v for k, v in register.items() if k != "rows"},
            "compact": "addresses/1",
            "street": street.out(),
            "number": numbers,
            "postal": postal.out(),
            "place": place.out(),
            "scale": packed[0],
            "c": packed[1],
        }
    )


def _entrances(rows: list[dict]) -> Iterator[list]:
    for row in rows:
        yield from row["entrances"]


def compact_buildings(register: object) -> bytes | None:
    """The building register (app/offline_buildings): one column per fact. A street and its house
    number are two columns, because the street repeats and the number does not."""
    rows = register.get("rows") if isinstance(register, dict) else None
    if not isinstance(register, dict) or not isinstance(rows, dict) or "compact" in register:
        return None
    if not all(egid.isascii() and egid.isdigit() and str(int(egid)) == egid for egid in rows):
        return None
    egids = sorted(map(int, rows))
    if egids and egids[-1] > MAX_WHOLE:
        return None
    entries = [rows[str(egid)] for egid in egids]
    if any(not isinstance(e, dict) or set(e) != {"gwr", "entrances", "plants"} for e in entries):
        return None
    fields = list(entries[0]["gwr"]) if entries else []
    if any(set(e["gwr"]) != set(fields) for e in entries):
        return None
    facts = {field: _Column() for field in fields}
    plants, street, place = _Column(), _Column(), _Column()
    numbers: list[str | None] = []
    points: list[float] = []
    for entry in entries:
        for field, column in facts.items():
            column.add(entry["gwr"][field])
        plants.add(entry["plants"])
    for entrance in _entrances(entries):
        if len(entrance) != 4 or not isinstance(entrance[2], str):
            return None
        name, space, number = entrance[2].rpartition(" ")
        street.add(name if space else number)
        numbers.append(number if space else None)
        place.add(entrance[3])
        points += entrance[:2]
    packed = _deltas(points)
    if packed is None:
        return None
    return dump(
        {
            **{k: v for k, v in register.items() if k != "rows"},
            "compact": "buildings/1",
            "egid": [b - a for a, b in zip([0, *egids], egids, strict=False)],
            "gwr": {field: column.out() for field, column in facts.items()},
            "plants": plants.out(),
            "entrances": {
                "count": [len(e["entrances"]) for e in entries],
                "street": street.out(),
                "number": numbers,
                "place": place.out(),
                "scale": packed[0],
                "c": packed[1],
            },
        }
    )
