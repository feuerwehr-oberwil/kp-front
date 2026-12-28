"""``station`` – the one command for a station folder.

A station folder holds everything a station sets up, and a push sends only what changed:

    station.yaml          every setting, explained (app/station_file)
    layers/*.geojson      map layers · checklists/*.json (pictures: <id>.p<N>.png) · tafel/*.json
    vehicles/*.json       the tools of a vehicle (photos: <vehicle>.<photo>.jpg)
    branding/logo.png     logos and icons
    objects.yaml, plans/<object id>/<module>.pdf
    .station/             what the last pull fetched – commit it with the folder

    station pull          fetch the live station into the folder
    station check         is the folder itself valid – offline, for a CI
    station status        what is broken and what is open
    station diff          what a push would change
    station push          check, then send only the changes, in the right order
    station undo          take the last push back
    station secret list | set <name> | remove <name>

The live station wins: a setting or file that changed on BOTH sides since the last pull stops the
push and is named. What SharePoint, a snapshot store or the app itself delivers is not in the
folder. Logins, PINs, `.env` and the secret in a webhook address never are. Every command takes ``--json``.

Sign-in: ``KP_BASE_URL`` (remembered after the first pull) and ``KP_ADMIN_SECRET`` – the
deployment's Adminschlüssel, or better the agent's own key (Verwaltung › Verbindungen › Agenten).
"""

import argparse
import asyncio
import getpass
import hashlib
import json
import mimetypes
import os
import re
import sys
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
import yaml

from .board_templates import board_template_problem
from .checklist_templates import template_problem
from .config_guard import emptied_declared_sections
from .schemas import DeploymentConfigIn
from .services.vehicle_inventory import inventory_problem
from .station_file import (
    HIDDEN,
    StationFileError,
    changes,
    comparable,
    layer_files,
    masked,
    merge,
    parse,
    render,
    same_webhooks,
    unmasked,
)

STATE = ".station/state.json"
UNDO = ".station/undo"
#: Fields of an Einsatzobjekt a station maintains (PUT /api/objects/{id}).
OBJECT_FIELDS = ("name", "address", "lat", "lng", "source_note", "source_key", "filing_folder", "measures", "remarks")
BRANDING_SLOTS = ("logo", "reportLogo", "favicon", "iconPng192", "iconPng512")
_EXTENSIONS = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/svg+xml": ".svg",
    "image/x-icon": ".ico",
    "image/vnd.microsoft.icon": ".ico",
}
_PICTURE = r"\.(?:png|jpe?g|webp|svg|ico)"
#: file name → dataset id. A name that matches none of these is reported, never ignored.
_PATHS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^layers/([^/]+)\.geojson$"), r"geo:\1"),
    (re.compile(r"^checklists/([^/.]+)\.json$"), r"checklists:\1"),
    (re.compile(rf"^checklists/([^/.]+)\.p(\d+){_PICTURE}$"), r"checklists:\1:p\2"),
    (re.compile(r"^tafel/([^/.]+)\.json$"), r"tafel:\1"),
    (re.compile(r"^vehicles/([^/.]+)\.json$"), r"inventory:\1"),
    (re.compile(rf"^vehicles/([^/.]+)\.([^/.]+){_PICTURE}$"), r"inventory:\1:\2"),
    (re.compile(rf"^branding/({'|'.join(BRANDING_SLOTS)}){_PICTURE}$"), r"branding:\1"),
    (re.compile(r"^plans/([0-9a-f-]{36})/([^/]+)\.pdf$"), r"plan:\1:\2"),
)
_FOLDERS = ("layers", "checklists", "tafel", "vehicles", "branding", "plans")


class StationError(Exception):
    """The command stops here; the message says what to do."""


@dataclass
class Live:
    """What the station holds now."""

    document: dict[str, Any]
    version: str
    #: dataset id → {path, version}; only what the folder owns
    files: dict[str, dict[str, Any]]
    objects: dict[str, dict[str, Any]]
    #: objects whose position a person set in the Verwaltung
    placed: set[str]
    #: how many datasets come from somewhere else, per source («sharepoint»: 336)
    delivered: dict[str, int]
    credentials: list[dict[str, Any]]
    #: the real addresses behind the masked ones in ``document`` (station_file · masked)
    webhooks: list[str] = field(default_factory=list)
    #: dataset id → the connection that delivers it: a push never replaces such a file
    owned: dict[str, str] = field(default_factory=dict)
    #: sections the app keeps itself; a write replaces the whole document, so they go back as read
    kept: dict[str, Any] = field(default_factory=dict)


