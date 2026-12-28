"""Reference data (global): list, download, replace, fetch-trigger (deferred)."""

import hashlib
import inspect
import json
import re
from collections.abc import Callable
from types import ModuleType
from urllib.parse import quote

import anyio
import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import TypeAdapter
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import compact_reference, plan_tiles, reference_history, storage
from ..auth.dependencies import CurrentAdmin, OptionalUser, UserOrAdmin
from ..board_templates import board_template_problem
from ..checklist_templates import template_problem
from ..database import get_db
from ..deployment_config import read_config
from ..models import ObjectSite, PlanAlignment, PlanAlignmentEvent, PlanRevision, ReferenceDataset, User
from ..plan_floors import fit_publishable, load_floors
from ..plan_manifest import PlanManifest, current_plan_manifest
from ..plan_revision_info import revision_page_count
from ..plans import (
    TooLargeError,
    brief_lock_wait,
    lock_object_plans,
    plan_identity,
    plan_target,
    plans_pull_enabled,
    pull_one_plan,
    store_plan,
)
from ..reference_encoding import EncodedCache, encoded_response, etag_matches
from ..schemas import ReferenceDatasetOut
from ..services.vehicle_inventory import inventory_problem
from .media import refuse_too_many_pixels

router = APIRouter(prefix="/reference", tags=["reference"])

# Allowlist for replace_reference: reference datasets are PDFs (plans), JSON-shaped
# (geojson symbols/geodata, checklist templates), or images (checklist diagram assets).
# Reject anything else with 415. Some browsers send application/octet-stream for .geojson —
# allow it only when the id is a geo:/symbols:/checklists: JSON slot (those are JSON-parsed below).
_ALLOWED_REFERENCE_TYPES = {
    "application/pdf",
    "application/json",
    "application/geo+json",
    "text/json",
}
# Checklist image assets (checklists:<id>:p<N>) — the playbook figures and Anleitung step pictures.
_ALLOWED_IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp", "image/svg+xml"}


def _checklist_role(dataset_id: str) -> str | None:
    """Classify a `checklists:` dataset id: 'template' (`checklists:fu-aktion`, a JSON
    ChecklistTemplate) vs 'asset' (`checklists:el-playbook:p12`, a diagram image). Returns
    None for non-checklist ids. Assets carry a second colon-separated segment."""
    if not dataset_id.startswith("checklists:"):
        return None
    return "asset" if ":" in dataset_id[len("checklists:") :] else "template"


def _validate_checklist_template(data: bytes) -> None:
    """Cheap shape check on an uploaded checklist template so a malformed one is rejected at
    upload, not shipped to the field. Requires id/kind/title and exactly one of phases/entries
    (a ``manual`` Anleitung: ``device`` + ``steps`` instead); a ``visit`` template's items are
    checked for their answer types (app/checklist_templates)."""
    try:
        tpl = json.loads(data)
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=422, detail=f"Checkliste ist kein gültiges JSON: {e}") from e
    problem = template_problem(tpl)
    if problem:
        raise HTTPException(status_code=422, detail=problem)


_BOARD_TEMPLATE_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")


def _is_tafel_slot(dataset_id: str) -> bool:
    """Anything under `tafel:` — what the board-template rules apply to, valid id or not."""
    return dataset_id.startswith("tafel:")


def _is_board_template(dataset_id: str) -> bool:
    """`tafel:<id>` with a valid template id (the client's regex, src/lib/boardTemplates ·
    isTafelTemplateId) — a board template (app/board_templates, the Tafel's pages). No assets."""
    rest = dataset_id[len("tafel:") :]
    return _is_tafel_slot(dataset_id) and len(rest) <= 64 and bool(_BOARD_TEMPLATE_ID.match(rest))


def _validate_board_template(dataset_id: str, data: bytes) -> None:
    """An uploaded board template must be a valid `board-template/1` (the pydantic model, unknown
    keys refused) stored under its OWN id — a malformed one is a 422 here, never a blank page on a
    tablet, and a file under another template's slot would replace that one."""
    if not _is_board_template(dataset_id):
        raise HTTPException(status_code=422, detail=f"Ungültige Kennung {dataset_id!r} – erwartet tafel:<a-z, 0-9, ->")
    try:
        tpl = json.loads(data)
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=422, detail=f"Vorlage ist kein gültiges JSON: {e}") from e
    problem = board_template_problem(tpl)
    if problem:
        raise HTTPException(status_code=422, detail=problem)
    if tpl.get("id") != dataset_id[len("tafel:") :]:
        raise HTTPException(
            status_code=422, detail=f"Die «id» der Vorlage ({tpl.get('id')!r}) ist nicht die Kennung {dataset_id!r}"
        )


