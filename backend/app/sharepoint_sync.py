"""The SharePoint pull: a scheduled poll that feeds the EXISTING importers.

**A transport, not a second importer.** Every byte this module fetches is handed to the write
path that already owns that kind of record — `plans.store_plan` for a Modul-PDF,
`admin_geodata.store_geojson` + `referenceLayers` for a layer, `admin_checklists._upsert` for a
template, and the workbook's own preview/apply planner for the Arbeitsmappe. Object identity goes
through `admin_objects.folder_identity` + `object_id_for_key` — a plans folder «Adresse - Name»
is split and keyed on the NAME exactly as the importer's manifests are — so a station that loads
its plans by hand today and points at SharePoint tomorrow UPDATES its Einsatzobjekte rather than
growing a second copy of every one of them.

**Loosely configured.** `sharepoint.sources` is a list of per-AREA entries, each with its own
site/library/folder (schemas · SharePointSource). A station whose Objektpläne live on the
Kommando site and whose Geodaten live in a different library configures two entries; a station
that only has the Arbeitsmappe configures one. Nothing requires a common root, and the per-area
naming conventions apply INSIDE whatever folder each entry names. Which Modul-Slot a plan PDF
belongs to is decided by the station's OWN `modules[].match` regexes, so a station renames
nothing; a source's `ignore` list names the sub-folders the walk skips, for the category folders
that live among the station data.

**What makes it safe.** Four rules, and each is a place this could have gone wrong:

* **A failed or partial listing never empties a populated area.** A walk is a complete
  statement of what a folder holds, so «it holds nothing» is actionable — and the action is to
  REFUSE the run and say so, exactly as `admin_config load` refuses a file that would empty a
  section. Every one of this project's config-clobbering incidents had this shape.
* **Deletions are soft.** A file gone from SharePoint is recorded as missing on the area's
  state row and its record is left alone. The likelier cause of a vanished file is somebody
  reorganising a folder than a decision that the crew should no longer have that plan.
* **The workbook keeps its confirmation.** The connector runs the same planner the admin
  preview runs and applies it ONLY when the plan refuses nothing and empties nothing. A
  workbook that would deactivate people or clear a config section is left for a human, and the
  area reports `needs_review` until one looks. Planning reloads and locks the config through
  apply, so the session's copy from before the download cannot overwrite a newer save.
* **Nothing is written anywhere else.** No write ever goes back to SharePoint — see
  app/sharepoint_graph.
* **An area fails alone and says so.** Each one runs inside its own savepoint: an importer that
  raises undoes that area's writes, reports `error` with the reason, and leaves the three that
  worked — and every area's report — committed (`_sync_one`).

**Change detection.** Graph's delta query is the gate: with a stored deltaLink an unchanged
folder costs one request and stops there. Anything else falls through to a full walk, whose
per-file eTags decide what is downloaded. Delta is deliberately not used to identify WHICH
file changed — Graph documents `parentReference.path` as absent from a delta response and says
to track items by id, while every convention here is read off a path. So delta answers «is
there anything to do» and the walk answers «what is there».

⚠️ Two rules keep that gate from hiding a failure. The cursor is stored only once the walk has
RETURNED — a cursor moved past files nobody listed makes the next poll report «unverändert» over
a change that will never be imported — and an area whose last run was anything but ok/unchanged
is never resumed from, so a refusal, a collision or a file that would not download is re-checked
rather than papered over one interval later by an empty change set.

⚠️ A blob deleted out from under us is not noticed by an eTag comparison (the eTag still
matches what we imported). The escape hatch is `POST /api/sharepoint/sync?full=true`, which
drops the tokens and the eTag memo and re-imports everything.
"""

from __future__ import annotations

import json
import logging
import re
import unicodedata
import uuid
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import httpx
from sqlalchemy import Text, cast, func, or_, select, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

# `_upsert` is the ONE checklist write path (dataset id, storage key, version bump). Private by
# name because admin_checklists is a CLI; this connector is its second legitimate caller, not a
# copy of it.
from . import plans
from . import sync_progress as progress
from .admin_checklists import _upsert as store_checklist_dataset
from .admin_geodata import GeodataManifestEntry, _first_coord, _to_reference_layers, store_geojson
from .admin_objects import FolderIdentity, folder_identity, objects_without_coordinates
from .config import settings
from .config_history import keep_previous
from .credentials import get as credential
from .credentials import load as load_credentials
from .deployment_config import config_row, read_config
from .geocode import locate_coordinates
from .models import Incident, ObjectSite, SharePointSyncState
from .plans import (
    ObjectGoneError,
    lock_object_plans,
    lock_object_rows,
    plan_max_bytes,
    store_plan,
    try_plan_maintenance,
)
from .schemas import SharePointArea, SharePointConfig, SharePointSource
from .sharepoint_graph import GraphAuthError, GraphClient, GraphDeltaExpiredError, GraphError, RemoteFile

logger = logging.getLogger(__name__)

AREAS: tuple[SharePointArea, ...] = ("plans", "geodata", "checklists", "workbook")

#: Fits `ReferenceDataset.module` (String(16)) and the module slugs the app draws tiles from.
#: ⚠️ Enforced HERE and not only by the column: the test database is SQLite, which does not
#: enforce a String(n) at all, so a 40-character filename would pass every local test and 500
#: on the station's Postgres.
_MODULE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$")
#: A checklist template id / geodata layer id: a plain slug, and never one carrying the ':'
#: that separates a dataset id's own segments.
_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$")
#: `<template>-p12.jpg` → the diagram for page 12 of that template.
_ASSET_RE = re.compile(r"^(?P<template>.+)-p(?P<page>\d{1,4})$")
_IMAGE_SUFFIXES = (".jpg", ".jpeg", ".png", ".webp", ".svg")

#: An object key out of a plans folder name. Long enough for «alterszentrum-sonnenhalde», short
#: enough that a stray file at the wrong level cannot mint an object with a paragraph for a name.
_MAX_OBJECT_KEY = 120

#: German folding, applied before the accents are stripped, so «Löschwasser» becomes
#: `loeschwasser` and not `loschwasser`. Everything else decomposes and loses its marks.
_FOLD = str.maketrans({"ä": "ae", "ö": "oe", "ü": "ue", "Ä": "ae", "Ö": "oe", "Ü": "ue", "ß": "ss"})


def _slugify(text: str) -> str:
    """A family module's captured sub-slot as the suffix its id is built from.

    Lower-cased, umlauts folded, every run of anything else collapsed to a single `-` — and a
    trailing number FUSES onto its word: «Modul 5 - Wasser 1.pdf» captures `Wasser 1` and the
    plan is stored under `modul5-wasser1`, not `modul5-wasser-1`. The fused spelling is the
    numbered-sibling convention everything downstream reads (navRail · moduleTileLabel and
    planGlyph split «wasser2» back into «Wasser 2» / WAS2; a hyphen there makes the two
    waterplans of a large object render as two identical tiles).

    ⚠️ ONLY for a capture. The filename itself is never slugified and compared: which module a
    PDF belongs to is decided by the station's own `modules[].match` regex (`_module_for`), and
    a second, differently-spelled parser beside that one is how the same sheet ends up under
    two ids with nothing reporting an error.
    """
    folded = unicodedata.normalize("NFC", text).lower().translate(_FOLD)
    bare = "".join(c for c in unicodedata.normalize("NFD", folded) if not unicodedata.combining(c))
    slug = re.sub(r"[^a-z0-9]+", "-", bare).strip("-")
    return re.sub(r"([a-z])-(\d+)$", r"\1\2", slug)


@dataclass(frozen=True)
class _ModuleRule:
    """One `modules[]` entry as the filename parser uses it — see schemas · ModuleConfig."""

    id: str
    match: re.Pattern[str]
    #: Generative: the `match`'s capture group becomes a sub-slot suffix, so one entry covers
    #: «Modul 5 - Wasser», «Modul 5 - PV» and every other Spezialplan the station scans.
    family: bool