@dataclass
class Plan:
    """What a push would do. ``conflicts`` empty = it can run."""

    document: dict[str, Any]
    settings: list[str]
    objects: dict[str, dict[str, Any]]
    upload: dict[str, str]
    remove: dict[str, str]
    conflicts: list[str] = field(default_factory=list)
    #: ids both sides changed, by the side that would lose
    conflicted_files: set[str] = field(default_factory=set)
    emptied: list[str] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not (self.settings or self.objects or self.upload or self.remove)

    def as_json(self) -> dict[str, Any]:
        return {
            "settings": self.settings,
            "objects": sorted(self.objects),
            "upload": sorted(self.upload.values()),
            "remove": sorted(self.remove.values()),
            "conflicts": self.conflicts,
            "emptied": self.emptied,
        }


# --- the folder -------------------------------------------------------------------------


def dataset_path(dataset: dict[str, Any]) -> str | None:
    """Where a dataset lies in the folder; None for a kind the folder does not hold."""
    kind, _, rest = str(dataset["id"]).partition(":")
    name, _, part = rest.partition(":")
    suffix = _EXTENSIONS.get(dataset.get("content_type") or "") or mimetypes.guess_extension(
        dataset.get("content_type") or ""
    )
    path = {
        "geo": f"layers/{rest}.geojson",
        "tafel": f"tafel/{rest}.json",
        "checklists": f"checklists/{name}.{part}{suffix}" if part else f"checklists/{name}.json",
        "inventory": f"vehicles/{name}.{part}{suffix}" if part else f"vehicles/{name}.json",
        "plan": f"plans/{name}/{part}.pdf",
    }.get(kind)
    return path if path and dataset_id(path) == dataset["id"] else None


def dataset_id(path: str) -> str | None:
    for pattern, target in _PATHS:
        if match := pattern.match(path):
            return match.expand(target)
    return None


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def local_files(folder: Path) -> dict[str, str]:
    """dataset id → path of every file in the folder. Raises on a name the station cannot take."""
    out: dict[str, str] = {}
    problems: list[str] = []
    for top in _FOLDERS:
        for file in sorted((folder / top).rglob("*")):
            path = file.relative_to(folder).as_posix()
            if not file.is_file() or file.name.startswith(".") or file.suffix == ".md":
                continue
            found = dataset_id(path)
            if found is None:
                problems.append(f"{path}: not a name the station knows (see `station --help`)")
            elif found in out:
                problems.append(f"{path}: the same thing as {out[found]}")
            else:
                out[found] = path
    if problems:
        raise StationError("\n".join(problems))
    return out


def read_state(folder: Path) -> dict[str, Any]:
    """What the last pull fetched. A folder without one is compared with an EMPTY station, so a
    first push fills an empty station and stops at everything another one already holds."""
    try:
        state = json.loads((folder / STATE).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"base": None, "document": empty_document(), "files": {}, "objects": {}}
    except ValueError as e:
        raise StationError(f"{STATE} is damaged ({e}). Restore it from git, or run `station pull --theirs`.") from e
    # a build with new settings must not read them as «removed in the folder»
    return {**state, "document": masked(comparable(_normal(state["document"])))}


def _normal(document: dict[str, Any]) -> dict[str, Any]:
    return DeploymentConfigIn.model_validate(document, context={"stored": True}).model_dump(mode="json")


def empty_document() -> dict[str, Any]:
    return comparable(DeploymentConfigIn().model_dump(mode="json"))


def _write(path: Path, data: bytes | str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data.encode() if isinstance(data, str) else data)


def read_settings(folder: Path) -> dict[str, Any]:
    try:
        text = (folder / "station.yaml").read_text(encoding="utf-8")
    except FileNotFoundError as e:
        raise StationError(f"no station.yaml in {folder}. `station pull` creates it.") from e
    try:
        return parse(text)
    except StationFileError as e:
        raise StationError("station.yaml:\n" + "\n".join(f"  {line}" for line in str(e).split("\n"))) from e


def read_objects(folder: Path) -> dict[str, dict[str, Any]]:
    file = folder / "objects.yaml"
    if not file.exists():
        return {}
    try:
        rows = yaml.safe_load(file.read_text(encoding="utf-8")) or []
    except yaml.YAMLError as e:
        raise StationError(f"objects.yaml is not valid YAML: {e}") from e
    out: dict[str, dict[str, Any]] = {}
    for i, row in enumerate(rows if isinstance(rows, list) else [None], 1):
        if not isinstance(row, dict) or not row.get("id") or not row.get("name"):
            raise StationError(f"objects.yaml: entry {i} needs an id (a UUID) and a name")
        if unknown := set(row) - {"id", *OBJECT_FIELDS}:
            raise StationError(f"objects.yaml: {row['name']}: unknown {', '.join(sorted(unknown))}")
        if str(row["id"]) in out:
            raise StationError(f"objects.yaml: the id of {row['name']} is there twice")
        out[str(row["id"])] = {f: row.get(f) for f in OBJECT_FIELDS}
    return out


