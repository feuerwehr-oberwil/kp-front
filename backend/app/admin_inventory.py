"""Admin CLI for the «Geräte» lists — which tool lies where on which vehicle, as code.

One folder per station: a ``<vehicle>.json`` per vehicle (``vehicle-inventory/1``,
app/services/vehicle_inventory) and its photos beside it as ``<vehicle>-<photo id>.<webp|jpg|png>``.
They become the reference datasets ``inventory:<vehicle>`` and ``inventory:<vehicle>:<photo id>``,
the same ones /admin › Fahrzeugfotos writes.

Run from ``backend/`` via ``uv run python -m app.admin_inventory <cmd>``:

    validate <folder>    check every list and that its photos are there (no DB)
    load <folder>        write them into the store (DB + storage)
    push <folder>        upload them to a RUNNING deployment via its API (remote-safe)
    push <folder> --dry-run    authenticate + list what would change, upload nothing

⚠️ A stored photo is skipped, never replaced: devices keep it under its id for good. A new picture
needs a new id in the list. A vehicle that is not in the folder stays as it is.

⚠️ A list is replaced as a whole: frames and points drawn on /admin › Fahrzeugfotos since the folder
was made are lost. Load a folder to set a vehicle up, then keep it on the page.
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path
from typing import NamedTuple

from PIL import Image
from sqlalchemy import select

from .admin_checklists import _upsert
from .admin_cli import add_push_args, admin_client, fail, require_push_target
from .database import async_session_maker
from .image_safety import JPEG_FORMATS, within_limits
from .models import ReferenceDataset
from .services.vehicle_inventory import inventory_problem

KIND = "inventory"
PHOTO_TYPES = {".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png"}
PHOTO_FORMATS = {".webp": ("WEBP",), ".jpg": JPEG_FORMATS, ".png": ("PNG",)}


class Upload(NamedTuple):
    id: str
    title: str
    data: bytes
    content_type: str
    suffix: str
    photo: bool


def _is_picture(path: Path, width: int, height: int) -> bool:
    """The file decodes to its end, is what its name says and has the size the list names."""
    try:
        with Image.open(path) as im:
            im.load()
            return im.format in PHOTO_FORMATS[path.suffix] and im.size == (width, height)
    except OSError:
        return False


def read_folder(folder: Path) -> list[Upload]:
    """Every dataset of the folder, a vehicle's photos before its list: a list must never point at
    a photo that is not stored yet."""
    out: list[Upload] = []
    for path in sorted(folder.glob("*.json")):
        raw = path.read_bytes()
        try:
            doc = json.loads(raw)
        except ValueError as e:
            fail(f"ERROR: {path} is not valid JSON: {e}")
        if problem := inventory_problem(doc):
            fail(f"ERROR: {path}: {problem}")
        vehicle = doc["id"]
        if vehicle != path.stem:
            fail(f"ERROR: {path}: the list's id {vehicle!r} is not the file name.")
        for side in doc["sides"]:
            files = [f for ext in PHOTO_TYPES if (f := folder / f"{vehicle}-{side['id']}{ext}").is_file()]
            if len(files) != 1:
                fail(
                    f"ERROR: {path}: photo {side['id']!r} needs exactly one file {vehicle}-{side['id']}.<webp|jpg|png>"
                )
            ext, photo = files[0].suffix, files[0].read_bytes()
            # before anything is stored: a wrong picture could not be replaced under its id
            if not within_limits(files[0]) or not _is_picture(files[0], side["w"], side["h"]):
                fail(f"ERROR: {files[0]} is not a readable {ext} of {side['w']} × {side['h']} px, as the list says.")
            title = f"{doc['label']} – {side['label']}"
            out.append(Upload(f"{KIND}:{vehicle}:{side['id']}", title, photo, PHOTO_TYPES[ext], ext, True))
        out.append(Upload(f"{KIND}:{vehicle}", doc["label"], raw, "application/json", ".json", False))
    if not out:
        fail(f"ERROR: {folder} holds no vehicle list (*.json).")
    return out


def _to_write(uploads: list[Upload], stored: set[str]) -> list[Upload]:
    return [u for u in uploads if not (u.photo and u.id in stored)]


async def _load(uploads: list[Upload]) -> int:
    async with async_session_maker() as db:
        stored = set((await db.execute(select(ReferenceDataset.id).where(ReferenceDataset.kind == KIND))).scalars())
        todo = _to_write(uploads, stored)
        for u in todo:
            suffix = f"-{u.id.replace(':', '_')}{u.suffix}"
            await _upsert(db, u.id, KIND, u.title, None, u.data, u.content_type, "reference", suffix)
        await db.commit()
    return len(todo)


def _push(uploads: list[Upload], base: str, admin_secret: str, dry_run: bool) -> int:
    with admin_client(base.rstrip("/"), admin_secret, timeout=120.0) as c:
        listed = c.get("/api/reference")
        if listed.status_code != 200:
            fail(f"ERROR: cannot list the deployment's datasets ({listed.status_code}): {listed.text[:200]}")
        todo = _to_write(uploads, {d["id"] for d in listed.json()})
        for u in todo:
            if not dry_run:
                file = (f"{u.id.replace(':', '_')}{u.suffix}", u.data, u.content_type)
                r = c.put(f"/api/reference/{u.id}", files={"file": file}, data={"title": u.title})
                if r.status_code != 200:
                    fail(f"ERROR: upload {u.id} failed ({r.status_code}): {r.text[:200]}")
            print(f"  ↑ {u.id}  {u.title}")
    return len(todo)


async def _amain(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m app.admin_inventory",
        description="Load the vehicles' tool lists and photos («Geräte») into a deployment.",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)
    sub.add_parser("validate", help="check every list and its photos (no DB)").add_argument("folder", type=Path)
    sub.add_parser("load", help="write them into the store (DB + storage)").add_argument("folder", type=Path)
    p_push = sub.add_parser("push", help="upload them to a RUNNING deployment via its API")
    p_push.add_argument("folder", type=Path)
    add_push_args(p_push, dry_run_help="authenticate + list what would change, upload nothing")
    args = parser.parse_args(argv)

    uploads = read_folder(args.folder)
    lists = sum(not u.photo for u in uploads)
    found = f"{lists} vehicle list(s), {len(uploads) - lists} photo(s)"
    if args.cmd == "validate":
        print(f"OK (valid): {found}. Nothing written.")
        return 0
    if args.cmd == "load":
        n = await _load(uploads)
    else:
        require_push_target(args)
        n = _push(uploads, args.base, args.admin_secret, args.dry_run)
        if args.dry_run:
            print(f"OK (dry-run): {found}, would write {n} of {len(uploads)}. Nothing written.")
            return 0
    print(f"OK: {found}, wrote {n}, {len(uploads) - n} photo(s) already stored.")
    return 0


def main() -> None:
    sys.exit(asyncio.run(_amain(sys.argv[1:])))


if __name__ == "__main__":
    main()