_INVENTORY_ID = re.compile(r"^inventory:(?P<vehicle>[a-z0-9][a-z0-9-]{0,39})(?::(?P<photo>[a-z0-9][a-z0-9-]{0,39}))?$")
_ALLOWED_PHOTO_TYPES = {"image/jpeg", "image/png", "image/webp"}


def _inventory_role(dataset_id: str) -> str | None:
    """'list' (`inventory:pio`, a `vehicle-inventory/1` document) vs 'photo' (`inventory:pio:<photo>`,
    one vehicle side); None for every other id. Anything else under `inventory:` is a 422."""
    if not dataset_id.startswith("inventory:"):
        return None
    m = _INVENTORY_ID.match(dataset_id)
    if m is None:
        raise HTTPException(
            status_code=422, detail=f"Ungültige Kennung {dataset_id!r} – erwartet inventory:<Fahrzeug>[:<Foto>]"
        )
    return "photo" if m["photo"] else "list"


def _validate_inventory(dataset_id: str, data: bytes) -> None:
    """A tool list must be valid and stored under its OWN vehicle – a wrong one is a 422 here,
    never an arrow into nowhere on a tablet."""
    try:
        doc = json.loads(data)
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=422, detail=f"Geräteliste ist kein gültiges JSON: {e}") from e
    problem = inventory_problem(doc)
    if problem is None and f"inventory:{doc['id']}" != dataset_id:
        problem = f"Die «id» der Liste ({doc['id']!r}) ist nicht die Kennung {dataset_id!r}"
    if problem:
        raise HTTPException(status_code=422, detail=problem)


_LISTING = TypeAdapter(list[ReferenceDatasetOut])


@router.get("", response_model=list[ReferenceDatasetOut])
async def list_reference(request: Request, _user: UserOrAdmin, db: AsyncSession = Depends(get_db)) -> Response:
    """Global datasets only (symbols + geodata); per-object plans live under /objects. Every start of
    the app asks for it and it changes a few times a month, so an unchanged list is a 304."""
    rows = (
        await db.execute(
            select(ReferenceDataset).where(ReferenceDataset.object_id.is_(None)).order_by(ReferenceDataset.id)
        )
    ).scalars()
    body = _LISTING.dump_json(_LISTING.validate_python(rows.all(), from_attributes=True))
    headers = {"ETag": f'W/"{hashlib.sha256(body).hexdigest()[:32]}"', "Cache-Control": _CURRENT_CACHE_CONTROL}
    if etag_matches(request.headers.get("if-none-match"), headers["ETag"]):
        return Response(status_code=304, headers={**headers, "Vary": "Accept-Encoding"})
    return Response(body, media_type="application/json", headers=headers)


@router.get("/plans/manifest")
async def plan_manifest(_user: UserOrAdmin, db: AsyncSession = Depends(get_db)) -> PlanManifest:
    """List the current object-plan PDFs for offline download."""
    return await current_plan_manifest(db)


def _coords_bbox(node, acc: list[float]) -> None:
    """Expand `acc` = [minx, miny, maxx, maxy] over every [lon, lat] pair under a geometry's
    `coordinates` (any nesting: point → multipolygon)."""
    if isinstance(node, (list, tuple)):
        if len(node) >= 2 and isinstance(node[0], (int, float)) and isinstance(node[1], (int, float)):
            x, y = float(node[0]), float(node[1])
            acc[0], acc[1], acc[2], acc[3] = min(acc[0], x), min(acc[1], y), max(acc[2], x), max(acc[3], y)
        else:
            for child in node:
                _coords_bbox(child, acc)


def _feature_bbox(feat: dict) -> tuple[float, float, float, float] | None:
    geom = feat.get("geometry") if isinstance(feat, dict) else None
    if not isinstance(geom, dict):
        return None
    acc = [float("inf"), float("inf"), float("-inf"), float("-inf")]
    _coords_bbox(geom.get("coordinates"), acc)
    for g in geom.get("geometries", []) or []:  # GeometryCollection
        _coords_bbox(g.get("coordinates"), acc)
    return None if acc[0] == float("inf") else (acc[0], acc[1], acc[2], acc[3])


def _overlaps(a: tuple, b: tuple) -> bool:
    return not (a[2] < b[0] or a[0] > b[2] or a[3] < b[1] or a[1] > b[3])


def _load_geojson(storage_key: str) -> dict:
    """Blocking read + parse, meant to be run via `anyio.to_thread.run_sync`."""
    return json.loads(storage.get_bytes(storage_key))


type _Box = tuple[float, float, float, float]


def _crop(storage_key: str, qbox: _Box) -> dict | None:
    """The layer's features that touch `qbox`; None when the file is no FeatureCollection."""
    fc = _load_geojson(storage_key)
    feats = fc.get("features") if isinstance(fc, dict) else None
    if not isinstance(feats, list):
        return None
    return {**fc, "features": [f for f in feats if (bb := _feature_bbox(f)) is None or _overlaps(bb, qbox)]}