def _render_objects(objects: dict[str, dict[str, Any]]) -> str:
    rows = [
        {"id": oid, **{f: v for f, v in o.items() if v is not None}}
        for oid, o in sorted(objects.items(), key=lambda i: str(i[1]["name"]))
    ]
    head = (
        "# Objects of this station. Their plans lie in plans/<id>/<module>.pdf. A new one needs its own UUID as id.\n"
    )
    return head + yaml.safe_dump(rows, allow_unicode=True, sort_keys=False, width=100_000)


# --- the station ------------------------------------------------------------------------


def _answer(response: httpx.Response, what: str) -> Any:
    if response.is_success:
        return response.json() if response.content else None
    try:
        detail = response.json().get("detail")
    except ValueError:
        detail = response.text[:200]
    if response.status_code == 409 and "geändert" in str(detail):
        raise StationError(f"{what}: somebody changed the station just now. Run the command again.")
    raise StationError(f"{what} failed ({response.status_code}): {detail}")


async def read_live(client: httpx.AsyncClient) -> Live:
    config = _answer(await client.get("/api/config"), "Reading the settings")
    if config.get("partial"):
        raise StationError("The station did not accept the sign-in.")
    datasets = _answer(await client.get("/api/reference"), "Reading the files")
    listed = _answer(await client.get("/api/objects"), "Reading the objects")
    credentials = _answer(await client.get("/api/integrations/credentials"), "Reading the connections")

    files: dict[str, dict[str, Any]] = {}
    delivered: dict[str, int] = {}
    owned: dict[str, str] = {}
    objects: dict[str, dict[str, Any]] = {}
    placed: set[str] = set()
    for o in listed:
        own = all(p["source_type"] == "uploaded" for p in o["plans"])
        if own:
            objects[o["id"]] = {f: o.get(f) for f in OBJECT_FIELDS}
            if o.get("position_source") == "station":
                placed.add(o["id"])
        datasets += o["plans"]
    for d in datasets:
        path = dataset_path(d)
        if d["source_type"] != "uploaded":
            delivered[d["source_type"]] = delivered.get(d["source_type"], 0) + 1
            owned[d["id"]] = d["source_type"]
        elif path:
            files[d["id"]] = {"path": path, "version": d["current_version"], "url": f"/api/reference/{quote(d['id'])}"}
    for slot, url in ((config.get("identity") or {}).get("assets") or {}).items():
        # only an uploaded picture; a station may also name an address of its own
        if url and url.startswith("/api/branding/file/"):
            suffix = Path(url).suffix or ".png"
            files[f"branding:{slot}"] = {"path": f"branding/{slot}{suffix}", "version": url, "url": url}
    return Live(
        masked(comparable(_normal(config))),
        config["version"],
        files,
        objects,
        placed,
        delivered,
        credentials,
        (config.get("alarms") or {}).get("webhooks") or [],
        owned,
        {k: config[k] for k in HIDDEN if k in config},
    )


async def _bytes(client: httpx.AsyncClient, entry: dict[str, Any]) -> bytes:
    response = await client.get(entry["url"])
    if not response.is_success:
        raise StationError(f"Reading {entry['path']} failed ({response.status_code})")
    return response.content


def connection_notes(live: Live) -> dict[str, list[str]]:
    """The comment lines under «Verbindungen»: which keys are set, and who delivers what."""
    groups: dict[str, list[str]] = {}
    for c in live.credentials:
        state = {"env": "set in .env", "stored": "set", "unreadable": "UNREADABLE"}.get(c["source"], "not set")
        groups.setdefault(state, []).append(c["name"])
    lines = ["Keys and passwords are never in this file. `station secret set <name>` asks for one.", ""]
    for state in ("set", "set in .env", "UNREADABLE", "not set"):
        if names := groups.get(state):
            lines.append(f"{state}: {', '.join(names)}")
    for source, count in sorted(live.delivered.items()):
        lines.append(f"{count} files come from {source}: they are not in this folder.")
    return {"Verbindungen": lines}


# --- comparing --------------------------------------------------------------------------