async def _module_rules(db: AsyncSession) -> list[_ModuleRule]:
    """The station's own filename parsing rules, in config order.

    ⚠️ This is a READER of a contract that already exists, not a new one. `modules[].match` is
    documented as «a regex tested case-insensitively against a source PDF's filename stem — the
    first module whose match hits claims the file», it is what the private importer
    (`scripts/import_einsatzplaene.py`) has always used, and the shipped default set carries one
    per module. The pull evaluating anything else would be a second parser disagreeing with the
    first, which puts one sheet under two ids and reports nothing.

    Entries without a `match` are display-only and claim nothing. A regex a station has broken
    is dropped and named rather than taking the whole run down with it.
    """
    rules: list[_ModuleRule] = []
    for module in (await read_config(db)).modules:
        if not module.match:
            continue
        try:
            pattern = re.compile(module.match, re.IGNORECASE)
        except re.error as e:
            logger.warning("SharePoint plans: module %r has an unusable 'match' regex (%s) — ignored", module.id, e)
            continue
        rules.append(_ModuleRule(id=module.id, match=pattern, family=module.family))
    return rules


def _module_for(stem: str, rules: list[_ModuleRule]) -> str | None:
    """The Modul-Slot a PDF's filename stem belongs to, or None if no rule claims it.

    First hit wins, in config order. A `family` rule's capture group becomes the sub-slot —
    `modul5` + `Wasser 1` → `modul5-wasser-1` — and a family that matched without capturing
    anything («Modul 5.pdf») is its own bare slot.

    ⚠️ The generated id is NOT checked against the catalogue, deliberately. A family exists
    precisely so a station can scan a Spezialplan the config never enumerated, and the admin
    sheet derives a family's slots from the STORED plans for the same reason
    (src/admin/ObjectSheet · planSlots) — «a plan the page cannot show is a plan the crew opens
    and nobody can replace». Refusing `modul5-evak` here because no entry names it would drop
    25 of this station's real files on the floor.
    """
    for rule in rules:
        hit = rule.match.search(stem)
        if hit is None:
            continue
        captured = hit.group(1) if rule.family and hit.re.groups else None
        suffix = _slugify(captured) if captured else ""
        return f"{rule.id}-{suffix}" if suffix else rule.id
    return None


def _upload_max_bytes() -> int:
    """Cap for the non-PDF payloads (GeoJSON, templates, the workbook) — the SAME knob the
    upload path is held to (`MAX_UPLOAD_MB`). A file the admin UI could not have uploaded must
    not enter through the back door either, and a second knob would be a second thing to get
    wrong. Modul-PDFs use `plans.plan_max_bytes`, which is that same number."""
    return settings.max_upload_mb * 1024 * 1024


@dataclass
class AreaOutcome:
    """What one area's run did — the row the System card renders, and the state row's content."""

    area: str
    #: 'ok' | 'unchanged' | 'refused' | 'unreachable' | 'auth_failed' | 'error' | 'needs_review'
    status: str = "ok"
    detail: str | None = None
    imported: int = 0
    skipped: int = 0
    missing: list[str] = field(default_factory=list)
    #: How many files were skipped for each reason. Counted rather than only logged because the
    #: silent failure this connector is capable of («path one level too high»: 336 skips, status
    #: ok) is invisible until one of these reaches the card — see `_grade`.
    reasons: Counter[str] = field(default_factory=Counter)
    #: «<path> (33.7 MB)» for every Modul-PDF left in SharePoint because it is over the upload cap.
    #: Named, not only counted: the file never arrives until somebody shrinks it or raises
    #: `MAX_UPLOAD_MB`, and a count beside the unchanged files hid one for weeks (Mühlematt 22
    #: Modul 6, 33.7 MB, from 06.09. to 26.11.2026) – see `_grade`.
    oversize: list[str] = field(default_factory=list)
    #: (old object id, new object id) of every renamed folder this area re-keyed – the Einsätze
    #: that name the old id are re-pointed at the end of the run (`_repoint_einsaetze`). A failed
    #: area's outcome is a fresh one, so a re-key its savepoint rolled back is not re-pointed.
    rekeyed: list[tuple[uuid.UUID, uuid.UUID]] = field(default_factory=list)

    def skip(self, reason: str, count: int = 1) -> None:
        """Count files this run did not import, and WHY.

        ⚠️ Only for a skip that means something went wrong. A file whose eTag says it is already
        imported is skipped too, and counting a reason for it would make every quiet poll read
        like a problem.
        """
        self.skipped += count
        self.reasons[reason] += count

    @property
    def succeeded(self) -> bool:
        """Did this run leave the area in a state the operator can trust? `needs_review` counts
        as a completed run — the listing worked and the connector is waiting on a person."""
        return self.status in ("ok", "unchanged", "needs_review")


# --- configuration ----------------------------------------------------------------------


def sharepoint_credentials() -> tuple[str, str, str] | None:
    """`(tenant, client, secret)` if all three are set, else None — fail-closed like every
    other integration: half a credential stays off rather than failing per tick."""
    tenant = credential("sharepoint_tenant_id").strip()
    client = credential("sharepoint_client_id").strip()
    secret = credential("sharepoint_client_secret").strip()
    return (tenant, client, secret) if tenant and client and secret else None


async def sharepoint_settings(db: AsyncSession) -> SharePointConfig:
    """The `sharepoint` section of the stored config document, defaults where it is silent or broken."""
    return (await read_config(db)).sharepoint


def secret_expiry_days() -> int | None:
    """Days until the stored client secret expires, negative once it has. None if unset.

    The guaranteed failure mode of this connector is not a bug — it is the calendar. Azure caps
    a client secret at 24 months and tells nobody when it lapses; the station finds out because
    plans stopped arriving. So the date is stored beside the secret and this is what the System
    card counts down.
    """
    raw = credential("sharepoint_secret_expires").strip()
    if not raw:
        return None
    try:
        expires = datetime.fromisoformat(raw).date()
    except ValueError:
        return None
    return (expires - datetime.now(UTC).date()).days


# --- the run ----------------------------------------------------------------------------


#: What one run may wait, in total, for a throttled SharePoint. Bounded because the run holds the
#: plan lock and its transaction meanwhile; what is still missing then comes with the next run.
THROTTLE_WAIT_SECONDS = 60


async def sync_sharepoint(
    db: AsyncSession, *, full: bool = False, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, Any]:
    """One scheduled run over every configured area. Never raises for a remote problem.

    `full=True` drops the delta tokens and the eTag memo first, so everything is re-imported —
    the operator's answer to «the data is there but the app does not have it».

    `transport` is httpx's own injection point and is how the tests stand a whole tenant up
    without a network. It is the ONLY seam this module offers: nothing here is monkeypatched in
    the suite, so what the tests exercise is the code the station runs.

    Raises `EinsaetzeBusyError` when the Einsätze on a renamed object cannot be re-pointed in
    time (`_repoint_einsaetze`): the caller rolls the whole run back, and the next run renames
    again.
    """
    creds = sharepoint_credentials()
    config = await sharepoint_settings(db)
    if creds is None or not config.sources:
        return {"status": "disabled", "areas": {}}

    tenant, client_id, client_secret = creds
    # Lock 1 of `plans` › the lock order, before the first row and outside every area's savepoint:
    # a run holds plan rows and the config row in either order, and so does a merge. Tried, not
    # waited for: a second run (the button during a scheduled one) skips instead of queueing.
    if not await try_plan_maintenance(db):
        return {"status": "busy", "areas": {}}
    results: dict[str, Any] = {}
    rekeyed: list[tuple[uuid.UUID, uuid.UUID]] = []
    # What the System card polls while this runs (app/sync_progress) — memory only, and cleared
    # in `finally` whatever ends the run, so a crashed sync cannot leave a bar standing forever.
    progress.begin([source.area for source in config.sources])
    # One client and therefore one token for the whole run, closed here rather than per area.
    try:
        async with httpx.AsyncClient(timeout=120.0, transport=transport) as http:
            graph = GraphClient(
                http,
                tenant_id=tenant,
                client_id=client_id,
                client_secret=client_secret,
                wait_budget=THROTTLE_WAIT_SECONDS,
            )
            for source in config.sources:
                progress.area(source.area)
                state = await _state_row(db, source.area)
                if full:
                    state.delta_token = None
                    state.files = {}
                outcome = await _sync_one(db, graph, source, state)
                _record(state, outcome)
                rekeyed += outcome.rekeyed
                results[source.area] = {
                    "status": outcome.status,
                    "imported": outcome.imported,
                    "skipped": outcome.skipped,
                    "missing": len(outcome.missing),
                    "detail": outcome.detail,
                }
        # LAST, right before the caller's commit: an Einsatz row is held only from here to it
        await _repoint_einsaetze(db, rekeyed)
    finally:
        progress.finish()
    return {"status": "ok", "areas": results}