def _cropped_geojson(storage_key: str, qbox: _Box) -> bytes | None:
    """Read, parse, crop to `qbox` AND encode – the whole job, in one worker thread (hunt
    24.11.2026, performance F6): the crop walks every coordinate of a region-wide layer and the
    encode writes megabytes, and both ran on the event loop, stalling every other request. Bytes
    as JSONResponse would render them; None when the file is no FeatureCollection."""
    crop = _crop(storage_key, qbox)
    return None if crop is None else compact_reference.dump(crop)


def _compact_crop(storage_key: str, qbox: _Box) -> bytes | None:
    """The same cut in columns (app/compact_reference), or as GeoJSON where they cannot say it."""
    crop = _crop(storage_key, qbox)
    return None if crop is None else compact_reference.compact_geojson(crop) or compact_reference.dump(crop)


#: Finished answers: crops, whole layers, the registers. ~0.7 MB is one Einsatz area across the
#: station's nine layers and ~2 MB every layer and register whole, so ~30 areas beside them.
_crop_cache = EncodedCache(max_bytes=25 * 1024 * 1024)
_crop_locks = _crop_cache.locks


def _source(*parts: Callable[..., object] | ModuleType) -> str:
    return hashlib.sha256("".join(inspect.getsource(part) for part in parts).encode()).hexdigest()


#: What decides an answer besides the stored bytes: the code that cuts it and lays it out. In the ETag
#: instead of the build's commit, which made every deploy send every device its unchanged crops again.
_CUT_CODE = _source(_coords_bbox, _feature_bbox, _overlaps, _load_geojson, _crop, _cropped_geojson, _compact_crop)
_COLUMNS_CODE = _source(compact_reference)


def _derived_etag(storage_key: str, *, compact: bool, qbox: _Box | None = None) -> str:
    """The tag of what is made from the stored bytes, the same in every coding (hence weak). Bytes
    under a storage key never change (`storage.new_key`), so the key stands for them."""
    parts = [storage_key, _COLUMNS_CODE if compact else "", *((_CUT_CODE, str(qbox)) if qbox else ())]
    return f'W/"{hashlib.sha256("|".join(parts).encode()).hexdigest()[:32]}"'


#: The stored JSON that has a column form (app/compact_reference), by the first part of its id.
_COMPACT: dict[str, Callable[[object], bytes | None]] = {
    "geo": compact_reference.compact_geojson,
    "addresses": compact_reference.compact_addresses,
    "gwr": compact_reference.compact_buildings,
}


def _stored_answer(storage_key: str, compact: Callable[[object], bytes | None] | None) -> bytes:
    """The stored file, or its column form where it has one that says exactly the same."""
    raw = storage.get_bytes(storage_key)
    if compact is None:
        return raw
    try:
        return compact(json.loads(raw)) or raw
    except ValueError:  # stored although it is no JSON (`replace_reference` keeps a broken layer)
        return raw


#: Text goes out compressed and kept. Larger than this it is no station file, and stays on the disk.
_MAX_KEPT_FILE = 64 * 1024 * 1024
_TEXT_TYPES = ("application/json", "application/geo+json", "text/json", "image/svg+xml")


def _is_text(media_type: str | None) -> bool:
    return (media_type or "").startswith(_TEXT_TYPES)


#: The same two headers `api/branding · serve_branding` puts on an admin-uploaded asset, and
#: for the same reason: `image/svg+xml` is an accepted checklist-diagram type, and an SVG is a
#: DOCUMENT — navigate straight to it and any `<script>` inside runs on this origin, with the
#: reader's session. `sandbox` plus a `default-src 'none'` fallback for `script-src` stops that
#: while leaving the file perfectly good as an `<img src>`, which is how the Checkliste surface
#: uses it; `nosniff` covers a browser deciding a file was more interesting than its type.
_SANDBOXED_SVG_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
}

#: A request that NAMES its revision (`?v=3`) can only ever be answered with the same bytes —
#: `plans.store_plan` writes changed bytes as a new ``plan_revisions`` row, so the version is part
#: of the identity, never a hint. Say so, or the browser applies heuristic freshness and asks
#: again for every megabyte of an «RWA» sheet on every open (18.09.2026). ``private`` because the
#: dataset is behind the session — a shared proxy must not keep it.
_PINNED_CACHE_CONTROL = "private, max-age=31536000, immutable"
#: …and the CURRENT bytes of the same dataset live at an address that DOES change under them, so
#: they are revalidated every time. ETag/Last-Modified (FileResponse sets both) make that a 304.
_CURRENT_CACHE_CONTROL = "private, no-cache"