async def compare(client: httpx.AsyncClient, folder: Path, state: dict[str, Any], live: Live) -> Plan:
    """What the folder changed since the last pull, laid over what the station holds now."""
    ours = same_webhooks(read_settings(folder), state["document"], live.document)
    document, clashes = merge(state["document"], ours, live.document)
    plan = Plan(document, changes(live.document, document), {}, {}, {}, [f"station.yaml: {c}" for c in clashes])
    plan.emptied = emptied_declared_sections(live.document, document)

    mine = read_objects(folder)
    for oid, row in mine.items():
        was, now = state["objects"].get(oid, {}), live.objects.get(oid, {})
        merged, clashing = merge(was, row, now)
        plan.conflicts += [f"objects.yaml: {row['name']}: {c}" for c in clashing]
        moved = [f for f in ("lat", "lng") if merged.get(f) != now.get(f)]
        if moved and oid in live.placed:
            plan.conflicts.append(f"objects.yaml: {row['name']}: its position was set in the Verwaltung")
        if merged != now:
            plan.objects[oid] = merged
    if gone := [o["name"] for oid, o in state["objects"].items() if oid not in mine and oid in live.objects]:
        plan.conflicts.append(f"objects.yaml: a push cannot remove an object ({', '.join(gone[:5])})")

    local = local_files(folder)
    for found, path in local.items():
        digest = _digest((folder / path).read_bytes())
        had, has = state["files"].get(found), live.files.get(found)
        if had and digest == had["sha256"]:
            continue  # untouched here; a newer one on the station is the next pull's job
        if has and (had is None or has["version"] != had["version"]):
            if _digest(await _bytes(client, has)) == digest:
                continue  # both sides hold the same file
            plan.conflicts.append(f"{path}: also changed on the station")
            plan.conflicted_files.add(found)
        elif has is None and had:
            plan.conflicts.append(f"{path}: removed on the station, changed here")
            plan.conflicted_files.add(found)
        plan.upload[found] = path
    for found, was in state["files"].items():
        if found in local or found not in live.files:
            continue
        if live.files[found]["version"] != was["version"]:
            plan.conflicts.append(f"{was['path']}: removed here, changed on the station")
            plan.conflicted_files.add(found)
        plan.remove[found] = was["path"]
    return plan


def check_files(folder: Path, plan: Plan, live: Live) -> list[str]:
    """Everything the server would refuse, before the first byte is sent."""
    problems: list[str] = []
    try:
        unmasked(plan.document, live.webhooks)
    except StationFileError as e:
        problems.append(f"station.yaml: {e}")
    objects = {**live.objects, **plan.objects}
    for found, path in plan.upload.items():
        if source := live.owned.get(found):
            problems.append(f"{path}: {source} delivers this file. Change it there.")
        elif found.startswith("plan:") and found.split(":")[1] not in objects:
            problems.append(f"{path}: its object is not in objects.yaml")
        elif found.startswith("inventory:") and found.count(":") == 2 and found in live.files:
            problems.append(f"{path}: devices keep a photo for good – save the new one under a new name")
        elif problem := _content_problem(found, path, (folder / path).read_bytes()):
            problems.append(f"{path}: {problem}")
    have = set(live.files) - set(plan.remove) | set(plan.upload)
    live_layers = layer_files(live.document)
    for path in sorted(layer_files(plan.document)):
        if dataset_id(path) not in have and path not in live_layers:
            problems.append(f"station.yaml: a layer needs {path}, which is not there")
    for found, path in plan.remove.items():
        if (
            found.startswith("inventory:")
            and found.count(":") == 2
            and f"inventory:{found.split(':')[1]}" not in plan.remove
        ):
            problems.append(f"{path}: a photo goes only together with its vehicle")
        if found.startswith("plan:"):
            problems.append(f"{path}: a push cannot remove a plan. Devices keep it for running Einsätze.")
        if path in layer_files(plan.document):
            problems.append(f"{path}: a layer in station.yaml still needs it")
    return problems


def _content_problem(found: str, path: str, data: bytes) -> str | None:
    """What is wrong with one file on its own – the rules the upload API has."""
    if not path.endswith((".json", ".geojson")):
        return "not a PDF" if found.startswith("plan:") and not data.startswith(b"%PDF") else None
    try:
        content = json.loads(data)
    except ValueError as e:
        return f"not valid JSON ({e})"
    kind, _, name = found.partition(":")
    if kind == "geo":
        return _geojson_problem(content)
    check = {"checklists": template_problem, "tafel": board_template_problem}.get(kind, inventory_problem)
    if problem := check(content):
        return problem
    return None if content.get("id") == name else f"its id is «{content.get('id')}», the file name says «{name}»"


def check_folder(folder: Path) -> list[str]:
    """Everything that can be wrong with the folder itself – no station and no key needed, for a CI."""
    try:
        document, files = read_settings(folder), local_files(folder)
        read_objects(folder)
    except StationError as e:
        return str(e).split("\n")
    problems = [
        f"{path}: {problem}"
        for found, path in files.items()
        if (problem := _content_problem(found, path, (folder / path).read_bytes()))
    ]
    have = set(files.values())
    return problems + [f"station.yaml: a layer needs {p}, which is not there" for p in layer_files(document) - have]