class EinsaetzeBusyError(RuntimeError):
    """The Einsätze on a renamed object were held by other writers past the run's budget."""


async def _repoint_einsaetze(db: AsyncSession, rekeyed: list[tuple[uuid.UUID, uuid.UUID]]) -> None:
    """Point every Einsatz that names a re-keyed object's OLD id at its new id – the run's last
    write, so no Einsatz row waits for the run's downloads.

    Until the run commits, other sessions see neither the re-key nor this: the old object and the
    Einsätze that name it, consistent. Found now, not when the re-key ran, so an Einsatz that began
    to name the old id during the downloads is caught too; one that begins to name it after this
    scan and before the run's commit is not. The rows are then locked in id order
    under ONE deadline for the whole batch – `statement_timeout` around a single locking SELECT
    by id, since `lock_timeout` bounds each row's wait and several held rows would add up. The
    scan that finds them stays outside the deadline: it reads every Einsatz blob, which takes
    time on a big table but waits for no lock. Past the deadline the run raises
    `EinsaetzeBusyError`, because a re-key must not commit without its Einsätze. Then each is
    re-pointed with the ``workspace_rev`` rule (admin_objects_repair · _retarget_incident), once
    for each old id it names AFTER the lock – a save the lock waited for may have changed which.
    """
    from .admin_objects_repair import _incidents_naming, _retarget_incident

    found = sorted({incident for old, _ in rekeyed for incident in await _incidents_naming(db, old)})
    if not found:
        return
    on_postgres = db.bind.dialect.name == "postgresql"
    if on_postgres:
        before = (await db.execute(select(func.current_setting("statement_timeout")))).scalar_one()
        await db.execute(text(f"SET LOCAL statement_timeout = {int(plans.LOCK_WAIT_MS)}"))
    try:
        locked = (
            await db.execute(select(Incident.id).where(Incident.id.in_(found)).order_by(Incident.id).with_for_update())
        ).scalars()
        incidents = list(locked)
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) == "57014":  # query_canceled: the deadline
            raise EinsaetzeBusyError(
                f"{len(found)} Einsatz/Einsätze on a renamed object stayed busy for {plans.LOCK_WAIT_MS} ms"
                " — the run is rolled back, the next run renames again"
            ) from exc
        raise
    if on_postgres:
        await db.execute(select(func.set_config("statement_timeout", before, True)))
    # what each one names NOW, under the lock: a save the lock waited for may have switched it to
    # another renamed object's old id
    current = await db.execute(
        select(Incident.id, cast(Incident.map_workspace_json, Text)).where(Incident.id.in_(incidents))
    )
    for incident, doc in current.all():
        for old, new in rekeyed:
            if str(old) in (doc or ""):
                await _retarget_incident(db, incident, old, new)


async def _sync_one(
    db: AsyncSession, graph: GraphClient, source: SharePointSource, state: SharePointSyncState
) -> AreaOutcome:
    """One area, inside its own SAVEPOINT, and never raising.

    ⚠️ The savepoint is what keeps the areas independent under a failure that is not a remote
    one — an importer raising, a column refusing a value, a storage write dying. Without it the
    exception reached the scheduler, which rolls back the whole session: the three areas that
    worked lost their writes AND every state row lost its report, so the card kept showing the
    previous run's green tick with nobody able to tell why. Now the failing area's writes are
    undone, the others keep theirs, and `error` — enumerated everywhere and until now never
    assigned — is what the operator reads.

    The state row is stamped by the CALLER, outside the savepoint, so the report survives the
    rollback of the data the run was trying to write.
    """
    await db.flush()  # everything the previous areas wrote belongs OUTSIDE this savepoint
    try:
        async with db.begin_nested():
            return await _sync_area(db, graph, source, state)
    except Exception as e:  # an area's failure is a status on its card, not the end of the run
        logger.exception("SharePoint %s: the run failed", source.area)
        return AreaOutcome(area=source.area, status="error", detail=f"{type(e).__name__}: {e}"[:400])


async def _state_row(db: AsyncSession, area: str) -> SharePointSyncState:
    row = (await db.execute(select(SharePointSyncState).where(SharePointSyncState.area == area))).scalar_one_or_none()
    if row is None:
        row = SharePointSyncState(area=area, status="ok")
        db.add(row)
        await db.flush()
    return row


def _record(state: SharePointSyncState, outcome: AreaOutcome) -> None:
    """Stamp an area's report onto its row. `last_success_at` only moves on a completed run —
    a green tick left standing through a week of auth failures is the silent death this whole
    status surface exists to prevent."""
    now = datetime.now(UTC)
    state.status = outcome.status
    state.detail = outcome.detail
    state.imported = outcome.imported
    state.skipped = outcome.skipped
    state.last_run_at = now
    if outcome.succeeded:
        state.last_success_at = now
    state.missing = [{"path": p, "since": now.isoformat()} for p in outcome.missing]


def _fingerprint(source: SharePointSource) -> str:
    """The folder this state row belongs to. A config edit that repoints an area must not
    resume against the previous folder's delta token or its eTag memo.

    `ignore` is part of it: adding a name changes WHAT the run is allowed to see, and a delta
    token saying «nothing changed» would otherwise hold the old answer for as long as the
    folder stands still.
    """
    ignored = ",".join(sorted(_ignore_keys(source)))
    return f"{source.siteUrl or ''}|{source.driveId or ''}|{source.library or ''}|{source.path}|{ignored}"


def _ignore_keys(source: SharePointSource) -> set[str]:
    """The source's ignore list, folded for comparison — case and Unicode spelling ignored, so
    a name typed by hand matches the folder however SharePoint happens to spell it."""
    return {unicodedata.normalize("NFC", name).casefold() for name in source.ignore}


def _without_ignored(files: list[RemoteFile], source: SharePointSource) -> list[RemoteFile]:
    """Everything outside the folders the source names in `ignore`.

    Applied to the whole walk rather than inside one area's handler: «walk past this folder» is
    a statement about the source, and an area that grows a sub-folder convention later gets it
    for free. Only the FIRST path segment is compared — the list names folders directly under
    `path`, which is what an operator can see and copy.
    """
    ignored = _ignore_keys(source)
    if not ignored:
        return files
    kept = [f for f in files if unicodedata.normalize("NFC", f.path.split("/")[0]).casefold() not in ignored]
    if len(kept) != len(files):
        logger.info(
            "SharePoint %s: %d file(s) skipped by the ignore list (%s)",
            source.area,
            len(files) - len(kept),
            ", ".join(sorted(source.ignore)),
        )
    return kept


async def _sync_area(
    db: AsyncSession, graph: GraphClient, source: SharePointSource, state: SharePointSyncState
) -> AreaOutcome:
    """Resolve, gate on delta, walk, import what changed. Catches every remote failure: a run
    that cannot reach SharePoint leaves the deployment exactly as it was, which is always the
    safe direction — yesterday's plan opens, a missing one does not."""
    out = AreaOutcome(area=source.area)
    fingerprint = _fingerprint(source)
    if state.source_fingerprint != fingerprint:
        state.source_fingerprint = fingerprint
        state.delta_token = None
        state.drive_id = None
        state.item_id = None
        state.files = {}
        state.missing = []

    try:
        if not state.drive_id or not state.item_id:
            state.drive_id = await graph.resolve_drive(
                site_url=source.siteUrl, drive_id=source.driveId, library=source.library
            )
            state.item_id = await graph.resolve_folder(state.drive_id, source.path)
            state.delta_token = None

        known: dict[str, str] = dict(state.files or {})
        if state.delta_token and known and state.status in _RESUMABLE:
            try:
                changed, token = await graph.delta(state.drive_id, state.item_id, state.delta_token)
            except GraphDeltaExpiredError:
                changed, token = [{"resync": True}], None  # too old — walk everything
            if not changed:
                state.delta_token = token or state.delta_token
                out.status = "unchanged"
                out.skipped = len(known)
                return out
        else:
            # No resume point (or one we may not trust): take one BEFORE the walk, so anything
            # changed while we are walking is caught by the next run rather than falling between
            # the two.
            _, token = await graph.delta(state.drive_id, state.item_id, "latest")

        files = _without_ignored(await graph.walk(state.drive_id, state.item_id), source)
        # ⚠️ Only now. The cursor says «everything up to here has been seen», and a walk that
        # raised below saw nothing — storing the new token first left the changed files behind a
        # cursor that had already moved past them, and the next poll reported «unverändert» in
        # green over a folder whose new plans would never arrive.
        state.delta_token = token
    except GraphAuthError as e:
        out.status, out.detail = "auth_failed", str(e)[:400]
        logger.warning("SharePoint %s: authentication refused — %s", source.area, e)
        return out
    except GraphError as e:
        out.status, out.detail = "unreachable", str(e)[:400]
        logger.warning("SharePoint %s: %s — nothing changed", source.area, e)
        return out

    handler = _HANDLERS[source.area]
    out = await handler(db, graph, state, files, out)
    _grade(out, source)
    return out


