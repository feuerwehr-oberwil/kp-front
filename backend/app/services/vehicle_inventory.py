"""`vehicle-inventory/1` — what lies in which compartment of a vehicle, and where that is on a photo.

The «Geräte» search answers «where is the …?» with a photo of the whole vehicle side: the
compartment framed, below it the same photo enlarged with an arrow at the tool. The data travels
like the checklists: one JSON document per vehicle as the reference dataset ``inventory:<vehicle>``,
its photos as ``inventory:<vehicle>:<photo>`` (one per vehicle side), cached on every device
(src/lib/inventory). A photo is stored once under an id of its own and never written over: a new
picture of the same side gets a new id, so a list always shows the picture its frames were drawn
on. Both are written on /admin › Fahrzeugfotos (src/admin/VehiclePhotosView).

Two halves, two owners:

* **the list** (compartments and their contents) belongs to the station's own inventory Excel.
  `parse_inventory_workbook` reads it; nobody edits it in the app, so the two never differ;
* **the picture part** (which photo, the frame of a compartment, the spot of a tool) is set in the
  app and survives the next import – the admin page carries it over by name.

The model is the contract: ``extra="forbid"``, so a wrong document is a 422 at the upload, never an
arrow into nowhere on a tablet.
"""

from __future__ import annotations

from io import BytesIO
from typing import Annotated, Any, Literal

from openpyxl import load_workbook
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from .station_workbook import WorkbookFileError, _check_archive

SCHEMA_ID = "vehicle-inventory/1"
_MAX_ROWS = 5_000
#: a format set on a whole row makes Excel report 16,384 columns
_MAX_COLUMNS = 40
_MAX_PLACES, _MAX_ITEMS = 200, 500

#: vehicle and photo ids: the second and third segment of the dataset id
Ident = Annotated[str, Field(pattern=r"^[a-z0-9][a-z0-9-]*$", max_length=40)]
#: a position on the photo, as a share of its width or height
Share = Annotated[float, Field(ge=0, le=1)]


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class InventoryItem(_Strict):
    label: str = Field(min_length=1, max_length=600)
    qty: str = Field(default="", max_length=20)
    #: the tool's own spot on the photo of its compartment (x, y) – where the arrow points
    at: tuple[Share, Share] | None = None


class InventoryPlace(_Strict):
    #: the compartment as the Excel names it; empty for contents listed without one
    label: str = Field(max_length=160)
    side: Ident | None = None
    #: x, y, width, height on the photo of `side`
    frame: tuple[Share, Share, Share, Share] | None = None
    items: list[InventoryItem] = Field(max_length=_MAX_ITEMS)

    @model_validator(mode="after")
    def _picture(self) -> InventoryPlace:
        if (self.side is None) != (self.frame is None):
            raise ValueError("ein Rahmen braucht ein Foto und umgekehrt")
        if self.frame and (self.frame[0] + self.frame[2] > 1.001 or self.frame[1] + self.frame[3] > 1.001):
            raise ValueError("der Rahmen ragt über das Foto hinaus")
        if self.frame is None and any(i.at for i in self.items):
            raise ValueError("ein Punkt braucht den Rahmen seines Fachs")
        return self


class InventorySide(_Strict):
    #: the photo's own id
    id: Ident
    label: str = Field(min_length=1, max_length=40)
    #: the photo's size in pixels: the app lays the picture out before the photo has loaded
    w: int = Field(ge=1, le=20_000)
    h: int = Field(ge=1, le=20_000)


class VehicleInventory(_Strict):
    schema_: Literal["vehicle-inventory/1"] = Field(alias="schema")
    id: Ident
    label: str = Field(min_length=1, max_length=60)
    sides: list[InventorySide] = Field(max_length=20)
    places: list[InventoryPlace] = Field(max_length=_MAX_PLACES)

    @model_validator(mode="after")
    def _sides_exist(self) -> VehicleInventory:
        ids = [s.id for s in self.sides]
        if len(set(ids)) != len(ids):
            raise ValueError("ein Foto kommt zweimal vor")
        for p in self.places:
            if p.side is not None and p.side not in ids:
                raise ValueError(f"das Fach «{p.label}» verweist auf ein Foto, das es nicht gibt")
        return self