#: The UNCOMPRESSED size of what follows, for a client that counts its own download.
#: ``GZipMiddleware`` rewrites ``Content-Length`` to the COMPRESSED length while the browser's
#: stream hands out decoded bytes, so a Leitungen layer measuring itself against that header would
#: claim «3.4 MB von 900 KB». The Ebenen row divides by this one instead (frontend
#: ``lib/layerData``); a response without it simply has no bar.
_RAW_BYTES_HEADER = "X-Raw-Bytes"


def _download_headers(pinned: bool, media_type: str | None, extra: dict[str, str] | None = None) -> dict[str, str]:
    headers = {"Cache-Control": _PINNED_CACHE_CONTROL if pinned else _CURRENT_CACHE_CONTROL}
    if (media_type or "").startswith("image/svg+xml"):
        headers.update(_SANDBOXED_SVG_HEADERS)
    if extra:
        headers.update(extra)
    return headers


def _raw_bytes(storage_key: str) -> dict[str, str]:
    """``X-Raw-Bytes`` for a stored blob — absent when its size cannot be read."""
    try:
        return {_RAW_BYTES_HEADER: str(storage.size(storage_key))}
    except OSError:
        return {}


@router.get("/{dataset_id}")
async def download_reference(
    dataset_id: str,
    request: Request,
    _user: UserOrAdmin,
    bbox: str | None = Query(default=None, description="Crop geo: GeoJSON to west,south,east,north"),
    form: str | None = Query(
        default=None, max_length=16, description="`c1` = geo:/addresses/gwr in columns where that is exact"
    ),
    v: int | None = Query(default=None, ge=1, description="Exact pinned revision (plans)"),
    db: AsyncSession = Depends(get_db),
):
    if dataset_id == "gwr" and (await read_config(db)).map.buildingRegister is False:
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    ds = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id == dataset_id))).scalar_one_or_none()
    if ds is None or not ds.storage_key or not storage.exists(ds.storage_key):
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    # `v` names an exact pinned revision — an incident's bound sheet survives replacement. On a
    # dataset that HAS revisions, an unknown v is a real 404; on one that has none (geo layers,
    # symbol packs) the same parameter is only ever a cache key and falls through to the file.
    if v is not None and v != ds.current_version:
        revision = await db.get(PlanRevision, (dataset_id, v))
        if revision is not None and storage.exists(revision.storage_key):
            return FileResponse(
                storage.local_path(revision.storage_key),
                media_type=revision.content_type or None,
                headers=_download_headers(True, revision.content_type, _raw_bytes(revision.storage_key)),
            )
        has_revisions = (
            await db.execute(select(PlanRevision.version).where(PlanRevision.dataset_id == dataset_id).limit(1))
        ).first() is not None
        if has_revisions:
            raise HTTPException(status_code=404, detail="Planversion nicht gefunden")
    # Everything is read. The answer below may wait for others that are being made (`_make_slots`), and
    # must not keep a database connection from the rest of the server meanwhile.
    await db.commit()
    # Optional spatial crop: the Leitungskataster layers are region-wide (tens of MB); a client
    # caching/rendering only the incident area passes a bbox so we return just the intersecting
    # features. Cheap AABB test on each feature's coordinate bounds (errs toward inclusion).
    compact = _COMPACT.get(dataset_id.partition(":")[0]) if form == compact_reference.FORM else None
    if bbox and dataset_id.startswith("geo:"):
        try:
            w, s, e, n = (float(v) for v in bbox.split(","))
            qbox = (min(w, e), min(s, n), max(w, e), max(s, n))
            # The crop is a function of the stored bytes and the box, so its ETag is too: a
            # device revalidating its copy gets a 304 before any cut or cache lookup.
            # Vary on every variant, the 304 included: every coding shares the ETag.
            headers = {
                "ETag": _derived_etag(ds.storage_key, compact=compact is not None, qbox=qbox),
                "Cache-Control": _CURRENT_CACHE_CONTROL,
                "Vary": "Accept-Encoding",
            }
            if etag_matches(request.headers.get("if-none-match"), headers["ETag"]):
                return Response(status_code=304, headers=headers)
            # Read, parse, crop, encode and compress in ONE thread hop, once per layer and box:
            # at tens of megabytes each step would otherwise freeze the event
            # loop – every other tablet's polling stalls behind one bbox crop.
            storage_key = ds.storage_key
            cut = _compact_crop if compact else _cropped_geojson
            answer = await encoded_response(
                request,
                _crop_cache,
                (storage_key, compact is not None, qbox),
                lambda: cut(storage_key, qbox),
            )
            if answer is not None:
                response, raw_len = answer
                response.headers.update({**headers, _RAW_BYTES_HEADER: str(raw_len)})
                response.headers["Content-Type"] = "application/json" if compact else "application/geo+json"
                return response
        except (ValueError, TypeError, OSError):
            pass  # malformed bbox / unreadable → fall through to the full file
    media_type = ds.content_type or None
    # Replaced between the device's look at the list and this request: these are the new bytes, and the
    # browser must not keep them for a year under the old version's address.
    headers = _download_headers(v == ds.current_version, media_type)
    # An ETag for every stored file, and the 304 that goes with it: `FileResponse` sends a tag but
    # never answers one, so a device paid for a whole Leitungen layer on every look at the map.
    if ds.kind in {"addresses", "gwr", "map:base", "map:photo"} and ds.source_digest and not compact:
        headers["ETag"] = f'W/"{ds.source_digest}"'
    else:
        headers["ETag"] = _derived_etag(ds.storage_key, compact=compact is not None)
        if not _is_text(media_type):  # sent byte for byte: a strong tag, which a range request needs
            headers["ETag"] = headers["ETag"].removeprefix("W/")
    headers["Vary"] = "Accept-Encoding"
    if etag_matches(request.headers.get("if-none-match"), headers["ETag"]):
        return Response(status_code=304, headers=headers)
    if ds.kind == "pdf" and (ds.object_id is not None or dataset_id.startswith("plan:")):
        headers["X-Plan-Version"] = str(ds.current_version)
    kept = await _kept_file(request, ds.storage_key, media_type, compact) if "range" not in request.headers else None
    if kept is not None:
        response, raw_len = kept
        response.headers.update({**headers, _RAW_BYTES_HEADER: str(raw_len)})
        response.headers["Content-Type"] = "application/json" if compact else media_type or ""
        return response
    return FileResponse(
        storage.local_path(ds.storage_key),
        media_type=media_type,
        headers={**headers, **_raw_bytes(ds.storage_key)},
    )