#: The states a stored delta cursor may be resumed from. Everything else means the LAST run left
#: something undone — a refusal, a collision, a file that would not download — and the delta
#: shortcut would report «unverändert» in green over exactly that, one interval later, while the
#: reason it was flagged stays unread. So anything else walks, which is also what re-checks
#: whether the reason is still there.
_RESUMABLE = ("ok", "unchanged")

#: The skip reason that means «we wanted these bytes and did not get them» — a throttle, a
#: timeout, a storage host having a bad minute. Its own constant because `_grade` treats it
#: differently from the reasons that are about the FILE.
_UNFETCHED = "could not be fetched from SharePoint"
#: …and the one for a sheet whose Einsatzobjekt was deleted while the run imported it
_GONE = "its Einsatzobjekt was deleted during the run"


def _grade(out: AreaOutcome, source: SharePointSource) -> None:
    """Turn the two ways a run can be wrong and still look green into a status somebody reads.

    Both are silences rather than errors, and both have happened to this deployment:

    * **Nothing arrived and it was not for lack of files.** A `path` one level too high lists 336
      files, none of them at the depth the convention expects, and reports `ok, imported 0`. The
      dominant skip reason is the sentence that names it.
    * **Bytes did not arrive.** One 429 on one PDF skipped that plan with a green tick over it.
      A Modul-PDF over the upload cap is never fetched at all, and the detail names each one
      with its size (`AreaOutcome.oversize`).

    Either sets `needs_review`, which is also what makes the NEXT run walk instead of trusting
    its cursor (`_RESUMABLE`) — so the retry and the report are the same mechanism. A run the
    handler already sent to review (a slot collision) keeps its own detail, and these notes join it.
    """
    if out.status not in ("ok", "needs_review"):
        return
    unfetched = out.reasons.get(_UNFETCHED, 0)
    notes = [out.detail] if out.status == "needs_review" and out.detail else []
    if unfetched:
        notes.append(f"{unfetched} file(s) {_UNFETCHED} — the next run tries them again")
    if out.oversize:
        notes.append(
            f"{len(out.oversize)} file(s) over the {settings.max_upload_mb} MB upload cap (MAX_UPLOAD_MB), "
            f"not fetched: {', '.join(out.oversize)}"
        )
    if notes:
        out.status = "needs_review"
        out.detail = "; ".join(notes)
        return
    if out.status != "ok":
        return
    # a file that is known and unchanged is skipped without a reason (`AreaOutcome.skip`): one of them
    # proves the folder is the right one, whatever else lies beside the plans
    if out.imported or not out.reasons or out.skipped > sum(out.reasons.values()):
        return
    reason, count = out.reasons.most_common(1)[0]
    out.status = "needs_review"
    out.detail = (
        f"nothing was imported and {count} of {out.skipped} listed file(s) were skipped: {reason}. "
        f"Check that «{source.path or '/'}» is the folder the {source.area} convention describes."
    )


# --- the empty guard --------------------------------------------------------------------


async def _refuses_to_empty(db: AsyncSession, state: SharePointSyncState, relevant: list[RemoteFile]) -> str | None:
    """The refusal message when a listing carries nothing for an area that HAS something, else
    None.

    Mirrors `admin_config load`'s refusal, for the same reason: an empty listing is far more
    often a broken sync than a decision, and the cost of being wrong runs one way. A first run
    against a genuinely empty folder is not refused — there is nothing to protect.
    """
    if relevant:
        return None
    if not (state.files or {}):
        return None
    return (
        f"the folder listed no usable files, but {len(state.files or {})} were imported from it "
        "before. Refusing the run and changing nothing — check the folder still exists and the "
        "app registration still has access to it."
    )


def _changed(state: SharePointSyncState, file: RemoteFile) -> bool:
    """Has this file changed since we last imported it? An eTag comparison — the whole point of
    a listing carrying one."""
    return (state.files or {}).get(file.path) != file.etag


def _remember(
    state: SharePointSyncState, stored: list[RemoteFile], *, listed: list[RemoteFile] | None = None
) -> list[str]:
    """Record the eTags of what this run actually HAS; return the paths that went away.

    ⚠️ `stored` is what was imported (plus what was already imported and had not changed), NOT
    the listing — `listed` is the listing, and the difference is the whole point. Writing the
    memo from the listing recorded the new eTag of a file whose download had just failed, which
    made `_changed` answer «unchanged» for it from then on: one 429 on one PDF, and that plan
    was gone until somebody ran a full re-import. A file that was listed and not stored keeps
    the eTag we DID import, so the next run fetches it again and it is not reported missing.

    Assigned as a NEW dict rather than mutated: `files` is a JSON column, and SQLAlchemy does
    not see an in-place mutation of one.
    """
    previous = dict(state.files or {})
    memo = {f.path: f.etag for f in stored}
    seen = {f.path for f in (stored if listed is None else listed)}
    for path in seen - set(memo):
        if path in previous:
            memo[path] = previous[path]
    state.files = memo
    return sorted(set(previous) - seen)


# --- area: Objektpläne ------------------------------------------------------------------


