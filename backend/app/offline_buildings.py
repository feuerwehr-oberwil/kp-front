"""Weekly station GWR and BFE slice. Run with --folder to reuse downloaded canton and plant archives."""

import argparse
import asyncio
import csv
import io
import logging
import tempfile
import zipfile
from collections.abc import Iterator
from datetime import UTC, date, datetime
from pathlib import Path

import httpx

from . import offline_addresses as addresses
from . import storage
from .building_facts import MAX_DISTANCE_M, decode_gwr, decode_plant
from .database import async_session_maker
from .deployment_config import read_config
from .models import ReferenceDataset
from .swiss_projection import address_coordinates

# The public GWR layer includes projects and construction, and excludes demolished/unbuilt records.
VISIBLE_STATUSES = {"1001", "1002", "1003", "1004"}
PLANTS = "https://data.geo.admin.ch/ch.bfe.elektrizitaetsproduktionsanlagen/elektrizitaetsproduktionsanlagen/elektrizitaetsproduktionsanlagen_2056.csv.zip"
CANTONS = {
    "ag",
    "ai",
    "ar",
    "be",
    "bl",
    "bs",
    "fr",
    "ge",
    "gl",
    "gr",
    "ju",
    "lu",
    "ne",
    "nw",
    "ow",
    "sg",
    "sh",
    "so",
    "sz",
    "tg",
    "ti",
    "ur",
    "vd",
    "vs",
    "zg",
    "zh",
}


def table(z: zipfile.ZipFile, name: str, delimiter: str = "\t") -> Iterator[dict[str, str]]:
    member = z.getinfo(name + ".csv")
    if member.file_size > addresses.MAX_CSV_BYTES:
        raise ValueError("Register CSV exceeds size limit")
    with z.open(member) as stream, io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") as text:
        yield from csv.DictReader(text, delimiter=delimiter)


def buildings(
    path: Path, municipalities: set[str], box: addresses.Box | None, *, remaining: int | None = None
) -> dict[str, dict]:
    """Join entrances and dwellings to the area's buildings; the online decoder owns every code."""
    limit = addresses.MAX_ROWS if remaining is None else remaining
    result: dict[str, dict] = {}
    with zipfile.ZipFile(path) as archive:
        # In municipality mode the entrances have no municipality code of their own.
        selected: set[str] = set()
        if municipalities:
            for row in table(archive, "gebaeude_batiment_edificio"):
                if row["GGDENR"] in municipalities and row["GSTAT"] in VISIBLE_STATUSES:
                    selected.add(row["EGID"])
                    if len(selected) > addresses.MAX_ROWS:
                        raise ValueError("Station buildings exceed row limit")
        entrances: dict[str, list] = {}
        entrance_count = 0
        for row in table(archive, "eingang_entree_entrata"):
            if municipalities and row["EGID"] not in selected:
                continue
            if not row["DKODE"] or not row["DKODN"]:
                continue
            lat, lng = address_coordinates(float(row["DKODE"]), float(row["DKODN"]))
            if box and not (box[0] <= lat <= box[2] and box[1] <= lng <= box[3]):
                continue
            entrance_count += 1
            if entrance_count > limit:
                raise ValueError("Station entrances exceed row limit")
            street = f"{row['STRNAME']} {row['DEINR']}".strip()
            entrances.setdefault(row["EGID"], []).append(
                [round(lat, 7), round(lng, 7), street, f"{row['DPLZ4']} {row['DPLZNAME']}".strip()]
            )
        flats: dict[str, dict[str, list[str]]] = {}
        flat_count = 0
        for row in table(archive, "wohnung_logement_abitazione"):
            if row["EGID"] in entrances:
                flat_count += 1
                if flat_count > addresses.MAX_ROWS:
                    raise ValueError("Station dwellings exceed row limit")
                dwelling = flats.setdefault(row["EGID"], {})
                for field in ("WSTWK", "WSTAT", "WMEHRG", "WAZIM"):
                    dwelling.setdefault(field.lower(), []).append(row[field])
        for row in table(archive, "gebaeude_batiment_edificio"):
            egid = row["EGID"]
            if egid in entrances and row["GSTAT"] in VISIBLE_STATUSES:
                facts = decode_gwr({**{k.lower(): v for k, v in row.items()}, **flats.pop(egid, {})})
                del facts["egid"]
                result[egid] = {"gwr": facts, "entrances": entrances.pop(egid), "plants": []}
    return result


