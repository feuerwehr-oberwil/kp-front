"""Build the native app's offline PDF inventory from the current object-plan datasets."""

import logging
import os
import re
from datetime import UTC, datetime
from unicodedata import normalize
from urllib.parse import quote
from uuid import UUID

import anyio
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from . import storage
from .models import ObjectSite, PlanRevision, ReferenceDataset
from .plans import plan_identity

logger = logging.getLogger(__name__)


class ManifestPlan(BaseModel):
    dataset_id: str
    object_id: UUID
    object_name: str
    object_address: str | None
    module: str
    title: str
    version: int
    sha256: str | None
    size_bytes: int
    content_type: str
    updated_at: datetime
    path: str
    url: str


class PlanManifest(BaseModel):
    generated_at: datetime
    count: int
    total_bytes: int
    plans: list[ManifestPlan]


def _segment(value: str, suffix: str = "") -> str:
    clean = re.sub(r'[/\\:*?"<>|\x00-\x1f\x7f]', "_", normalize("NFC", value)).strip(" .\t\n\r")

    def fit(value: str) -> str:
        return value[: 120 - len(suffix)].encode()[: 255 - len(suffix)].decode(errors="ignore").rstrip(" .")

    stem = fit(clean)
    if re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³]", stem.partition(".")[0].rstrip().upper()):
        stem = fit("_" + stem)
    return (stem or "_") + suffix


def plan_path(address: str | None, name: str, title: str, used: set[str]) -> str:
    """Choose a safe relative path given the case-folded paths of earlier dataset IDs."""
    folder = _segment(f"{address.strip()} - {name}" if address and address.strip() else name)
    number = 1
    while True:
        suffix = ".pdf" if number == 1 else f" ({number}).pdf"
        filename = _segment(title, suffix)
        if filename.lower().endswith(" (alt).pdf"):
            filename = _segment(title, "_.pdf")
        path = f"{folder}/{filename}"
        if path.casefold() not in used:
            return path
        number += 1


async def current_plan_manifest(db: AsyncSession) -> PlanManifest:
    """Fail the entire inventory if any of its database reads fails."""
    try:
        return await _read_manifest(db)
    except SQLAlchemyError as exc:
        logger.exception("Cannot read plan inventory")
        raise HTTPException(status_code=503, detail="Planspeicher nicht lesbar") from exc


async def _read_manifest(db: AsyncSession) -> PlanManifest:
    rows = (
        await db.execute(
            select(ReferenceDataset, PlanRevision.content_digest, ObjectSite)
            .outerjoin(
                PlanRevision,
                and_(
                    PlanRevision.dataset_id == ReferenceDataset.id,
                    PlanRevision.version == ReferenceDataset.current_version,
                    PlanRevision.storage_key == ReferenceDataset.storage_key,
                ),
            )
            .outerjoin(ObjectSite, ObjectSite.id == ReferenceDataset.object_id)
            .where(
                ReferenceDataset.kind == "pdf",
                or_(ReferenceDataset.object_id.is_not(None), ReferenceDataset.id.startswith("plan:")),
            )
            .order_by(ReferenceDataset.id)
        )
    ).all()

    entries = []
    for dataset, digest, obj in rows:
        module = dataset.module
        legacy = plan_identity(dataset.id)
        if dataset.object_id is None:
            # no object column and no `plan:<object uuid>:<module>` id: a standalone PDF that only
            # looks like a plan (e.g. `plan:muster:modul1`), not an object plan – not in scope
            if legacy is None:
                continue
            obj = await db.get(ObjectSite, legacy[0])
        if not module and legacy is not None:
            module = legacy[1]
        if obj is None or not module:
            logger.error("Cannot resolve plan identity for %s", dataset.id)
            raise HTTPException(status_code=503, detail="Planspeicher nicht lesbar")
        entries.append((dataset, digest, obj, module))

    def build() -> PlanManifest:
        used: set[str] = set()
        plans: list[ManifestPlan] = []
        for dataset, digest, obj, module in entries:
            try:
                if not dataset.storage_key:
                    raise ValueError("Missing plan storage key")
                with open(storage.local_path(dataset.storage_key), "rb") as blob:
                    size = os.fstat(blob.fileno()).st_size
            except (OSError, ValueError) as exc:
                logger.error("Cannot list %s version %s: %s", dataset.id, dataset.current_version, exc)
                raise HTTPException(status_code=503, detail="Planspeicher nicht lesbar") from exc
            title = dataset.title or module
            path = plan_path(obj.address, obj.name, title, used)
            used.add(path.casefold())
            plans.append(
                ManifestPlan(
                    dataset_id=dataset.id,
                    object_id=obj.id,
                    object_name=obj.name,
                    object_address=obj.address,
                    module=module,
                    title=title,
                    version=dataset.current_version,
                    sha256=digest,
                    size_bytes=size,
                    content_type=dataset.content_type or "application/pdf",
                    updated_at=dataset.updated_at,
                    path=path,
                    url=f"/api/reference/{quote(dataset.id, safe=':')}",
                )
            )
        return PlanManifest(
            generated_at=datetime.now(UTC),
            count=len(plans),
            total_bytes=sum(p.size_bytes for p in plans),
            plans=sorted(plans, key=lambda p: p.path),
        )

    return await anyio.to_thread.run_sync(build)