async def _sync_plans(
    db: AsyncSession, graph: GraphClient, state: SharePointSyncState, files: list[RemoteFile], out: AreaOutcome
) -> AreaOutcome:
    """`<Objektordner>/<Modul>.pdf` — one folder per Einsatzobjekt, one PDF per Modul-Slot.

    Which Modul-Slot a PDF belongs to is decided by the station's OWN `modules[].match` regex,
    first hit in config order (`_module_for`) — the rule the config document has always
    documented and the private importer has always used. So «Modul 1.pdf», «Modul 2-3.pdf» and
    «Modul 5 - Wasser 1.pdf» are read where they lie and a station renames nothing. A family
    module's capture becomes a sub-slot that needs no catalogue entry of its own.

    A folder whose files claim NO module produces no Einsatzobjekt at all. `Grosspläne/` — 24
    overview PDFs named «<Adresse> - <Name>.pdf» — is an Einsatzobjekt on this deployment's
    production database today, with an address of «Grosspläne» and zero plans, because an
    earlier import created the object first and matched the files afterwards. Name such a
    folder in the source's `ignore` list to state the intent; this is the net under the folder
    nobody listed.

    The folder name carries the object's IDENTITY: «<Adresse> - <Name>» is split by
    `admin_objects.folder_identity` and keyed on the NAME alone (NFC-composed, hashed with
    `object_id_for_key`), which is exactly what the private importer and every manifest loaded
    from it have always done — so the CLI, the admin UI and this connector all address one
    Einsatzobjekt. A folder without the separator is all name, and is keyed on the whole string
    as before. An object that does not exist yet is created with that name and address and
    nothing else — an admin who renames it or geocodes it keeps that, because nothing here
    overwrites a field after creation.
    """
    rules = await _module_rules(db)
    if not rules:
        out.status = "needs_review"
        out.detail = (
            "no Objektplan module in this deployment's config carries a 'match' rule, so nothing "
            "can tell a Modul-PDF from any other file. Configure the 'modules' catalogue and run "
            "again — importing on a guess is how a deployment grows Einsatzobjekte nobody created."
        )
        out.skipped = len(files)
        return out

    shaped: dict[str, list[RemoteFile]] = {}  # folder name → its PDFs
    for file in files:
        if file.suffix == ".pdf" and len(file.path.split("/")) == 2:
            shaped.setdefault(file.path.split("/")[0], []).append(file)
        else:
            out.skip("not a <Objektordner>/<Modul>.pdf")
            logger.info("SharePoint plans: %s is not a <Objektordner>/<Modul>.pdf — skipped", file.path)

    usable: list[tuple[RemoteFile, FolderIdentity, str]] = []  # (file, object identity, module id)
    collisions: list[str] = []
    for folder, entries in shaped.items():
        identity = folder_identity(folder)
        if len(identity.key) > _MAX_OBJECT_KEY:
            out.skip("the folder name is too long to be an object key", len(entries))
            logger.warning(
                "SharePoint plans: «%.60s…» is longer than %d characters and cannot be an object key — skipped",
                folder,
                _MAX_OBJECT_KEY,
            )
            continue
        claimed: dict[str, list[RemoteFile]] = {}
        for file in entries:
            module = _module_for(file.name[: -len(".pdf")], rules)
            if module is None:
                out.skip("no module's 'match' rule claims the file name")
                continue
            if not _MODULE_RE.match(module):
                # ⚠️ `ReferenceDataset.module` is a String(16) and SQLite does not enforce one,
                # so an over-long generated id passes every local test and 500s on the station's
                # Postgres. A family whose capture is too long is the realistic way to get here.
                out.skip("the Modul-Slot it resolves to is longer than 16 characters")
                logger.warning(
                    "SharePoint plans: %s resolves to Modul-Slot %r, which does not fit the 16 characters the "
                    "column holds — skipped. Shorten the file name's sub-slot or the module id.",
                    file.path,
                    module,
                )
                continue
            claimed.setdefault(module, []).append(file)
        if not claimed:
            logger.warning(
                "SharePoint plans: no module's 'match' claims anything in «%s» (%s) — skipped, and NO "
                "Einsatzobjekt created for it. Name it in the source's 'ignore' list if it is not an object.",
                folder,
                ", ".join(sorted(f.name for f in entries))[:200],
            )
            continue
        for module, claimants in claimed.items():
            if len(claimants) > 1:
                # ⚠️ Two files, one slot: importing either would silently overwrite the other, and
                # a plan the crew cannot open is worse than a plan that visibly did not arrive.
                # Neither is written and the area asks for a person — see `collisions` below.
                out.skip("two files claim the same Modul-Slot", len(claimants))
                names = ", ".join(sorted(f.name for f in claimants))
                collisions.append(f"«{folder}»: {names} → {module}")
                logger.warning(
                    "SharePoint plans: %s in «%s» all resolve to Modul-Slot %r — NONE imported, because one "
                    "would overwrite the other. Widen the module's 'match' capture so the names differ.",
                    names,
                    folder,
                    module,
                )
                continue
            usable.append((claimants[0], identity, module))

    refusal = await _refuses_to_empty(db, state, [f for f, _, _ in usable])
    if refusal:
        out.status, out.detail = "refused", refusal
        return out

    # A folder RENAMED in SharePoint is the same object under a new key — re-key it rather than
    # minting a twin (review round 3, 17.10.2026). Before the import loop, so the moved files read
    # as unchanged and nothing is downloaded again. Its Einsätze follow at the end of the run.
    for old_folder, new_folder, old_id, new_id in await _follow_renames(db, state, usable):
        logger.info("SharePoint plans: «%s» was renamed to «%s» — its object follows", old_folder, new_folder)
        out.rekeyed.append((old_id, new_id))

    # Where each object's plans LIVE (`filing_folder`, the Objektbesuche delivery files visits
    # next to them) — refreshed for every folder this listing holds, not only for changed files:
    # a folder renamed in SharePoint keeps its object (keyed on the name half) and must move the
    # filing with it. Objects this pull created follow the listing; any other object only gets a
    # folder where it has none (a manifest's own `folder` is that pipeline's statement).
    # One UPDATE per object rather than an ORM change waiting for the next flush: an object the
    # organizer deletes meanwhile is 0 rows here, not a StaleDataError that takes the area down.
    listed_folders = {file.path.split("/")[0]: identity for file, identity, _ in usable}
    for raw_folder, identity in listed_folders.items():
        folder_nfc = unicodedata.normalize("NFC", raw_folder).strip()
        await db.execute(
            update(ObjectSite)
            .where(
                ObjectSite.id == identity.object_id,
                ObjectSite.filing_folder.is_distinct_from(folder_nfc),
                or_(
                    ObjectSite.source_note == "SharePoint",
                    ObjectSite.filing_folder.is_(None),
                    ObjectSite.filing_folder == "",
                ),
            )
            .values(filing_folder=folder_nfc)
            .execution_options(synchronize_session="fetch")
        )

    # What the memo may record: a file this run imported, or one it already had. Anything that
    # fell out below keeps its OLD eTag instead, so the next run tries it again (`_remember`).
    stored: list[RemoteFile] = []
    # Objects deleted while this run imported their plans (the organizer's last ref took them
    # along): ALL their sheets are skipped – the next one must not recreate the object – and none
    # of them is remembered, so the next run, which walks again, imports them all.
    gone: set[uuid.UUID] = set()
    progress.files(len(usable))  # the work of this area, as the card counts it
    for file, identity, module in usable:
        progress.step()
        if identity.object_id in gone:
            out.skip(_GONE)
            continue
        if not _changed(state, file):
            out.skipped += 1
            stored.append(file)
            continue
        if file.size > plan_max_bytes():
            out.skip(f"larger than the {settings.max_upload_mb} MB upload cap")
            out.oversize.append(f"{file.path} ({file.size / (1024 * 1024):.1f} MB)")
            logger.warning(
                "SharePoint plans: %s is %.1f MB, over the %d MB upload cap — skipped",
                file.path,
                file.size / (1024 * 1024),
                settings.max_upload_mb,
            )
            continue
        try:
            data = await graph.download(state.drive_id or "", file, max_bytes=plan_max_bytes())
        except GraphError as e:
            out.skip(_UNFETCHED)
            logger.warning("SharePoint plans: %s could not be fetched (%s) — keeping what we have", file.path, e)
            continue
        if not data.startswith(b"%PDF-"):
            out.skip("not a PDF")
            logger.warning("SharePoint plans: %s is not a PDF — skipped", file.path)
            continue
        obj = await _object_for(db, identity, file.path.split("/")[0])
        try:
            await store_plan(
                db,
                obj,
                module,
                data,
                title=None,  # keep whatever the object/admin already calls it
                source_type="sharepoint",
                fetch_url=f"sharepoint:{file.path}",
            )
        except ObjectGoneError:
            db.expunge(obj)  # with whatever this run still had pending for it
            gone.add(identity.object_id)
            out.skip(_GONE)
            logger.warning(
                "SharePoint plans: the object of %s was deleted meanwhile — all its sheets skipped", file.path
            )
            continue
        out.imported += 1
        stored.append(file)

    if collisions:
        # Loud rather than quiet: everything else imported, but the card says a person has to
        # widen a `match` before those sheets can arrive. `needs_review` still counts as a
        # completed run, so the green tick keeps moving — the listing worked, the config did not.
        out.status = "needs_review"
        out.detail = (
            f"{len(collisions)} Modul-Slot(s) are claimed by two files at once, so neither was imported: "
            + " · ".join(collisions[:3])
            + ". Widen that module's 'match' capture so the two names produce two slots."
        )

    if gone:
        owner = {file.path: identity.object_id for file, identity, _ in usable}
        stored = [f for f in stored if owner[f.path] not in gone]
        out.status = "needs_review"  # not resumable: the next run walks, and finds them new
        note = f"{len(gone)} Einsatzobjekt(e) deleted during the run — their sheets are imported again next time"
        out.detail = f"{out.detail} · {note}" if out.detail else note

    out.missing = _remember(state, stored, listed=[f for f, _, _ in usable])
    if gone:
        state.files = {p: e for p, e in (state.files or {}).items() if owner.get(p) not in gone}
    return out