def add_plants(path: Path, rows: dict[str, dict]) -> date:
    """Exact EGID join; preserve the BFE labels for the device's current language."""
    with zipfile.ZipFile(path) as archive:
        labels: dict[str, dict[str, str]] = {}
        for label in table(archive, "SubCategoryCatalogue", ","):
            labels[label["Catalogue_id"]] = label
            if len(labels) > addresses.MAX_ROWS:
                raise ValueError("Plant catalogue exceeds row limit")
        count = 0
        for row in table(archive, "ElectricityProductionPlant", ","):
            if row["EGID"] not in rows:
                continue
            count += 1
            if count > addresses.MAX_ROWS:
                raise ValueError("Station plants exceed row limit")
            names = labels[row["SubCategory"]]
            attrs = {f"sub_category_{lang}": names[lang] for lang in ("de", "en", "fr", "it")}
            attrs.update(total_power=row["TotalPower"] + " kW", beginning_of_operation=row["BeginningOfOperation"])
            plant = decode_plant(attrs, "de")
            plant["labels"] = {lang: names[lang] for lang in ("de", "en", "fr", "it")}
            rows[row["EGID"]]["plants"].append(plant)
        year, month, day, *_ = archive.getinfo("ElectricityProductionPlant.csv").date_time
        return date(year, month, day)


def build(folder: Path, cantons: set[str], municipalities: set[str], box: addresses.Box | None) -> dict:
    if not cantons or not cantons <= CANTONS:
        raise ValueError("Missing or unknown station canton")
    rows: dict[str, dict] = {}
    remaining = addresses.MAX_ROWS
    for canton in sorted(cantons):
        path = folder / f"{canton}.zip"
        if not path.exists():
            addresses.download(path, f"https://public.madd.bfs.admin.ch/{canton}.zip")
        subset = buildings(path, municipalities, box, remaining=remaining)
        remaining -= sum(len(entry["entrances"]) for entry in subset.values())
        rows.update(subset)
    path = folder / "plants.zip"
    plants_at = None
    try:
        if not path.exists():
            addresses.download(path, PLANTS)
        plants_at = add_plants(path, rows)
    except (httpx.HTTPError, OSError, zipfile.BadZipFile, KeyError, ValueError, csv.Error):
        logging.getLogger(__name__).warning("Plant register unavailable", exc_info=True)
        for building in rows.values():
            building["plants"].clear()
    # Oldest export among the imported buildings when cantons publish on different days.
    stand = min((b["gwr"]["stand"] for b in rows.values() if b["gwr"]["stand"]), default=datetime.now(UTC).date())
    return {"generatedAt": stand, "plantsAt": plants_at, "maxDistance": MAX_DISTANCE_M, "rows": rows}


async def run(folder: Path | None = None, *, force: bool = False) -> None:
    with storage.register_import_guard() as acquired:
        if acquired:
            await _refresh(folder, force)


async def _refresh(folder: Path | None, force: bool) -> None:
    async with async_session_maker() as db:
        address_zip = folder / "addresses.zip" if folder else None
        await addresses.refresh(db, address_zip, force=force)
        addr = await db.get(ReferenceDataset, addresses.ID)
        if not addr or (await read_config(db)).map.buildingRegister is False:
            return
        row = await db.get(ReferenceDataset, "gwr")  # publish() locks, after the downloads
        now = datetime.now(UTC)
        municipalities, box = await addresses.area(db)
        if not force and addresses.is_current(row, now, municipalities, box):
            return
        note = addresses.area_note(municipalities, box)
        cantons = (addr.source_note or "").partition("#")[0]
        if not cantons or (not municipalities and not box):
            empty: dict[str, object] = {
                "generatedAt": now.date(),
                "plantsAt": None,
                "maxDistance": MAX_DISTANCE_M,
                "rows": {},
            }
            await addresses.publish(db, "gwr", row, addresses.json_body(empty), 0, now, note)
            return
        with tempfile.TemporaryDirectory() as tmp:
            payload = await asyncio.to_thread(build, folder or Path(tmp), set(cantons.split(",")), municipalities, box)
        body = await asyncio.to_thread(addresses.json_body, payload)
        await addresses.publish(db, "gwr", row, body, len(payload["rows"]), now, note)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", type=Path)
    asyncio.run(run(parser.parse_args().folder, force=True))