async def _kept_file(
    request: Request, storage_key: str, media_type: str | None, compact: Callable[[object], bytes | None] | None
) -> tuple[Response, int] | None:
    """A stored text file, compressed once and kept (app/reference_encoding); None for every other file
    (a PDF, a picture, a map slice), which goes out from the disk as it is."""
    try:
        if not _is_text(media_type) or storage.size(storage_key) > _MAX_KEPT_FILE:
            return None
        return await encoded_response(
            request,
            _crop_cache,
            (storage_key, compact is not None),
            lambda: _stored_answer(storage_key, compact),
            improve=compact is not None,
        )
    except OSError:
        return None


async def _plan_revision_key(db: AsyncSession, dataset_id: str, v: int) -> str:
    """The stored bytes one pinned plan revision names — the only thing a tile is ever drawn from."""
    revision = await db.get(PlanRevision, (dataset_id, v))
    if revision is None or "pdf" not in (revision.content_type or "") or not storage.exists(revision.storage_key):
        raise HTTPException(status_code=404, detail="Planversion nicht gefunden")
    return revision.storage_key


#: PDFium is one lock wide (app/pdfium_lock), so more threads than this would only queue on it
#: while holding a worker thread each.
_tile_limiter = anyio.CapacityLimiter(2)


@router.get("/{dataset_id}/tiles")
async def plan_tile_manifest(
    dataset_id: str,
    _user: UserOrAdmin,
    v: int = Query(ge=1, description="Exact pinned revision"),
    db: AsyncSession = Depends(get_db),
):
    """The tile pyramid of one plan revision (app/plan_tiles): page sizes and levels, plus
    `complete` — whether the background fill has finished. 404 = this revision has no pyramid
    (not a PDF, unreadable, a long reader document) and the client keeps its pdf.js path.

    ⚠️ Revalidated, never immutable: the geometry cannot change, but `complete` does."""
    key = await _plan_revision_key(db, dataset_id, v)
    if plan_tiles.is_unsupported(key):
        raise HTTPException(status_code=404, detail="Keine Kacheln für diesen Plan")
    try:
        doc = await anyio.to_thread.run_sync(plan_tiles.manifest, key, limiter=_tile_limiter)
    except plan_tiles.TileError as e:
        raise HTTPException(status_code=404, detail="Keine Kacheln für diesen Plan") from e
    except Exception as e:  # PDFium could not read it: say «no pyramid», the PDF itself still serves
        plan_tiles.mark_unsupported(key)
        raise HTTPException(status_code=404, detail="Keine Kacheln für diesen Plan") from e
    return JSONResponse(doc, headers={"Cache-Control": _CURRENT_CACHE_CONTROL})