def _geojson_problem(content: Any) -> str | None:
    if not isinstance(content, dict) or content.get("type") != "FeatureCollection":
        return "not a GeoJSON FeatureCollection"
    features = content.get("features")
    if not isinstance(features, list):
        return "its features are not a list"
    for feature in features:
        geometry = feature.get("geometry") if isinstance(feature, dict) else feature
        if not isinstance(feature, dict) or not isinstance(geometry, dict | None):
            return "a feature is not a GeoJSON Feature"
        point = (geometry or {}).get("coordinates")
        while isinstance(point, list) and point and isinstance(point[0], list):
            point = point[0]
        if isinstance(point, list) and len(point) >= 2:
            if not all(isinstance(n, int | float) for n in point[:2]):
                return "a coordinate is not a number"
            if abs(point[0]) > 180 or abs(point[1]) > 90:
                return "coordinates are not WGS84 [lng, lat] (they look like LV95)"
            return None
    return None


# --- commands ---------------------------------------------------------------------------


async def pull(client: httpx.AsyncClient, folder: Path, base: str, *, theirs: bool = False) -> dict[str, Any]:
    """Fetch the station. Changes made in the folder and not pushed yet stay, unless ``theirs``."""
    state, live = read_state(folder), await read_live(client)
    document, objects, kept = live.document, dict(live.objects), set[str]()
    first = not (folder / "station.yaml").exists()
    if not first and not theirs:
        plan = await compare(client, folder, state, live)
        if plan.conflicts:
            raise StationError(
                "Changed on both sides since the last pull:\n"
                + "\n".join(f"  {c}" for c in plan.conflicts)
                + "\n`station pull --theirs` takes the station's side, `station push --mine` the folder's."
            )
        document, kept = plan.document, set(plan.upload) | set(plan.remove)
        objects.update(plan.objects)

    fetched = 0
    files: dict[str, dict[str, Any]] = {}
    local = {} if first and not (folder / STATE).exists() else local_files(folder)
    for found, entry in live.files.items():
        was = state["files"].get(found)
        here = folder / entry["path"]
        if found in kept and was:
            files[found] = was
            continue
        if (
            was
            and was["version"] == entry["version"]
            and here.is_file()
            and _digest(here.read_bytes()) == was["sha256"]
        ):
            files[found] = was
            continue
        data = await _bytes(client, entry)
        if found in local and local[found] != entry["path"]:
            (folder / local[found]).unlink()  # the picture came back in another format
        _write(here, data)
        fetched += 1
        files[found] = {"path": entry["path"], "version": entry["version"], "sha256": _digest(data)}
    for found, path in local.items():
        if found not in live.files and (theirs or found in state["files"]) and found not in kept:
            (folder / path).unlink()

    _write(folder / "station.yaml", render(document, notes=connection_notes(live), webhooks=live.webhooks))
    if objects:
        _write(folder / "objects.yaml", _render_objects(objects))
    else:
        (folder / "objects.yaml").unlink(missing_ok=True)
    state = {"base": base, "document": live.document, "files": files, "objects": live.objects}
    _write(folder / STATE, json.dumps(state, ensure_ascii=False, indent=1, sort_keys=True) + "\n")
    schema = json.dumps(DeploymentConfigIn.model_json_schema(), ensure_ascii=False, indent=1)
    _write(folder / ".station/schema.json", schema + "\n")
    _write(folder / ".station/.gitignore", "undo/\n")
    return {"files": len(files), "fetched": fetched, "delivered": live.delivered, "unpushed": sorted(kept)}


async def diff(client: httpx.AsyncClient, folder: Path) -> tuple[Plan, list[str]]:
    live = await read_live(client)
    plan = await compare(client, folder, read_state(folder), live)
    return plan, check_files(folder, plan, live)