def _renames(previous: dict[str, str], usable: list[tuple[RemoteFile, FolderIdentity, str]]) -> dict[str, str]:
    """``{old folder: new folder}`` for every plans folder that was RENAMED since the last run.

    A rename is recognised by its files, never by its name: a folder that is gone from the listing
    whose files ALL turn up — same file names, same content tags (Graph's cTag changes with the
    bytes, not with the parent's name) — as the complete content of exactly one folder that was
    not there before. Anything less certain (a file edited in the same go, two candidates, a
    folder that only lost some files) is not a rename here: the pull then does what it always did
    — a new object for the new key — and `admin_objects_repair merge` folds the old one in by hand.
    """
    listed: dict[str, dict[str, str]] = {}
    for file, _identity, _module in usable:
        folder, name = file.path.split("/", 1)
        listed.setdefault(folder, {})[name] = file.etag
    before: dict[str, dict[str, str]] = {}
    for path, etag in previous.items():
        if path.count("/") == 1:
            folder, name = path.split("/", 1)
            before.setdefault(folder, {})[name] = etag
    gone = {f: files for f, files in before.items() if f not in listed}
    new = {f: files for f, files in listed.items() if f not in before}
    out: dict[str, str] = {}
    for old, files in gone.items():
        hits = [f for f, now in new.items() if now == files]
        if len(hits) == 1 and sum(1 for o, fs in gone.items() if fs == new[hits[0]]) == 1:
            out[old] = hits[0]
    return out


async def _follow_renames(
    db: AsyncSession, state: SharePointSyncState, usable: list[tuple[RemoteFile, FolderIdentity, str]]
) -> list[tuple[str, str, uuid.UUID, uuid.UUID]]:
    """Re-key the object of every renamed plans folder onto its new key (``_renames``); returns
    ``(old folder, new folder, old object id, new object id)`` for each one it followed.

    The object keeps everything — plans (re-keyed with it), Objektbesuche, outside ids, the
    station's position correction and outline choice, its calibration — through
    ``admin_objects``' own re-key (the move a duplicate merge makes). Its name and address follow
    the folder only where they still ARE the old folder's (nobody renamed the object by hand);
    the old name and folder stay on it as aliases (``object_visits.ALIAS_SOURCE``), so the search
    and an organizer push under the old folder still find it. The eTag memo moves to the new
    paths, so the files are not downloaded again. A re-key that is blocked (something already
    sits on the new key) is logged and left to the ordinary path. The Einsätze that name the old
    object are left as they are here: the run re-points them at its end (`_repoint_einsaetze`).
    """
    from .admin_objects_repair import _apply_rekey, _plan_rekey, _retarget_scales
    from .models import ObjectRef
    from .object_visits import ALIAS_SOURCE

    renames = _renames(dict(state.files or {}), usable)
    if not renames:
        return []
    identities = {file.path.split("/", 1)[0]: identity for file, identity, _ in usable}
    # Read-modify-write of `plan_scales_json`, so FOR UPDATE and re-read: a calibration saved while
    # this run walked the listing must not be overwritten by the copy the session already held.
    station = await config_row(db, lock=True)
    scales: dict[str, object] = dict(station.plan_scales_json or {})
    done: list[tuple[str, str, uuid.UUID, uuid.UUID]] = []
    memo = dict(state.files or {})
    for old_folder, new_folder in renames.items():
        old_id = folder_identity(old_folder)
        new_id = identities[new_folder]
        if old_id.object_id == new_id.object_id:
            continue
        # locks 3 and 3b (the row goes), then read: an upload waits for the re-key, and a position
        # saved meanwhile is the one copied
        await lock_object_plans(db, old_id.object_id, new_id.object_id)  # both: the plans move over
        await lock_object_rows(db, old_id.object_id)
        obj = await db.get(ObjectSite, old_id.object_id, populate_existing=True)
        if obj is None:
            continue
        name = new_id.name if obj.name == old_id.name else obj.name
        address = new_id.address if obj.address in (None, old_id.address) else obj.address
        plan = await _plan_rekey(db, obj, new_id.object_id, scales=scales, name=name, address=address)
        if plan.blocked:
            logger.warning("SharePoint plans: «%s» → «%s» not followed: %s", old_folder, new_folder, plan.blocked)
            continue
        old_name, old_filing = obj.name, obj.filing_folder
        scales, _, _ = _retarget_scales(scales, obj.id, new_id.object_id)
        await _apply_rekey(db, plan)
        fresh = await db.get(ObjectSite, new_id.object_id)
        if fresh is not None:
            fresh.filing_folder = unicodedata.normalize("NFC", new_folder).strip()
        for alias in {old_name, old_filing or "", old_folder} - {"", name, new_folder}:
            taken = (
                await db.execute(
                    select(ObjectRef).where(ObjectRef.source == ALIAS_SOURCE, ObjectRef.external_id == alias)
                )
            ).scalar_one_or_none()
            if taken is None:
                db.add(ObjectRef(object_id=new_id.object_id, source=ALIAS_SOURCE, external_id=alias))
            else:
                taken.object_id = new_id.object_id
        for path in [p for p in memo if p.startswith(f"{old_folder}/")]:
            memo[f"{new_folder}/{path.split('/', 1)[1]}"] = memo.pop(path)
        done.append((old_folder, new_folder, old_id.object_id, new_id.object_id))
    if scales != (station.plan_scales_json or {}):
        station.plan_scales_json = scales
    state.files = memo
    await db.flush()
    return done


async def _object_for(db: AsyncSession, folder: FolderIdentity, raw_folder: str | None = None) -> ObjectSite:
    """The Einsatzobjekt a plans folder addresses — created on first sight, never renamed.

    ⚠️ The id is `uuid5(OBJECT_KEY_NAMESPACE, folder.key)`, not a fresh UUID, and the key is the
    NAME half of «Adresse - Name» (`admin_objects.folder_identity`). That is what makes this
    connector and `admin_objects` two doors onto ONE object rather than two objects: the S3 plan
    pull could not create objects at all (its index carries an address, not a key), and the
    result was a station whose scheduled pull skipped every plan until somebody loaded the
    objects by hand. Hashing the WHOLE folder string instead — what this did until 11.09.2026 —
    was the same failure one layer down: 150 objects the importer had already created grew a
    second, address-less copy each, and the Einsatz surfaced the old one (folded back together by
    a one-off repair, removed 15.11.2026).

    A created object gets the folder's two fields and, best-effort, coordinates for the address:
    `useObjectPlans` surfaces an object at an incident by DISTANCE, so an object without them is
    a set of plans no crew can reach. The geocode never fails or delays the run — a lookup that
    times out or finds nothing leaves the object exactly as it would have been, and the status
    card (and `admin_objects_repair geocode-missing`) count what is still without coordinates.

    ⚠️ `source_key` is deliberately NOT set: it is what the S3 snapshot pull matches on
    (`plans.pull_plans`), it is UNIQUE, and only `admin_objects` writes it. A folder name
    invented into that column here would claim a key some other pipeline's index means to use.
    """
    oid = folder.object_id
    filing = unicodedata.normalize("NFC", raw_folder).strip() if raw_folder else None
    obj = (await db.execute(select(ObjectSite).where(ObjectSite.id == oid))).scalar_one_or_none()
    if obj is not None:
        # named, geocoded or renamed by somebody — the connector creates, it does not curate. The
        # one thing it fills in is where the plans LIVE (`filing_folder`, read by the Objektbesuche
        # delivery), and only while nobody has said.
        if filing and not obj.filing_folder:
            # an UPDATE, not a pending change: see the filing-folder refresh in `_sync_plans`
            await db.execute(
                update(ObjectSite)
                .where(ObjectSite.id == oid, or_(ObjectSite.filing_folder.is_(None), ObjectSite.filing_folder == ""))
                .values(filing_folder=filing)
                .execution_options(synchronize_session="fetch")
            )
        return obj
    obj = ObjectSite(
        id=oid, name=folder.name, address=folder.address, source_note="SharePoint", filing_folder=filing or None
    )
    if folder.address:
        coords = await _coordinates_for(folder.address)
        if coords:
            obj.lat, obj.lng = coords
    db.add(obj)
    await db.flush()
    return obj


