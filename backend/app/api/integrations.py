"""Objektbesuche — the organizer API, ``/api/integrations`` (docs/object-visits.md).

An outside organizer (fwo-admin, fwo-stats) authenticates with ``Authorization: Bearer <key>``,
the credential ``object_visits_integration_key`` an admin sets in /admin. Unset ⇒ 403, wrong or
missing ⇒ 401, compared in constant time (``auth/secret_token.SecretGate``). A browser session
does not stand in for the key — and the key opens nothing on the field routes.

It may: read the catalogue, upsert objects by its own ids, push read-only work lists, poll the
change feed, and read a visit, its report and its photos. It never writes a visit.

KP Rück copies the station's map layers and the offline map over a key of its own
(``map_layers_read_key``), which opens ``/map-layers`` and nothing else. The organizer's key does
not open them, and they work with the Objektbesuche switched off.

Every JSON answer has a response model (``app/organizer_schemas.py``, exclude-unset like the field
API), so ``docs/openapi.json`` types it. The object and list PUT bodies stay hand-validated in
``app.object_visits``: a pydantic body would turn their ``{code, detail}`` 422 into FastAPI's
``{detail: [...]}``.

⚠️ Path parameters that carry an organizer's id use the ``:path`` converter: a list ref like
``fwo-admin:fu-2026/B4`` contains a «/», and Starlette decodes ``%2F`` before routing.
"""

from __future__ import annotations

import re
import uuid
from typing import Annotated, Any
from urllib.parse import unquote

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import object_visits as ov
from .. import offline_map, storage
from .. import visit_programmes as programmes
from ..auth.secret_token import SecretGate
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import get_db
from ..deployment_config import read_config
from ..models import PlanRevision, ReferenceDataset
from ..object_visit_schemas import ObjectVisitOut
from ..organizer_schemas import (
    OrganizerCatalogueOut,
    OrganizerFeedOut,
    OrganizerMapFileOut,
    OrganizerMapLayerOut,
    OrganizerMapLayersOut,
    OrganizerObjectDeleteOut,
    OrganizerObjectOut,
    OrganizerObjectPutOut,
    OrganizerPlanOut,
    OrganizerVisitListDeleteOut,
    OrganizerVisitListPutOut,
    VisitProgrammeOut,
)
from ..schemas import ReferenceLayerConfig
from .object_visits import attachment_response, report_response
from .reference import download_reference

router = APIRouter(prefix="/integrations", tags=["integrations"])

_GATE = SecretGate(
    disabled_detail="Organizer-Zugang ist nicht eingerichtet (kein Schlüssel gesetzt)",
    invalid_detail="Organizer-Schlüssel fehlt oder ist falsch",
)


_MAP_GATE = SecretGate(
    disabled_detail="Der Lesezugang zu den Kartenebenen ist nicht eingerichtet (kein Schlüssel gesetzt)",
    invalid_detail="Kartenebenen-Leseschlüssel fehlt oder ist falsch",
)


def _bearer(authorization: str | None) -> str | None:
    if authorization and authorization[:7].lower() == "bearer ":
        return authorization[7:].strip()
    return None


async def require_map_reader(
    authorization: Annotated[str | None, Header()] = None, db: AsyncSession = Depends(get_db)
) -> None:
    await load_credentials(db)
    _MAP_GATE.check(credential("map_layers_read_key") or None, _bearer(authorization))


async def require_organizer(
    authorization: Annotated[str | None, Header()] = None, db: AsyncSession = Depends(get_db)
) -> None:
    await load_credentials(db)
    _GATE.check(credential("object_visits_integration_key") or None, _bearer(authorization))
    if not (await ov.ov_config(db)).enabled:
        raise ov.ObjectVisitError(
            404, "object_visits_disabled", "Objektbesuche sind auf dieser Station nicht eingeschaltet"
        )


Organizer = Annotated[None, Depends(require_organizer)]
MapReader = Annotated[None, Depends(require_map_reader)]

_LAYER_DATASET = re.compile(r"^/api/reference/(geo:[^/?#]+)")


async def _map_data(
    db: AsyncSession,
) -> tuple[list[tuple[ReferenceLayerConfig, str | None]], dict[str, OrganizerMapFileOut]]:
    """The map layers an organizer may copy, each with its dataset (None for a map service), and
    every file it may read: theirs and the offline map's. A file that is not in the store is absent."""
    found = [
        (layer, _LAYER_DATASET.match(layer.geojson or ""))
        for layer in (await read_config(db)).referenceLayers
        if layer.id
    ]
    layers = [(layer, unquote(match.group(1)) if match else None) for layer, match in found]
    wanted = {dataset for _, dataset in layers if dataset} | {offline_map.BASE, offline_map.PHOTO}
    rows = (await db.execute(select(ReferenceDataset).where(ReferenceDataset.id.in_(wanted)))).scalars()
    files = {
        row.id: OrganizerMapFileOut(
            dataset_id=row.id, version=row.current_version, updated_at=row.updated_at, size=row.size_bytes
        )
        for row in rows
        if row.storage_key and storage.exists(row.storage_key)
    }
    return layers, files