async def push(
    client: httpx.AsyncClient,
    folder: Path,
    base: str,
    *,
    mine: bool = False,
    remove: bool = False,
    allow_empty: bool = False,
) -> Plan:
    """Send the folder's changes. Checks everything first; writes nothing when one check fails."""
    state, live = read_state(folder), await read_live(client)
    plan = await compare(client, folder, state, live)
    if mine and plan.conflicts:
        # the folder's side: compared with the station itself, every difference is ours
        placed = [c for c in plan.conflicts if "Verwaltung" in c or "cannot remove" in c]
        ours = same_webhooks(read_settings(folder), state["document"], live.document)
        plan.document = _overrides(state["document"], ours, live.document)
        plan.settings = changes(live.document, plan.document)
        plan.emptied = emptied_declared_sections(live.document, plan.document)
        for oid, row in read_objects(folder).items():
            if row != live.objects.get(oid):
                plan.objects[oid] = row
        plan.conflicts = placed
    if plan.conflicts:
        raise StationError(
            "Changed on both sides since the last pull – nothing was sent:\n"
            + "\n".join(f"  {c}" for c in plan.conflicts)
            + "\n`station pull --theirs` takes the station's side, `station push --mine` the folder's."
        )
    if problems := check_files(folder, plan, live):
        raise StationError("Nothing was sent:\n" + "\n".join(f"  {p}" for p in problems))
    if plan.remove and not remove:
        raise StationError(
            "Files are gone from the folder. `station push --remove` deletes them on the station too:\n"
            + "\n".join(f"  {p}" for p in sorted(plan.remove.values()))
        )
    if plan.emptied and not allow_empty:
        raise StationError(
            "This would empty settings the station uses. If you mean it: `station push --allow-empty`.\n"
            + "\n".join(f"  {e}" for e in plan.emptied)
        )
    if plan.empty:
        return plan

    before = await _keep(client, folder, live, plan)
    await _send(client, folder, live, plan)
    await pull(client, folder, base, theirs=True)
    after = read_state(folder)
    before["after"] = {"document": after["document"], "files": {f: after["files"].get(f) for f in before["files"]}}
    _write(folder / UNDO / "undo.json", json.dumps(before, ensure_ascii=False))
    return plan


def _overrides(base: dict[str, Any], ours: dict[str, Any], live: dict[str, Any]) -> dict[str, Any]:
    """``live`` with every setting the folder changed since ``base`` – also where the station
    changed it as well. What only the station changed stays the station's."""
    out = dict(live)
    for key in {**live, **ours}:
        was, mine, now = base.get(key), ours.get(key), live.get(key)
        if mine == was:
            continue
        if isinstance(mine, dict) and isinstance(now, dict):
            out[key] = _overrides(was if isinstance(was, dict) else {}, mine, now)
        else:
            out[key] = mine
    return out


async def _keep(client: httpx.AsyncClient, folder: Path, live: Live, plan: Plan) -> dict[str, Any]:
    """Store what this push replaces, for ``undo``."""
    kept: dict[str, Any] = {}
    for found, path in {**plan.upload, **plan.remove}.items():
        entry = live.files.get(found)
        if entry:
            name = hashlib.sha256(found.encode()).hexdigest()[:16]
            _write(folder / UNDO / name, await _bytes(client, entry))
            kept[found] = {"path": path, "data": name}
        else:
            kept[found] = {"path": path, "data": None}
    objects = {oid: live.objects.get(oid) for oid in plan.objects}
    return {"document": live.document, "webhooks": live.webhooks, "files": kept, "objects": objects}


async def _send(client: httpx.AsyncClient, folder: Path, live: Live, plan: Plan) -> None:
    """Objects before their plans, files before the settings that name them, deletions after.
    Logos last: they rewrite the settings document, and its version with it."""
    for oid, row in plan.objects.items():
        _answer(await client.put(f"/api/objects/{oid}", json=row), f"Object {row['name']}")
    logos = {f: p for f, p in plan.upload.items() if f.startswith("branding:")}
    for found, path in plan.upload.items():
        if found not in logos:
            await _upload(client, found, path, (folder / path).read_bytes(), plan.document)
    if plan.settings:
        _answer(
            await client.put(
                "/api/config",
                json={**unmasked(plan.document, live.webhooks), **live.kept},
                headers={"If-Match": live.version},
                params={"force": "true"} if plan.emptied else {},
            ),
            "Settings",
        )
    await _remove(client, plan.remove)
    for found, path in logos.items():
        await _upload(client, found, path, (folder / path).read_bytes(), plan.document)


async def _upload(client: httpx.AsyncClient, found: str, path: str, data: bytes, document: dict[str, Any]) -> None:
    kind = mimetypes.guess_type(path)[0] or "application/octet-stream"
    if path.endswith(".geojson"):
        kind = "application/geo+json"
    file = {"file": (Path(path).name, data, kind)}
    if found.startswith("branding:"):
        _answer(await client.post(f"/api/branding/{found.split(':')[1]}", files=file), path)
    elif found.startswith("plan:"):
        _, oid, module = found.split(":", 2)
        url = f"/api/objects/{oid}/plans/{quote(module)}"
        _answer(await client.put(url, files=file, data={"sha256": _digest(data)}), path)
    else:
        title = _title(found, data, document)
        _answer(
            await client.put(f"/api/reference/{quote(found)}", files=file, data={"title": title} if title else {}), path
        )