async def _coordinates_for(address: str) -> tuple[float, float] | None:
    """Geocode an address, and never let that be why a sync run failed.

    `geocode` already degrades to None on a no-match or an upstream failure; the blanket catch
    is for everything below it (a DNS stall raising something httpx does not wrap, a malformed
    answer). A plan that arrived without coordinates is worth more than a run that died looking
    for them.
    """
    try:
        # exact street + number in the brigade's area only (geocode.locate) — never a fuzzy pin
        return await locate_coordinates(address)
    except Exception as e:  # noqa: BLE001 — best-effort by contract
        logger.warning(
            "SharePoint plans: geocoding %r failed (%s) — the object is created without coordinates", address, e
        )
        return None


# --- area: Geodaten ---------------------------------------------------------------------


async def _sync_geodata(
    db: AsyncSession, graph: GraphClient, state: SharePointSyncState, files: list[RemoteFile], out: AreaOutcome
) -> AreaOutcome:
    """`<layer-id>.geojson` plus an optional `<layer-id>.json` sidecar for how it draws.

    ⚠️ The layer CONFIG is rebuilt whenever anything in this folder changed, even for layers
    whose GeoJSON did not: a sidecar edit («make the hydrants blue») changes no feature and
    must still reach the map. The bytes are what eTags spare — the sidecars are a few hundred
    bytes each and are read every time the area does anything at all.
    """
    layers = [f for f in files if f.suffix == ".geojson" and "/" not in f.path]
    sidecars = {f.path[: -len(".json")]: f for f in files if f.suffix == ".json" and "/" not in f.path}
    refusal = await _refuses_to_empty(db, state, layers)
    if refusal:
        out.status, out.detail = "refused", refusal
        return out
    if not layers:
        out.missing = _remember(state, [])
        return out
    if not any(_changed(state, f) for f in [*layers, *sidecars.values()]):
        out.skipped = len(layers)
        out.missing = _remember(state, [*layers, *sidecars.values()])
        return out

    entries: list[GeodataManifestEntry] = []
    stored: list[RemoteFile] = []  # only what this run holds the bytes of — see `_remember`
    unread: set[str] = set()  # sidecars whose bytes did not arrive, or did not parse
    progress.files(len(layers))
    for file in layers:
        progress.step()
        slug = file.name[: -len(".geojson")]
        if not _SLUG_RE.match(slug):
            out.skip("not a usable layer id")
            logger.warning("SharePoint geodata: %s is not a usable layer id — skipped", file.path)
            continue
        meta: dict[str, Any] = {}
        sidecar = sidecars.get(slug)
        if sidecar is not None:
            read = await _read_json(graph, state, sidecar)
            if read is None:
                unread.add(sidecar.path)
            meta = read or {}
        try:
            entry = GeodataManifestEntry(
                id=str(meta.get("id") or slug),
                kind="geojson",
                dataset=slug,
                geojson=f"/api/reference/geo:{slug}",
                **{k: v for k, v in meta.items() if k in _SIDECAR_FIELDS},
            )
        except ValueError as e:
            out.skip("its sidecar is not a usable layer description")
            logger.warning("SharePoint geodata: sidecar for %s is unusable (%s) — layer skipped", slug, e)
            continue

        if _changed(state, file):
            try:
                data = await graph.download(state.drive_id or "", file, max_bytes=_upload_max_bytes())
            except GraphError as e:
                out.skip(_UNFETCHED)
                logger.warning("SharePoint geodata: %s could not be fetched (%s)", file.path, e)
                continue
            count = _feature_count(data)
            if count is None:
                out.skip("not a WGS84 FeatureCollection")
                logger.warning("SharePoint geodata: %s is not a WGS84 FeatureCollection — skipped", file.path)
                continue
            await store_geojson(
                db,
                slug,
                data,
                label=entry.label,
                source_note=entry.sourceNote or "SharePoint",
                feature_count=count,
                source_type="sharepoint",
            )
            out.imported += 1
        else:
            out.skipped += 1
        stored.append(file)
        entries.append(entry)

    if entries:
        await _merge_reference_layers(db, _to_reference_layers(entries))
    out.missing = _remember(
        state,
        [*stored, *(f for f in sidecars.values() if f.path not in unread)],
        listed=[*layers, *sidecars.values()],
    )
    return out


#: Sidecar keys that mean anything — the display half of a `ReferenceLayerConfig`. Everything
#: else in the file is ignored rather than refused: a sidecar is a station's own note file, and
#: an unknown key in it must not cost them the layer.
_SIDECAR_FIELDS = frozenset(
    {
        "group",
        "label",
        "icon",
        "vectorKind",
        "symbol",
        "color",
        "nightColor",
        "opacity",
        "maxzoom",
        "attribution",
        "autoActivate",
        "sourceNote",
    }
)


def _feature_count(data: bytes) -> int | None:
    """Feature count if this is a WGS84 `[lng, lat]` FeatureCollection, else None.

    The same check `admin_geodata validate` runs, minus its `sys.exit`: a projected LV95 export
    dropped in the folder would otherwise draw a layer somewhere off the coast of Africa and
    nothing would say why.
    """
    try:
        doc = json.loads(data)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(doc, dict) or doc.get("type") != "FeatureCollection":
        return None
    features = doc.get("features")
    if not isinstance(features, list):
        return None
    sample = _first_coord(features)
    if sample is not None and (abs(sample[0]) > 180 or abs(sample[1]) > 90):
        return None
    return len(features)


async def _read_json(graph: GraphClient, state: SharePointSyncState, file: RemoteFile) -> dict[str, Any] | None:
    """A small JSON file from the source folder, or None if it is not readable as one."""
    try:
        raw = await graph.download(state.drive_id or "", file, max_bytes=_upload_max_bytes())
        doc = json.loads(raw)
    except (GraphError, ValueError, UnicodeDecodeError) as e:
        logger.warning("SharePoint: %s is not readable JSON (%s)", file.path, e)
        return None
    return doc if isinstance(doc, dict) else None


async def _merge_reference_layers(db: AsyncSession, incoming: list[dict[str, Any]]) -> None:
    """Write the pulled layers into `referenceLayers`, KEEPING every layer we did not pull.

    ⚠️ Merged by id rather than assigned. `admin_geodata`'s own writer replaces the section
    wholesale because a manifest is the complete statement of a station's layers; a SharePoint
    folder is not — the canton's WMS layers are loaded from a manifest and have no file in it,
    and a wholesale write here would delete them on the first poll.

    The history row is stamped `geodata`, which is what this write IS. A new source value would
    render as «Unbekannt» in Verwaltung › Letzte Änderungen, and an unattributed row on the one
    list read to find out who did what is worse than a slightly broad label.

    ⚠️ It operates on the RAW stored document and replaces exactly one list in it. It used to
    round-trip the whole thing through `load_stored_config(...).model_dump()`, which quietly made
    this poll the one writer that could not be guarded: a pydantic dump keeps only what the
    RUNNING schema declares, so any section a newer build writes and this one does not know about
    was dropped from a station's config by a background job nobody triggered — the trap
    `DeploymentConfigIn.sharepoint` itself carries a warning about. A layer list needs no
    validation here either: it was built by `_to_reference_layers` out of this module's own
    entries two lines ago.

    ⚠️ And it takes the row FOR UPDATE (`config_row(lock=True)`), because it is the ONE
    full-document writer with no `If-Match` to fall back on — nobody is holding a version for a
    scheduled poll. Without the lock an admin saving in the Verwaltung during the walk was simply
    overwritten by whatever this session had read before the download started.
    """
    row = await config_row(db, lock=True)
    await keep_previous(db, "geodata")
    current = dict(row.config_json or {})
    pulled = {layer["id"]: layer for layer in incoming if layer.get("id")}
    kept = [layer for layer in (current.get("referenceLayers") or []) if layer.get("id") not in pulled]
    current["referenceLayers"] = [*kept, *pulled.values()]
    row.config_json = current


# --- area: Checklisten ------------------------------------------------------------------


