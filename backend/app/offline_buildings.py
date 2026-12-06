"""Weekly station GWR and BFE slice. Run with --folder to reuse downloaded canton and plant archives."""

import argparse
import asyncio
import csv
import io
import tempfile
import zipfile
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

from . import offline_addresses as addresses
from .building_facts import MAX_DISTANCE_M, decode_gwr, decode_plant
from .database import async_session_maker
from .deployment_config import read_config
from .models import ReferenceDataset
from .swiss_projection import address_coordinates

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
    with z.open(name + ".csv") as stream, io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") as text:
        yield from csv.DictReader(text, delimiter=delimiter)


def buildings(path: Path, municipalities: set[str], box: addresses.Box | None) -> dict[str, dict]:
    """Join entrances and dwellings to the area's buildings; the online decoder owns every code."""
    result: dict[str, dict] = {}
    with zipfile.ZipFile(path) as archive:
        entrances: dict[str, list] = {}
        for row in table(archive, "eingang_entree_entrata"):
            if not row["DKODE"] or not row["DKODN"]:
                continue
            lat, lng = address_coordinates(float(row["DKODE"]), float(row["DKODN"]))
            if box and not (box[0] <= lat <= box[2] and box[1] <= lng <= box[3]):
                continue
            street = f"{row['STRNAME']} {row['DEINR']}".strip()
            entrances.setdefault(row["EGID"], []).append(
                [round(lat, 7), round(lng, 7), street, f"{row['DPLZ4']} {row['DPLZNAME']}".strip()]
            )
        attrs: dict[str, dict[str, Any]] = {}
        for row in table(archive, "gebaeude_batiment_edificio"):
            if row["EGID"] in entrances and (not municipalities or row["GGDENR"] in municipalities):
                attrs[row["EGID"]] = {k.lower(): v for k, v in row.items()}
        for row in table(archive, "wohnung_logement_abitazione"):
            if (building := attrs.get(row["EGID"])) is not None:
                for field in ("WSTWK", "WSTAT", "WMEHRG", "WAZIM"):
                    building.setdefault(field.lower(), []).append(row[field])
        for egid, attributes in attrs.items():
            facts = decode_gwr(attributes)
            del facts["egid"]
            result[egid] = {"gwr": facts, "entrances": entrances[egid], "plants": []}
    return result


def add_plants(path: Path, rows: dict[str, dict]) -> date:
    """Exact EGID join; preserve the BFE labels for the device's current language."""
    with zipfile.ZipFile(path) as archive:
        labels = {r["Catalogue_id"]: r for r in table(archive, "SubCategoryCatalogue", ",")}
        for row in table(archive, "ElectricityProductionPlant", ","):
            if row["EGID"] not in rows:
                continue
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
    for canton in sorted(cantons):
        path = folder / f"{canton}.zip"
        if not path.exists():
            addresses.download(path, f"https://public.madd.bfs.admin.ch/{canton}.zip")
        rows.update(buildings(path, municipalities, box))
    path = folder / "plants.zip"
    if not path.exists():
        addresses.download(path, PLANTS)
    plants_at = add_plants(path, rows)
    # Oldest export among the imported buildings when cantons publish on different days.
    stand = min((b["gwr"]["stand"] for b in rows.values() if b["gwr"]["stand"]), default=datetime.now(UTC).date())
    return {"generatedAt": stand, "plantsAt": plants_at, "maxDistance": MAX_DISTANCE_M, "rows": rows}


async def run(folder: Path | None = None, *, force: bool = False) -> None:
    async with async_session_maker() as db:
        address_zip = folder / "addresses.zip" if folder else None
        await addresses.refresh(db, address_zip, force=force)
        addr = await db.get(ReferenceDataset, addresses.ID)
        if not addr or (await read_config(db)).map.buildingRegister is False:
            return
        row = await db.get(ReferenceDataset, "gwr")  # publish() locks, after the downloads
        now = datetime.now(UTC)
        if row and not force and now - row.updated_at.replace(tzinfo=UTC) < timedelta(days=7):
            return
        municipalities, box = await addresses.area(db)
        if not addr.source_note or (not municipalities and not box):
            await addresses.publish(
                db,
                "gwr",
                row,
                {"generatedAt": now.date(), "plantsAt": None, "maxDistance": MAX_DISTANCE_M, "rows": {}},
                0,
                now,
            )
            return
        with tempfile.TemporaryDirectory() as tmp:
            payload = await asyncio.to_thread(
                build, folder or Path(tmp), set(addr.source_note.split(",")), municipalities, box
            )
        await addresses.publish(db, "gwr", row, payload, len(payload["rows"]), now)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", type=Path)
    asyncio.run(run(parser.parse_args().folder, force=True))