def _title(found: str, data: bytes, document: dict[str, Any]) -> str | None:
    if found.startswith("geo:"):
        address = f"/api/reference/{found}"
        return next((la.get("label") for la in document["referenceLayers"] if la.get("geojson") == address), None)
    if found.startswith(("checklists:", "tafel:")) and found.count(":") == 1:
        title = json.loads(data).get("title")
        return title.get("de") if isinstance(title, dict) else title
    return None


async def _remove(client: httpx.AsyncClient, gone: Iterable[str]) -> None:
    for found in gone:
        kind, _, rest = found.partition(":")
        if kind == "branding":
            _answer(await client.delete(f"/api/branding/{rest}"), found)
        elif kind == "inventory":
            if ":" not in rest:  # takes its photos along
                _answer(await client.delete(f"/api/reference/inventory/{rest}"), found)
        else:
            _answer(await client.delete(f"/api/reference/{quote(found)}"), found)


async def undo(client: httpx.AsyncClient, folder: Path, base: str) -> list[str]:
    """Take the last push back. What somebody changed on the station since then stays, and is named."""
    try:
        kept = json.loads((folder / UNDO / "undo.json").read_text(encoding="utf-8"))
    except FileNotFoundError as e:
        raise StationError("There is no push to take back from this folder.") from e
    live = await read_live(client)
    live.webhooks += kept.get("webhooks") or []  # one the push removed comes back whole
    after = kept["after"]
    document, clashes = merge(after["document"], kept["document"], live.document)
    left = [f"station.yaml: {c}" for c in clashes]
    plan = Plan(document, changes(live.document, document), {}, {}, {})
    plan.emptied = emptied_declared_sections(live.document, document)
    restore: dict[str, bytes] = {}
    for found, entry in kept["files"].items():
        now, sent = live.files.get(found), after["files"].get(found)
        if (now or {}).get("version") != (sent or {}).get("version"):
            left.append(f"{entry['path']}: changed on the station since")
        elif entry["data"]:
            restore[found] = (folder / UNDO / entry["data"]).read_bytes()
        elif now and not found.startswith("plan:"):
            plan.remove[found] = entry["path"]
        elif now:
            left.append(f"{entry['path']}: a plan stays, devices may hold it")
    for oid, row in kept["objects"].items():
        if row:
            plan.objects[oid] = row
        else:
            left.append(f"objects.yaml: the new object {oid} stays")
    for found, data in restore.items():
        _write(folder / kept["files"][found]["path"], data)
        plan.upload[found] = kept["files"][found]["path"]
    await _send(client, folder, live, plan)
    await pull(client, folder, base, theirs=True)
    (folder / UNDO / "undo.json").unlink()
    return left


async def status(client: httpx.AsyncClient) -> dict[str, Any]:
    """What needs a person and which setup steps are open (GET /api/system)."""
    system = _answer(await client.get("/api/system"), "Reading the status")
    setup = system.get("setup") or {}
    done = set(setup.get("acknowledged") or [])
    return {
        "attention": system.get("attention"),
        "open": [r["id"] for r in setup.get("rows") or [] if not r["done"] and r["id"] not in done],
        "version": (system.get("version") or {}).get("release"),
        "connectors": system.get("connectors"),
    }


# --- command line -----------------------------------------------------------------------


def _print_plan(plan: Plan, problems: list[str]) -> None:
    for title, rows in (
        ("Settings", plan.settings),
        ("Objects", [str(o["name"]) for o in plan.objects.values()]),
        ("Upload", sorted(plan.upload.values())),
        ("Remove", sorted(plan.remove.values())),
        ("Changed on both sides", plan.conflicts),
        ("Cannot be sent", problems),
    ):
        if rows:
            print(f"{title}:")
            print("\n".join(f"  {row}" for row in rows))
    if plan.empty and not plan.conflicts and not problems:
        print("Nothing to send: the folder changed nothing since the last pull.")