def inventory_problem(data: Any) -> str | None:
    """The first thing wrong with a parsed document, as a sentence – None when it is valid."""
    if not isinstance(data, dict) or data.get("schema") != SCHEMA_ID:
        return f"«schema» muss «{SCHEMA_ID}» sein"
    try:
        VehicleInventory.model_validate(data)
    except ValidationError as e:
        err = e.errors()[0]
        where = ".".join(str(p) for p in err["loc"])
        return f"{where}: {err['msg']}" if where else err["msg"]
    return None


# ── the station's inventory Excel ──────────────────────────────────────────────────────


class ParsedPlace(BaseModel):
    label: str
    items: list[InventoryItem]


class ParsedVehicle(BaseModel):
    """One sheet of the workbook = one vehicle."""

    title: str
    places: list[ParsedPlace]


_PLACE_HEAD = {"standort / fach", "standort/fach", "standort", "fach", "ort", "platz"}
_QTY_HEAD = {"anzahl", "menge", "stück", "stk", "stk."}
_ITEM_HEAD = {"material", "gerät", "geräte", "bezeichnung", "gegenstand"}


def _text(value: Any) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)  # Excel stores every «2» as 2.0
    return " ".join(str(value).split()) if value is not None else ""


def _head(cells: list[str]) -> tuple[int, int, int] | None:
    """The columns (compartment, count, tool) when this row is a header row, else None."""
    names = [c.rstrip(":").strip().casefold() for c in cells]
    found = [
        next((i for i, n in enumerate(names) if n in known), None) for known in (_PLACE_HEAD, _QTY_HEAD, _ITEM_HEAD)
    ]
    place, qty, item = found
    return (place, qty, item) if place is not None and qty is not None and item is not None else None


def _read_sheet(ws: Any) -> list[ParsedPlace]:
    places: dict[str, ParsedPlace] = {}
    columns: tuple[int, int, int] | None = None
    current: ParsedPlace | None = None
    for n, raw in enumerate(ws.iter_rows(max_col=_MAX_COLUMNS, values_only=True)):
        if n >= _MAX_ROWS:
            raise WorkbookFileError(f"Das Blatt «{ws.title}» hat mehr als {_MAX_ROWS} Zeilen.")
        cells = [_text(v) for v in raw]
        if head := _head(cells):
            columns = head  # a printed list repeats its header on every page
            continue
        if columns is None or not any(cells):
            continue
        place, qty, item = (cells[i] if i < len(cells) else "" for i in columns)
        if place:
            label = place.rstrip(":").strip()[:160]
            current = places.setdefault(label.casefold(), ParsedPlace(label=label, items=[]))
        if not item:
            continue
        if current is None:
            current = places.setdefault("", ParsedPlace(label="", items=[]))
        if not qty and not place and current.items:
            # a row without a count continues the one above: the contents of a box run over
            # several rows («Behälter mit: Schutzbrille /» · «Handschuhe / Klebeband»)
            last = current.items[-1]
            joined = f"{last.label.rstrip(' /')}{' ' if last.label.endswith(':') else ' / '}{item.lstrip('/ ')}"
            last.label = joined[:600]
        else:
            current.items.append(InventoryItem(label=item[:600], qty=qty[:20]))
    return [p for p in places.values() if p.items]


def parse_inventory_workbook(data: bytes) -> list[ParsedVehicle]:
    """Every sheet that carries a list (a header row «Fach · Anzahl · Material»), in order.

    Reads only – what an import would change is worked out on the admin page, against the list
    that is stored. Sheets without such a header row are left out.
    """
    _check_archive(data)
    try:
        wb = load_workbook(BytesIO(data), data_only=True, read_only=True)
        try:  # a sheet is only parsed while it is read
            vehicles = [ParsedVehicle(title=ws.title.strip(), places=_read_sheet(ws)) for ws in wb.worksheets]
        finally:
            wb.close()
    except WorkbookFileError:
        raise
    except Exception as exc:  # openpyxl raises a zoo; the operator gets one sentence
        raise WorkbookFileError("Die Datei konnte nicht als Excel-Arbeitsmappe geöffnet werden.") from exc
    vehicles = [v for v in vehicles if v.places]
    if not vehicles:
        raise WorkbookFileError(
            "Keine Inventarliste gefunden. Jedes Fahrzeug braucht ein eigenes Blatt "
            "mit den Spalten «Fach», «Anzahl» und «Material»."
        )
    return vehicles
