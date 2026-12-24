"""Reference data (global): list, download, replace, fetch-trigger (deferred)."""

import gzip
import hashlib
import json
import re
from collections import OrderedDict
from urllib.parse import quote

import anyio
import httpx
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import plan_tiles, storage
from ..auth.dependencies import CurrentAdmin, OptionalUser, UserOrAdmin
from ..board_templates import board_template_problem
from ..checklist_templates import template_problem
from ..config import settings
from ..database import get_db
from ..deployment_config import read_config
from ..gzip_response import COMPRESS_LEVEL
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


@router.get("", response_model=list[ReferenceDatasetOut])
async def list_reference(_user: UserOrAdmin, db: AsyncSession = Depends(get_db)):
    """Global datasets only (symbols + geodata); per-object plans live under /objects."""
    rows = (
        await db.execute(
            select(ReferenceDataset).where(ReferenceDataset.object_id.is_(None)).order_by(ReferenceDataset.id)
        )
    ).scalars()
    return list(rows)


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


def _cropped_geojson(storage_key: str, qbox: tuple[float, float, float, float]) -> bytes | None:
    """Read, parse, crop to `qbox` AND encode – the whole job, in one worker thread (hunt
    24.11.2026, performance F6): the crop walks every coordinate of a region-wide layer and the
    encode writes megabytes, and both ran on the event loop, stalling every other request. Bytes
    as JSONResponse would render them; None when the file is no FeatureCollection."""
    fc = _load_geojson(storage_key)
    feats = fc.get("features") if isinstance(fc, dict) else None
    if not isinstance(feats, list):
        return None
    kept = [f for f in feats if (bb := _feature_bbox(f)) is None or _overlaps(bb, qbox)]
    return json.dumps({**fc, "features": kept}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


type _Box = tuple[float, float, float, float]
type _CropKey = tuple[str, _Box]


def _gzipped_crop(storage_key: str, qbox: _Box) -> tuple[bytes, int] | None:
    """`_cropped_geojson`, gzipped as the middleware would, plus the raw length – one thread hop."""
    body = _cropped_geojson(storage_key, qbox)
    return None if body is None else (gzip.compress(body, COMPRESS_LEVEL, mtime=0), len(body))


class _CropCache:
    """LRU of finished crops, `(storage_key, box) → (gzip body, raw length)`, capped by the gzip
    bytes it holds. One per process, used by `_cached_crop` only. Never stale: a replaced layer is
    written under a NEW storage key (`storage.new_key`), so its old crops just age out."""

    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self.size = 0
        self._entries: OrderedDict[_CropKey, tuple[bytes, int]] = OrderedDict()

    def get(self, key: _CropKey) -> tuple[bytes, int] | None:
        hit = self._entries.get(key)
        if hit is not None:
            self._entries.move_to_end(key)
        return hit

    def put(self, key: _CropKey, crop: tuple[bytes, int]) -> None:
        if len(crop[0]) > self.max_bytes:
            return  # would only flush every other crop and then itself
        self._entries[key] = crop
        self.size += len(crop[0])
        while self.size > self.max_bytes:
            _, (dropped, _) = self._entries.popitem(last=False)
            self.size -= len(dropped)

    def clear(self) -> None:
        self._entries.clear()
        self.size = 0


#: ~1.4 MB of gzip is one Einsatz area across the station's nine layers, so ~17 areas.
_crop_cache = _CropCache(max_bytes=25 * 1024 * 1024)
#: One lock per crop being cut: at alarm time every device warms the same layers for the same box
#: at once (`useOfflinePrefetch`), and each cut parses megabytes while holding the GIL.
_crop_locks: dict[_CropKey, anyio.Lock] = {}


async def _cached_crop(storage_key: str, qbox: _Box) -> tuple[bytes, int] | None:
    """The gzipped crop and its raw length: cut once per (stored bytes, box) and process, every
    later request answered from `_crop_cache`. Requests that arrive during a cut wait for it.
    None (not a FeatureCollection) is not kept; a failed read raises as `_cropped_geojson` does."""
    key = (storage_key, qbox)
    if (hit := _crop_cache.get(key)) is not None:
        return hit
    lock = _crop_locks.setdefault(key, anyio.Lock())
    try:
        async with lock:
            if (hit := _crop_cache.get(key)) is None:
                hit = await anyio.to_thread.run_sync(_gzipped_crop, storage_key, qbox)
                if hit is not None:
                    _crop_cache.put(key, hit)
            return hit
    finally:
        # A release hands the lock straight to the next waiter, so it stays locked until the last.
        # A cancelled waiter may resume after a newer lock took this key – leave that one alone.
        if not lock.locked() and _crop_locks.get(key) is lock:
            del _crop_locks[key]


def _crop_etag(storage_key: str, qbox: _Box) -> str:
    """Weak (the gzip and the plain answer are the same crop), and per build, so a deploy that
    changes the cut never confirms a device's old copy."""
    digest = hashlib.sha256(f"{settings.build['commit']}|{storage_key}|{qbox}".encode()).hexdigest()[:32]
    return f'W/"{digest}"'


def _etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Weak comparison (RFC 9110 §13.1.2) against every tag the client lists."""
    opaque = etag.removeprefix("W/")
    return any(tag.strip().removeprefix("W/") == opaque for tag in (if_none_match or "").split(","))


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
    # Optional spatial crop: the Leitungskataster layers are region-wide (tens of MB); a client
    # caching/rendering only the incident area passes a bbox so we return just the intersecting
    # features. Cheap AABB test on each feature's coordinate bounds (errs toward inclusion).
    if bbox and dataset_id.startswith("geo:"):
        try:
            w, s, e, n = (float(v) for v in bbox.split(","))
            qbox = (min(w, e), min(s, n), max(w, e), max(s, n))
            # The crop is a function of the stored bytes and the box, so its ETag is too: a
            # device revalidating its copy gets a 304 before any cut or cache lookup.
            # Vary on every variant, the 304 included: gzip and plain share the ETag.
            headers = {
                "ETag": _crop_etag(ds.storage_key, qbox),
                "Cache-Control": _CURRENT_CACHE_CONTROL,
                "Vary": "Accept-Encoding",
            }
            if _etag_matches(request.headers.get("if-none-match"), headers["ETag"]):
                return Response(status_code=304, headers=headers)
            # Read, parse, crop, encode and gzip in ONE thread hop, once per layer and box
            # (_cached_crop): at tens of megabytes each step would otherwise freeze the event
            # loop – every other tablet's polling stalls behind one bbox crop.
            crop = await _cached_crop(ds.storage_key, qbox)
            if crop is not None:
                gz, raw_len = crop
                headers[_RAW_BYTES_HEADER] = str(raw_len)
                if "gzip" in request.headers.get("accept-encoding", ""):
                    # A set Content-Encoding makes the gzip middleware pass the body untouched.
                    headers["Content-Encoding"] = "gzip"
                    return Response(gz, media_type="application/geo+json", headers=headers)
                body = await anyio.to_thread.run_sync(gzip.decompress, gz)
                return Response(body, media_type="application/geo+json", headers=headers)
        except (ValueError, TypeError, OSError):
            pass  # malformed bbox / unreadable → fall through to the full file
    media_type = ds.content_type or None
    headers = _download_headers(v is not None, media_type, _raw_bytes(ds.storage_key))
    if ds.kind in {"addresses", "gwr", "map:base", "map:photo"} and ds.source_digest:
        headers.update({"ETag": f'W/"{ds.source_digest}"', "Vary": "Accept-Encoding"})
        if _etag_matches(request.headers.get("if-none-match"), headers["ETag"]):
            return Response(status_code=304, headers=headers)
    if ds.kind == "pdf" and (ds.object_id is not None or dataset_id.startswith("plan:")):
        headers["X-Plan-Version"] = str(ds.current_version)
    return FileResponse(
        storage.local_path(ds.storage_key),
        media_type=media_type,
        headers=headers,
    )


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
            if ds.storage_key:
                storage.delete_after_commit(db, ds.storage_key)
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
            if ds.storage_key:
                storage.delete_after_commit(db, ds.storage_key)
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