def _print_status(found: dict[str, Any]) -> None:
    items = found["attention"]
    if items is None:
        print("The station could not say what needs attention.")
    for item in items or []:
        name = item.get("connector") or item["area"]
        print(f"! {name}: {item.get('error') or item['area']} (since {item.get('since') or 'unknown'})")
    if items == []:
        print("Nothing needs attention.")
    if found["open"]:
        print(f"Setup steps still open: {', '.join(found['open'])}")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="station", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("-C", "--folder", type=Path, default=Path(), help="the station folder (default: here)")
    common.add_argument("--base", default=os.environ.get("KP_BASE_URL"), help="address of the station (KP_BASE_URL)")
    common.add_argument("--json", action="store_true", help="answer as JSON")
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("pull", parents=[common], help="fetch the live station into the folder")
    p.add_argument("--theirs", action="store_true", help="drop the folder's own changes")
    sub.add_parser("check", parents=[common], help="is the folder itself valid (offline)")
    sub.add_parser("status", parents=[common], help="what is broken and what is open")
    sub.add_parser("diff", parents=[common], help="what a push would change")
    p = sub.add_parser("push", parents=[common], help="send only what changed")
    p.add_argument("--mine", action="store_true", help="where both sides changed, take the folder's side")
    p.add_argument("--remove", action="store_true", help="delete on the station what is gone from the folder")
    p.add_argument("--allow-empty", action="store_true", help="allow the push to empty a setting in use")
    sub.add_parser("undo", parents=[common], help="take the last push back")
    p = sub.add_parser("secret", parents=[common], help="keys and passwords")
    p.add_argument("action", choices=("list", "set", "remove"))
    p.add_argument("name", nargs="?")
    return parser


async def _key_command(client: httpx.AsyncClient, args: argparse.Namespace) -> dict[str, Any]:
    """``station secret …``: answers which keys are set – name and state, never a value."""
    if args.action == "list":
        rows = _answer(await client.get("/api/integrations/credentials"), "Reading the connections")
        return {r["name"]: r["source"] for r in rows}
    if not args.name:
        raise StationError(f"`station secret {args.action}` needs a name. `station secret list` shows them.")
    url = f"/api/integrations/credentials/{quote(args.name)}"
    if args.action == "remove":
        done = _answer(await client.delete(url), args.name)
    else:
        # never an argument: the shell's history and the process list would keep it
        value = getpass.getpass(f"{args.name}: ") if sys.stdin.isatty() else sys.stdin.read().strip()
        if not value:
            raise StationError("No value given.")
        done = _answer(await client.put(url, json={"value": value}), args.name)
    return {done["name"]: done["source"]}


async def _run(args: argparse.Namespace) -> int:
    folder: Path = args.folder.resolve()
    if args.cmd == "check":
        problems = check_folder(folder)
        if args.json:
            print(json.dumps({"problems": problems}, ensure_ascii=False, indent=2))
        else:
            print("\n".join(problems) or "The folder is valid.")
        return 1 if problems else 0
    remembered = read_state(folder)["base"] if args.cmd != "pull" or (folder / STATE).exists() else None
    base = (args.base or remembered or "").rstrip("/")
    secret = os.environ.get("KP_ADMIN_SECRET")
    if not base or not secret:
        raise StationError("Set KP_BASE_URL and KP_ADMIN_SECRET (the station's address and a key for it).")
    async with httpx.AsyncClient(base_url=base, timeout=180.0) as client:
        _answer(await client.post("/api/admin/login", json={"secret": secret}), f"Sign-in to {base}")
        if args.cmd == "pull":
            result: dict[str, Any] = await pull(client, folder, base, theirs=args.theirs)
            if not args.json:
                print(f"Pulled {base}: station.yaml and {result['files']} files ({result['fetched']} new).")
                for source, count in sorted(result["delivered"].items()):
                    print(f"  {count} files come from {source} and stay there.")
        elif args.cmd == "status":
            result = await status(client)
            if not args.json:
                _print_status(result)
        elif args.cmd == "diff":
            plan, problems = await diff(client, folder)
            result = {**plan.as_json(), "problems": problems}
            if not args.json:
                _print_plan(plan, problems)
            if args.json:
                print(json.dumps(result, ensure_ascii=False, indent=2))
            return 1 if plan.conflicts or problems else 0
        elif args.cmd == "push":
            plan = await push(client, folder, base, mine=args.mine, remove=args.remove, allow_empty=args.allow_empty)
            result = plan.as_json()
            if not args.json:
                _print_plan(plan, [])
                if not plan.empty:
                    print(f"Sent to {base}. `station undo` takes it back.")
        elif args.cmd == "undo":
            left = await undo(client, folder, base)
            result = {"left": left}
            if not args.json:
                print("The last push is taken back.")
                print("\n".join(f"  stays: {row}" for row in left))
        else:
            result = await _key_command(client, args)
            if not args.json:
                print("\n".join(f"{name}: {state}" for name, state in result.items()))
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


def main() -> None:
    args = _parser().parse_args()
    try:
        sys.exit(asyncio.run(_run(args)))
    except StationError as e:
        if args.json:
            print(json.dumps({"error": str(e)}, ensure_ascii=False))
        else:
            print(e, file=sys.stderr)
        sys.exit(2)
    except httpx.HTTPError as e:
        print(f"The station does not answer: {e}", file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