@router.get("/{dataset_id}/tiles/{v}/{page}/{z}/{x}/{y}")
async def plan_tile(
    dataset_id: str,
    v: int,
    page: int,
    z: int,
    x: int,
    y: int,
    _user: UserOrAdmin,
    db: AsyncSession = Depends(get_db),
):
    """One tile. The revision is part of the PATH, so the address is immutable by construction
    and every cache may keep it for good. A tile whose block the fill has not reached yet is
    rendered on the spot (one PDFium pass draws its sixteen neighbours with it)."""
    key = await _plan_revision_key(db, dataset_id, v)
    if min(v, page, z, x, y) < 0 or plan_tiles.is_unsupported(key):
        raise HTTPException(status_code=404, detail="Kachel nicht gefunden")
    try:
        tile_key = await anyio.to_thread.run_sync(plan_tiles.tile, key, page, z, x, y, limiter=_tile_limiter)
    except plan_tiles.TileError as e:
        raise HTTPException(status_code=404, detail="Kachel nicht gefunden") from e
    return FileResponse(
        storage.local_path(tile_key),
        media_type="image/webp",
        headers={"Cache-Control": _PINNED_CACHE_CONTROL},
    )


@router.get("/{dataset_id}/alignments")
async def dataset_alignments(
    dataset_id: str,
    _user: UserOrAdmin,
    v: int | None = Query(default=None, ge=1),
    db: AsyncSession = Depends(get_db),
):
    """The station's APPROVED alignments for one plan revision — what an incident binds to.

    Only explicitly approved rows are published, and only where the fit is meaningful: a
    single-page original, or a FLOOR PACK whose fit was measured on one of its floor pages (the
    convention puts the building at the same paper position on every page, so that one fit is
    shared by all of them). The gate is re-checked here against the PDF itself, so a historical
    or hand-seeded approval on an ordinary multi-page document can never leak a fit the field
    viewer would apply to stitched coordinates. ``floors`` lists the pack's page → Geschoss
    assignment; an incident pins it together with the version.
    """
    ds = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id == dataset_id))).scalar_one_or_none()
    if ds is None:
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    version = v if v is not None else ds.current_version
    alignments: list[dict] = []
    rows = (
        await db.execute(
            select(PlanAlignment)
            .where(
                PlanAlignment.dataset_id == dataset_id,
                PlanAlignment.plan_version == version,
                PlanAlignment.status == "approved",
            )
            .order_by(PlanAlignment.page, PlanAlignment.id)
        )
    ).scalars()
    revision = await db.get(PlanRevision, (dataset_id, version))
    page_count = await revision_page_count(revision.storage_key) if revision else None
    floors = await load_floors(db, dataset_id, version)
    for row in rows:
        if not fit_publishable(page_count, row.page, floors):
            continue
        approval_id = (
            await db.execute(
                select(PlanAlignmentEvent.id)
                .where(PlanAlignmentEvent.alignment_id == row.id, PlanAlignmentEvent.action == "approve")
                .order_by(PlanAlignmentEvent.id.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        alignments.append(
            {
                "id": row.id,
                "approval_id": approval_id,
                "page": row.page,
                "pairs": row.pairs,
                "aspect": row.aspect,
                "scale_m_per_u": row.scale_m_per_u,
                "approved_at": row.approved_at.isoformat() if row.approved_at else None,
            }
        )
    return {
        "dataset_id": dataset_id,
        "plan_version": version,
        "revision_url": f"/api/reference/{quote(dataset_id, safe='')}?v={version}",
        "page_count": page_count,
        "floors": [f.as_dict() for f in floors],
        "alignments": alignments,
    }


@router.put("/{dataset_id}", response_model=ReferenceDatasetOut)
async def replace_reference(
    dataset_id: str,
    _admin: CurrentAdmin,
    actor: OptionalUser,
    file: UploadFile = File(...),
    title: str | None = Form(default=None),
    source_note: str | None = Form(default=None),
    db: AsyncSession = Depends(get_db),
) -> ReferenceDataset:
    """Replace one reference dataset's file. An Objektplan (``plan:…``) waits for its object at most
    `plans.LOCK_WAIT_MS` – also on its first import, while a run's own insert of the row is not
    visible yet and the generic path below would wait on its key."""
    if dataset_id.startswith("plan:"):
        async with brief_lock_wait(db):
            return await _replace_reference(db, dataset_id, actor, file, title, source_note)
    return await _replace_reference(db, dataset_id, actor, file, title, source_note)


async def _replace_reference(
    db: AsyncSession,
    dataset_id: str,
    actor: User | None,
    file: UploadFile,
    title: str | None,
    source_note: str | None,
) -> ReferenceDataset:
    # The id `store_plan` writes for (object, module): lock 3 FIRST, then read – the object or its
    # row may be a run's, not yet committed, and must not be taken for «no such plan». Any
    # `plan:<uuid>:<module>` id takes the lock – also a legacy module label (`Plan:West`) that
    # writes through the plain replace below – so two replaces can't both bump to one version.
    canonical = plan_target(dataset_id)
    identity = plan_identity(dataset_id)
    if identity is not None:
        await lock_object_plans(db, identity[0])
    ds = (
        await db.execute(
            select(ReferenceDataset).where(ReferenceDataset.id == dataset_id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    content_type = file.content_type or "application/octet-stream"
    cl_role = _checklist_role(dataset_id)
    # octet-stream is tolerated only for JSON-backed slots (geo:/symbols:/checklist templates),
    # which are parsed below. Checklist diagram assets accept images instead.
    board = _is_tafel_slot(dataset_id)
    inventory = _inventory_role(dataset_id)
    is_json_slot = dataset_id.startswith(("geo:", "symbols:")) or cl_role == "template" or board or inventory == "list"
    if cl_role == "asset":
        if content_type not in _ALLOWED_IMAGE_TYPES and not (content_type == "application/octet-stream"):
            raise HTTPException(
                status_code=415,
                detail=f"Dateityp {content_type!r} nicht erlaubt (Checklisten-Diagramm erwartet ein Bild)",
            )
    elif inventory == "photo":
        if ds is not None:  # devices keep it under its address for good (src/lib/inventory · photoUrl)
            raise HTTPException(status_code=409, detail="Dieses Foto ist schon gespeichert")
        if content_type not in _ALLOWED_PHOTO_TYPES:
            raise HTTPException(
                status_code=415, detail=f"Dateityp {content_type!r} nicht erlaubt (Fahrzeugfoto: JPEG, PNG oder WebP)"
            )
    elif content_type not in _ALLOWED_REFERENCE_TYPES and not (
        content_type == "application/octet-stream" and is_json_slot
    ):
        raise HTTPException(
            status_code=415,
            detail=f"Dateityp {content_type!r} nicht erlaubt (erwartet: PDF oder GeoJSON/JSON)",
        )
    data = await file.read()
    if cl_role == "template":
        _validate_checklist_template(data)  # reject a malformed template with 422 before storing
    if board:
        _validate_board_template(dataset_id, data)
    if inventory == "list":
        _validate_inventory(dataset_id, data)
    # An Objektplan replacement goes through the ONE plan write path (app/plans.py · store_plan):
    # revision pinning, identical-bytes dedupe, the alignment job and lock 3 all live there, and
    # this route must not fork a second, revision-less way of writing the same dataset – also not
    # for a plan id whose row does not exist yet. A row that exists without an object (from before
    # plans had one) stays what it was on main: a plain replace below, no revision, no job.
    target = ((ds.object_id, ds.module) if ds.object_id else None) if ds is not None else canonical
    if dataset_id.startswith("plan:") and target is not None:
        obj = await db.get(ObjectSite, target[0], populate_existing=True)
        if obj is None and ds is None:
            raise HTTPException(status_code=404, detail="Objekt nicht gefunden")
        if obj is not None:
            if content_type not in ("application/pdf", "application/octet-stream"):
                raise HTTPException(
                    status_code=415, detail=f"Dateityp {content_type!r} nicht erlaubt (Objektplan erwartet ein PDF)"
                )
            return await store_plan(
                db,
                obj,
                target[1] or dataset_id.split(":")[-1],
                data,
                title=title,
                source_note=source_note,
                actor_id=actor.id if actor else None,
            )
    kind = (
        "tafel"
        if board
        else "checklists"
        if cl_role
        else "inventory"
        if inventory
        else "geojson"
        if "json" in content_type or dataset_id.startswith("geo:")
        else "symbols"
        if dataset_id.startswith("symbols:")
        else "pdf"
    )
    feature_count = None
    if kind in ("geojson", "symbols"):
        try:
            parsed = json.loads(data)
            if isinstance(parsed, dict) and isinstance(parsed.get("features"), list):
                feature_count = len(parsed["features"])
        except (ValueError, TypeError):
            pass

    key = storage.new_key("reference", f"-{dataset_id.replace(':', '_')}")
    storage.put_bytes(key, data)
    if cl_role == "asset" or inventory == "photo":  # decoded on every device that opens it
        await refuse_too_many_pixels(key)
    old_key = ds.storage_key if ds is not None else None
    if old_key and dataset_id.startswith("plan:"):
        # a legacy plan row may still have revisions an Einsatz downloads by version: their bytes stay
        pinned = select(PlanRevision.version).where(PlanRevision.storage_key == old_key).limit(1)
        if (await db.execute(pinned)).first() is not None:
            old_key = None
    if reference_history.tracked(dataset_id):
        old_key = None  # the history keeps the old file
        await reference_history.keep(
            db,
            dataset_id,
            ds,
            "replaced" if ds is not None else "created",
            title=title or (ds.title if ds is not None else None),
            actor_id=actor.id if actor else None,
        )
    storage.replaced_in_transaction(db, new_key=key, old_key=old_key)

    if ds is None:
        ds = ReferenceDataset(id=dataset_id, kind=kind)
        db.add(ds)
    else:
        ds.current_version += 1
    ds.kind = kind
    ds.title = title or ds.title or dataset_id
    ds.source_note = source_note if source_note is not None else ds.source_note
    ds.source_type = "uploaded"
    ds.storage_key = key
    ds.content_type = content_type
    ds.size_bytes = len(data)
    ds.feature_count = feature_count
    ds.updated_by = actor.id if actor else None
    await db.flush()
    await db.refresh(ds)
    return ds


@router.post("/tafel/prune")
async def prune_board_templates(keep: list[str], _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    """Delete every ``tafel:*`` board template whose id is NOT in ``keep`` (the manifest's), so a
    dropped or renamed template never lingers on the tablets. Called by ``admin_board_templates
    push --prune``; admin-gated like the checklists' prune. Only valid board-template ids are
    ever deleted."""
    keepset = set(keep)
    rows = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id.like("tafel:%")))).scalars().all()
    pruned: list[str] = []
    for ds in rows:
        # only ever a board template: a row under `tafel:` that is not one is nobody's to delete here
        if ds.id not in keepset and _is_board_template(ds.id):
            await reference_history.keep(db, ds.id, ds, "deleted")
            await db.delete(ds)
            pruned.append(ds.id)
    return {"pruned": pruned}


@router.post("/checklists/prune")
async def prune_checklists(keep: list[str], _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    """Delete every ``checklists:*`` reference dataset whose id is NOT in ``keep`` (the manifest's
    current template + asset ids), so a renamed or removed checklist doesn't leave a ghost dataset
    the Checkliste surface would still fetch. Called by ``admin_checklists`` after a push. Admin-gated
    (the push client holds only the admin-session cookie, so it can't use the CurrentUser listing)."""
    keepset = set(keep)
    rows = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id.like("checklists:%")))).scalars().all()
    pruned: list[str] = []
    for ds in rows:
        if ds.id not in keepset:
            await reference_history.keep(db, ds.id, ds, "deleted")
            await db.delete(ds)
            pruned.append(ds.id)
    return {"pruned": pruned}


@router.delete("/inventory/{vehicle}", status_code=204)
async def delete_inventory(vehicle: str, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> None:
    """Delete one vehicle's tool list with every photo of it (/admin › Fahrzeugfotos)."""
    rows = await db.execute(select(ReferenceDataset).where(ReferenceDataset.kind == "inventory"))
    for ds in rows.scalars():
        if ds.id.split(":")[1] == vehicle:
            if ds.storage_key:
                storage.delete_after_commit(db, ds.storage_key)
            await db.delete(ds)


@router.delete("/{dataset_id}", status_code=204)
async def delete_reference(dataset_id: str, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> None:
    """Delete ONE map layer file, checklist (or its picture) or board template – `station push
    --remove`. Plans and vehicle photos have rules of their own (devices keep them), and what a
    connector delivers would be back with its next run."""
    if not dataset_id.startswith(("geo:", "checklists:", "tafel:")):
        raise HTTPException(status_code=422, detail="Dieser Datensatz lässt sich hier nicht löschen")
    ds = await db.get(ReferenceDataset, dataset_id)
    if ds is None:
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    if ds.source_type != "uploaded":
        raise HTTPException(status_code=409, detail="Diese Datei kommt aus einer Verbindung und wäre gleich wieder da")
    await reference_history.keep(db, ds.id, ds, "deleted")
    await db.delete(ds)


@router.post("/{dataset_id}/fetch")
async def fetch_reference(dataset_id: str, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    """Fetch this dataset from its configured source, now, instead of waiting for the schedule.

    Live for `plan:<obj>:<module>` when a snapshot store is configured (`PLANS_S3_*`): it reads
    the same index and takes the same write path as the scheduled pull, so the button is the
    mechanism rather than a shortcut around it. Everything else still answers 501 — no other
    dataset kind has an auto-fetch source yet.
    """
    if dataset_id.startswith("plan:") and plans_pull_enabled():
        try:
            async with brief_lock_wait(db):
                result = await pull_one_plan(db, dataset_id)
        except ValueError as e:  # malformed index — refuse, exactly like the scheduled run
            raise HTTPException(status_code=502, detail=f"Objektplan-Index unbrauchbar: {e}") from e
        except (httpx.HTTPError, TooLargeError) as e:
            raise HTTPException(status_code=502, detail=f"Objektplan-Speicher nicht erreichbar: {e}") from e
        if result["status"] == "absent":
            raise HTTPException(status_code=404, detail="Dieser Plan steht nicht im Objektplan-Index")
        if result["status"] == "unknown_object":
            raise HTTPException(status_code=409, detail="Zu diesem Plan gibt es kein Einsatzobjekt")
        return result
    ds = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id == dataset_id))).scalar_one_or_none()
    if ds is None:
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    if not ds.fetch_url:
        raise HTTPException(status_code=501, detail="Kein Auto-Fetch konfiguriert (manueller Upload)")
    raise HTTPException(status_code=501, detail="Auto-Fetch für diesen Datensatz ist nicht aktiv")