async def _sync_checklists(
    db: AsyncSession, graph: GraphClient, state: SharePointSyncState, files: list[RemoteFile], out: AreaOutcome
) -> AreaOutcome:
    """`<template>.json` plus its diagrams as `<template>-p<N>.<ext>` beside it.

    No pruning, unlike `admin_checklists load`: that command holds a manifest, which is a
    complete statement of the station's checklists, and may therefore delete what it does not
    name. A poll holds a folder listing, which may be a broken one — so a template that
    disappears is reported as missing and left in place.
    """
    templates = [f for f in files if f.suffix == ".json" and "/" not in f.path]
    assets = [f for f in files if f.suffix in _IMAGE_SUFFIXES and "/" not in f.path]
    refusal = await _refuses_to_empty(db, state, templates)
    if refusal:
        out.status, out.detail = "refused", refusal
        return out

    known = {f.name[: -len(".json")] for f in templates}
    stored: list[RemoteFile] = []  # only what this run holds the bytes of — see `_remember`
    progress.files(len(templates))
    for file in templates:
        progress.step()
        template_id = file.name[: -len(".json")]
        if not _SLUG_RE.match(template_id):
            out.skip("not a usable template id")
            logger.warning("SharePoint checklists: %s is not a usable template id — skipped", file.path)
            continue
        if not _changed(state, file):
            out.skipped += 1
            stored.append(file)
            continue
        doc = await _read_json(graph, state, file)
        if (
            doc is None
            or doc.get("id") != template_id
            or not (doc.get("phases") or doc.get("entries") or doc.get("steps"))
        ):
            out.skip("not a ChecklistTemplate whose id matches its file name")
            logger.warning(
                "SharePoint checklists: %s is not a ChecklistTemplate with id %r and phases/entries/steps — skipped",
                file.path,
                template_id,
            )
            continue
        await store_checklist_dataset(
            db,
            f"checklists:{template_id}",
            "checklists",
            str(doc.get("title") or template_id),
            "SharePoint",
            json.dumps(doc, ensure_ascii=False).encode("utf-8"),
            "application/json",
            "reference",
            f"-checklists_{template_id}.json",
        )
        out.imported += 1
        stored.append(file)

    for file in assets:
        stem = file.name[: -len(file.suffix)]
        match = _ASSET_RE.match(stem)
        if match is None or match.group("template") not in known:
            out.skip("not a «<Vorlage>-p<Seite>» diagram")
            logger.info("SharePoint checklists: %s is not a «<Vorlage>-p<Seite>» diagram — skipped", file.path)
            continue
        if not _changed(state, file):
            out.skipped += 1
            stored.append(file)
            continue
        template_id, page = match.group("template"), int(match.group("page"))
        try:
            data = await graph.download(state.drive_id or "", file, max_bytes=_upload_max_bytes())
        except GraphError as e:
            out.skip(_UNFETCHED)
            logger.warning("SharePoint checklists: %s could not be fetched (%s)", file.path, e)
            continue
        await store_checklist_dataset(
            db,
            f"checklists:{template_id}:p{page}",
            "checklists",
            None,
            None,
            data,
            _IMAGE_TYPES.get(file.suffix, "application/octet-stream"),
            "reference",
            f"-checklists_{template_id}_p{page}{file.suffix}",
        )
        out.imported += 1
        stored.append(file)

    out.missing = _remember(state, stored, listed=[*templates, *assets])
    return out


_IMAGE_TYPES = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
}


# --- area: Arbeitsmappe -----------------------------------------------------------------


async def _sync_workbook(
    db: AsyncSession, graph: GraphClient, state: SharePointSyncState, files: list[RemoteFile], out: AreaOutcome
) -> AreaOutcome:
    """The station workbook — parsed by the SAME planner the admin preview runs, applied only
    when that planner refuses nothing and empties nothing.

    ⚠️ The interactive import asks for a confirmation, and this path has nobody to ask. So the
    confirmation becomes a CONDITION: an upload whose preview would have shown a refused row,
    a deactivation or an emptied config section is not applied — the area reports
    `needs_review` with the reason, and a person opens Verwaltung › Stationsdaten and decides.
    Everything else about the import is unchanged: upsert-only, one transaction, all-or-nothing.
    """
    from .api.station_workbook import apply_workbook, plan_workbook

    books = [f for f in files if f.suffix == ".xlsx" and not f.name.startswith("~$")]
    refusal = await _refuses_to_empty(db, state, books)
    if refusal:
        out.status, out.detail = "refused", refusal
        return out
    if not books:
        return out
    if len(books) > 1:
        out.status = "needs_review"
        out.detail = f"{len(books)} .xlsx files in this folder — leave exactly one, or point the source at the file."
        out.skipped = len(books)
        return out

    progress.files(len(books))
    progress.step()
    file = books[0]
    if not _changed(state, file):
        out.skipped = 1
        out.missing = _remember(state, books)
        return out
    try:
        data = await graph.download(state.drive_id or "", file, max_bytes=_upload_max_bytes())
    except GraphError as e:
        out.status, out.detail = "unreachable", str(e)[:400]
        return out

    plan = await plan_workbook(db, data, lock=True)
    if not plan.preview.ok:
        out.status = "needs_review"
        out.detail = "the workbook has rows the import refuses: " + " · ".join(plan.preview.errors[:3])
        return out
    if plan.preview.emptied:
        out.status = "needs_review"
        out.detail = "this workbook would empty " + ", ".join(plan.preview.emptied) + " — confirm it in Verwaltung"
        return out
    deactivations = sum(s.removed_total for s in plan.preview.sheets if s.removal_kind == "deactivated")
    if deactivations:
        out.status = "needs_review"
        out.detail = f"this workbook would deactivate {deactivations} person(s) — confirm it in Verwaltung"
        return out

    await apply_workbook(db, plan, actor_id=None)
    out.imported = 1
    # ⚠️ Remembered only AFTER the apply. A workbook whose import raised must be retried on the
    # next poll, not recorded as done.
    out.missing = _remember(state, books)
    return out


_HANDLERS = {
    "plans": _sync_plans,
    "geodata": _sync_geodata,
    "checklists": _sync_checklists,
    "workbook": _sync_workbook,
}


# --- status -----------------------------------------------------------------------------


async def sharepoint_status(db: AsyncSession) -> dict[str, Any]:
    """What the admin System card renders: per area, the last run and what it did.

    Deliberately answers even when the connector is off — «nicht eingerichtet» is a state an
    operator needs to be able to read, and a card that renders nothing at all is the same shape
    on the screen as a card whose fetch failed.
    """
    await load_credentials(db)
    creds = sharepoint_credentials()
    config = await sharepoint_settings(db)
    rows = {r.area: r for r in (await db.execute(select(SharePointSyncState))).scalars()}
    # Read LIVE, not off the last run's report: an object stays unreachable until somebody gives
    # it coordinates, and that can happen (or fail to) long after the run that created it.
    blind = len(await objects_without_coordinates(db)) if any(s.area == "plans" for s in config.sources) else 0
    areas = []
    for source in config.sources:
        row = rows.get(source.area)
        # ⚠️ An object with plans and no coordinates is said on the card (`objectsWithoutCoordinates`,
        # worded by the app), not in the run's status, because it is not the RUN that is wrong:
        # every plan arrived. `useObjectPlans` surfaces an Einsatzobjekt by distance, so an object
        # without coordinates never appears at an incident and its sheets are reachable by nobody —
        # invisible until it is said out loud. Grading the area `needs_review` for it would also
        # drop the delta cursor on every poll for as long as one object stays ungeocoded.
        detail = row.detail if row else None
        areas.append(
            {
                "area": source.area,
                "path": source.path,
                "site": source.siteUrl or (f"drive {source.driveId}" if source.driveId else None),
                "status": row.status if row else "pending",
                "detail": detail,
                #: Objects with plans and no coordinates (plans area only), read live — the card
                #: words it (SystemView · spNoCoords).
                "objectsWithoutCoordinates": blind if source.area == "plans" else 0,
                "imported": row.imported if row else 0,
                "skipped": row.skipped if row else 0,
                "missing": len(row.missing or []) if row else 0,
                "lastRunAt": row.last_run_at.isoformat() if row and row.last_run_at else None,
                "lastSuccessAt": row.last_success_at.isoformat() if row and row.last_success_at else None,
            }
        )
    return {
        "configured": creds is not None and bool(config.sources),
        "credentials": creds is not None,
        "intervalMinutes": config.intervalMinutes,
        "secretExpiresInDays": secret_expiry_days(),
        "areas": areas,
    }


__all__ = [
    "AREAS",
    "AreaOutcome",
    "secret_expiry_days",
    "sharepoint_credentials",
    "sharepoint_settings",
    "sharepoint_status",
    "sync_sharepoint",
]