@router.get("/map-layers", response_model=OrganizerMapLayersOut)
async def organizer_map_layers(_reader: MapReader, db: AsyncSession = Depends(get_db)) -> OrganizerMapLayersOut:
    """The station's map layers as «Kartenebenen» holds them, and the slices of the offline map.

    A layer with points and lines names its file (``file``, read from ``/map-layers/files/{dataset_id}``).
    One whose file is not in the store is left out, and so is one that reads another server's file."""
    layers, files = await _map_data(db)
    return OrganizerMapLayersOut(
        layers=[
            OrganizerMapLayerOut.model_validate(
                {**layer.model_dump(exclude={"geojson"}), "file": files.get(dataset) if dataset else None}
            )
            for layer, dataset in layers
            if dataset in files or layer.tiles
        ],
        maps=[files[dataset] for dataset in (offline_map.BASE, offline_map.PHOTO) if dataset in files],
    )


_BINARY = {"schema": {"type": "string", "format": "binary"}}


@router.get(
    "/map-layers/files/{dataset_id}",
    response_class=Response,
    responses={200: {"content": {"application/geo+json": _BINARY, "application/octet-stream": _BINARY}}},
)
async def organizer_map_file(
    dataset_id: str,
    request: Request,
    _reader: MapReader,
    v: int | None = Query(default=None, ge=1, description="The version from the list"),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """The file of one listed layer or offline map: what the app's own ``/api/reference`` sends.
    A version that is not the current one is a 409: the reader's list is old."""
    _, files = await _map_data(db)
    if dataset_id not in files:
        raise HTTPException(status_code=404, detail="Datensatz nicht gefunden")
    # Held until the answer is made: the session then gives `download_reference` this same entry.
    entry = await db.get(ReferenceDataset, dataset_id)
    if v is not None and (entry is None or v != entry.current_version):
        raise HTTPException(status_code=409, detail="Diese Version ist ersetzt – bitte die Liste neu lesen")
    return await download_reference(dataset_id, request, None, bbox=None, form=None, v=v, db=db)


@router.get("/visit-programmes/{programme_ref}", response_model=VisitProgrammeOut, response_model_exclude_unset=True)
async def get_programme(programme_ref: str, _org: Organizer, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await programmes.read(db, programme_ref)


@router.put(
    "/visit-programmes/{programme_ref}/routes", response_model=VisitProgrammeOut, response_model_exclude_unset=True
)
async def put_programme_routes(
    programme_ref: str, body: programmes.RoutesUpdate, _org: Organizer, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await programmes.save_routes(db, programme_ref, body)


@router.put(
    "/visit-programmes/{programme_ref}/years/{year}",
    response_model=VisitProgrammeOut,
    response_model_exclude_unset=True,
)
async def publish_programme(
    programme_ref: str, year: int, body: programmes.Publish, _org: Organizer, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    return await programmes.publish(db, programme_ref, year, body)


@router.get("/object-visits/catalogue", response_model=OrganizerCatalogueOut, response_model_exclude_unset=True)
async def organizer_catalogue(_org: Organizer, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    result = await ov.catalogue(db, can_capture=False)
    # Public browser credential, shared only with the authenticated organizer. Its map
    # domain must also be allowed at CARTO; other integration secrets remain write-only.
    result["cartoBasemapKey"] = credential("carto_api_key") or None
    return result


@router.get("/object-visits/changes", response_model=OrganizerFeedOut, response_model_exclude_unset=True)
async def organizer_changes(
    _org: Organizer,
    after: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """One item per visit at its latest state, ordered by ``seq``. Poll with ``after=nextAfter``."""
    return await ov.feed(db, after=after, limit=limit)


@router.get("/object-visits/{visit_id}", response_model=ObjectVisitOut, response_model_exclude_unset=True)
async def organizer_visit(visit_id: str, _org: Organizer, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await ov.serialize_visit(db, await ov.get_visit(db, visit_id))


@router.get("/object-visits/{visit_id}/report.pdf")
async def organizer_report(
    visit_id: str,
    _org: Organizer,
    revision: int | None = Query(default=None, ge=1),
    db: AsyncSession = Depends(get_db),
) -> Response:
    return await report_response(db, await ov.get_visit(db, visit_id), revision)


@router.get("/object-visits/{visit_id}/attachments/{att_id}")
async def organizer_attachment(
    visit_id: str, att_id: str, _org: Organizer, thumb: bool = False, db: AsyncSession = Depends(get_db)
) -> FileResponse:
    await ov.get_visit(db, visit_id)
    return await attachment_response(db, visit_id, att_id, "thumb" if thumb else "original")


@router.get(
    "/objects/by-ref/{source}/{external_id:path}", response_model=OrganizerObjectOut, response_model_exclude_unset=True
)
async def organizer_object_by_ref(
    source: str, external_id: str, _org: Organizer, db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    """Resolve the organizer's own id to this deployment's object: ``{objectId, name, address,
    lat, lng, folder, refs, hasPlans}`` (404 when no such ref)."""
    return await ov.object_summary(db, await ov.object_by_ref(db, source, external_id))


@router.get("/objects/{object_id}/plans", response_model=list[OrganizerPlanOut], response_model_exclude_unset=True)
async def organizer_object_plans(
    object_id: uuid.UUID, _org: Organizer, db: AsyncSession = Depends(get_db)
) -> list[dict[str, Any]]:
    """The object's current plans, one per Modul-Slot (read-only): ``[{module, title, revision,
    contentType, size}]``. ``revision`` is the plan's current version — pass it back as
    ``?revision=`` to get exactly those bytes later."""
    return [
        {
            "module": ds.module,
            "title": ds.title,
            "revision": ds.current_version,
            "contentType": ds.content_type or "application/pdf",
            "size": ds.size_bytes,
        }
        for ds in await ov.object_plans(db, object_id)
    ]


@router.get("/objects/{object_id}/plans/{module}")
async def organizer_object_plan(
    object_id: uuid.UUID,
    module: str,
    _org: Organizer,
    revision: int | None = Query(default=None, ge=1),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    """The plan's bytes — current, or the pinned ``revision`` (the same store the field reads)."""
    ds = next((d for d in await ov.object_plans(db, object_id) if d.module == module), None)
    if ds is None or not ds.storage_key:
        raise ov.not_found("Plan nicht gefunden")
    key, ctype, version = ds.storage_key, ds.content_type or "application/pdf", ds.current_version
    if revision is not None and revision != ds.current_version:
        pinned = await db.get(PlanRevision, (ds.id, revision))
        if pinned is None:
            raise ov.not_found("Planversion nicht gefunden")
        key, ctype, version = pinned.storage_key, pinned.content_type or "application/pdf", revision
    if not storage.exists(key):
        raise ov.not_found("Plan nicht gefunden")
    return FileResponse(
        storage.local_path(key),
        media_type=ctype,
        filename=f"{module}-v{version}.pdf",
        content_disposition_type="inline",
        headers={"X-Plan-Revision": str(version), "X-Content-Type-Options": "nosniff"},
    )


@router.delete(
    "/objects/{source}/{external_id:path}", response_model=OrganizerObjectDeleteOut, response_model_exclude_unset=True
)
async def organizer_delete_object(
    source: str, external_id: str, _org: Organizer, db: AsyncSession = Depends(get_db)
) -> dict[str, str]:
    """Remove the organizer's ref: ``{removed: "ref" | "object" | "none"}`` (idempotent)."""
    await programmes.require_unused_ref(db, source, external_id)
    return await ov.delete_integration_object(db, source, external_id)


@router.put(
    "/objects/{source}/{external_id:path}", response_model=OrganizerObjectPutOut, response_model_exclude_unset=True
)
async def organizer_put_object(
    source: str,
    external_id: str,
    _org: Organizer,
    body: Annotated[dict[str, Any], Body()],
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """Resolve-or-create an object by the organizer's id: ``{objectId, created}``."""
    return await ov.upsert_integration_object(db, source, external_id, body)


@router.put("/visit-lists/{ref:path}", response_model=OrganizerVisitListPutOut, response_model_exclude_unset=True)
async def organizer_put_list(
    ref: str, _org: Organizer, body: Annotated[dict[str, Any], Body()], db: AsyncSession = Depends(get_db)
) -> dict[str, Any]:
    await programmes.require_unmanaged(db, ref)
    return await ov.put_visit_list(db, ref, body)


@router.delete("/visit-lists/{ref:path}", response_model=OrganizerVisitListDeleteOut, response_model_exclude_unset=True)
async def organizer_delete_list(ref: str, _org: Organizer, db: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    await programmes.require_unmanaged(db, ref)
    return await ov.delete_visit_list(db, ref)
