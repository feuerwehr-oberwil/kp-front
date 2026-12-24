"""«Geräte» (22.12.2026): the tool lists of the vehicles and their photos.

The list is read from the station's own Excel and never edited in the app; the photos, the frames
and the spots are the app's. Both ride the reference registry (`inventory:<vehicle>[:<photo>]`).
"""

import io
import json
import zipfile

import pytest
from openpyxl import Workbook
from sqlalchemy import select

from app.models import ReferenceDataset
from app.services.station_workbook import WorkbookFileError
from app.services.vehicle_inventory import inventory_problem, parse_inventory_workbook
from tests.image_fixtures import blank_png


def _xlsx(sheets: dict[str, list[list]]) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    for title, rows in sheets.items():
        ws = wb.create_sheet(title)
        for row in rows:
            ws.append(row)
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


HEAD = ["Standort / Fach:", "Anzahl", "Material:"]


def _doc(**over) -> dict:
    return {
        "schema": "vehicle-inventory/1",
        "id": "rw",
        "label": "Rüstwagen",
        "sides": [{"id": "links", "label": "Links", "w": 1000, "h": 500}],
        "places": [
            {
                "label": "Rolladen vorne",
                "side": "links",
                "frame": [0.1, 0.2, 0.3, 0.4],
                "items": [{"label": "Tauchpumpe", "qty": "1", "at": [0.2, 0.3]}],
            }
        ],
        **over,
    }


def test_a_printed_list_is_read_per_vehicle_and_compartment():
    data = _xlsx(
        {
            "Rüstwagen": [
                ["Inventar 2026"],
                HEAD,
                ["Rolladen vorne", 2, "Tauchpumpe"],
                [None, 1.0, "Behälter mit:"],
                [None, None, "Schutzbrille /"],
                [None, None, "Handschuhe"],
                HEAD,  # the header again on the next printed page …
                ["Rolladen Vorne:", 3, "Leitkegel"],  # … and the same compartment, written differently
                ["Heck", "div.", "Kanthölzer"],
            ],
            "Notizen": [["kein Inventar"]],
        }
    )
    [v] = parse_inventory_workbook(data)
    assert v.title == "Rüstwagen"
    assert [(p.label, [(i.qty, i.label) for i in p.items]) for p in v.places] == [
        ("Rolladen vorne", [("2", "Tauchpumpe"), ("1", "Behälter mit: Schutzbrille / Handschuhe"), ("3", "Leitkegel")]),
        ("Heck", [("div.", "Kanthölzer")]),
    ]


def test_contents_without_a_compartment_stay_findable():
    [v] = parse_inventory_workbook(_xlsx({"Anhänger": [HEAD, [None, 1, "Motorspritze"], [None, 2, "Saugschlauch"]]}))
    assert [(p.label, len(p.items)) for p in v.places] == [("", 2)]


def test_a_file_without_a_list_says_what_is_missing():
    with pytest.raises(WorkbookFileError, match="Keine Inventarliste"):
        parse_inventory_workbook(_xlsx({"Tabelle1": [["a", "b"], [1, 2]]}))
    with pytest.raises(WorkbookFileError, match="Excel"):
        parse_inventory_workbook(b"PK not a workbook")


def test_a_damaged_sheet_is_a_sentence_too():
    good = _xlsx({"Rüstwagen": [HEAD, ["Heck", 1, "Seil"]]})
    bad = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(good)) as src, zipfile.ZipFile(bad, "w") as out:
        for name in src.namelist():
            body = src.read(name)
            out.writestr(name, body[: len(body) // 2] if name.endswith("sheet1.xml") else body)
    with pytest.raises(WorkbookFileError, match="Excel"):
        parse_inventory_workbook(bad.getvalue())


@pytest.mark.parametrize(
    ("change", "says"),
    [
        ({"schema": "x"}, "schema"),
        ({"extra": 1}, "extra"),
        ({"places": [{"label": "A", "side": "rechts", "frame": [0, 0, 1, 1], "items": []}]}, "Foto"),
        ({"places": [{"label": "A", "side": "links", "frame": [0.8, 0, 0.5, 1], "items": []}]}, "ragt"),
        ({"places": [{"label": "A", "items": [{"label": "B", "at": [0.5, 0.5]}]}]}, "Rahmen"),
    ],
)
def test_a_wrong_document_is_refused(change, says):
    assert inventory_problem(_doc()) is None
    assert says in (inventory_problem(_doc(**change)) or "")


async def test_list_and_photos_are_stored_and_deleted_per_vehicle(client, db_session, admin_login):
    assert (await client.delete("/api/reference/inventory/rw")).status_code in (401, 403)
    await admin_login(client)

    async def put(ds: str, body: bytes, kind: str):
        return await client.put(f"/api/reference/{ds}", files={"file": ("f", body, kind)})

    doc = json.dumps(_doc()).encode()
    assert (await put("inventory:rw", doc, "application/json")).json()["kind"] == "inventory"
    assert (await put("inventory:rw:links", blank_png(40, 20), "image/png")).status_code == 200
    assert (await put("inventory:rw", doc, "application/json")).json()["current_version"] == 2
    assert (await client.get("/api/reference/inventory:rw")).json()["label"] == "Rüstwagen"

    assert (await put("inventory:tlf", doc, "application/json")).status_code == 422  # another vehicle's slot
    assert (await put("inventory:rw", b"{}", "application/json")).status_code == 422
    assert (await put("inventory:RW", doc, "application/json")).status_code == 422
    assert (await put("inventory:rw:heck", b"<svg/>", "image/svg+xml")).status_code == 415
    assert (await put("inventory:rw:heck", blank_png(13000, 13000), "image/png")).status_code in (413, 422)
    # a photo is stored once: devices keep it under its address
    assert (await put("inventory:rw:links", blank_png(50, 20), "image/png")).status_code == 409

    assert (await put("inventory:rw-2:links", blank_png(40, 20), "image/png")).status_code == 200
    assert (await client.delete("/api/reference/inventory/rw")).status_code == 204
    left = (await db_session.execute(select(ReferenceDataset.id).where(ReferenceDataset.kind == "inventory"))).scalars()
    assert list(left) == ["inventory:rw-2:links"]


async def test_reading_the_excel_writes_nothing_and_is_admin_only(client, db_session, admin_login):
    book = _xlsx({"Rüstwagen": [HEAD, ["Heck", 1, "Seil"]]})
    files = {"file": ("inventar.xlsx", book, "application/octet-stream")}
    assert (await client.post("/api/station-workbook/inventory", files=files)).status_code in (401, 403)
    await admin_login(client)
    r = await client.post("/api/station-workbook/inventory", files=files)
    assert r.status_code == 200, r.text
    assert r.json()[0]["places"][0]["items"][0]["label"] == "Seil"
    bad = await client.post("/api/station-workbook/inventory", files={"file": ("x.csv", b"a;b", "text/csv")})
    assert bad.status_code == 400
    assert (await db_session.execute(select(ReferenceDataset))).first() is None
