"""Build the native app's offline PDF inventory from one snapshot of the current revisions."""

import os
import re
from datetime import UTC, datetime
from unicodedata import normalize
from urllib.parse import quote
from uuid import UUID

import anyio
from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import storage
from .models import ObjectSite, PlanRevision, ReferenceDataset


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
    stem = clean[: 120 - len(suffix)].encode()[: 255 - len(suffix)].decode(errors="ignore").rstrip(" .")
    return (stem or "_") + suffix


def plan_path(address: str | None, name: str, title: str, used: set[str]) -> str:
    """Choose a safe relative path given the case-folded paths of earlier dataset IDs."""
    folder = _segment(f"{address.strip()} - {name}" if address and address.strip() else name)
    number = 1
    while True:
        suffix = ".pdf" if number == 1 else f" ({number}).pdf"
        path = f"{folder}/{_segment(title, suffix)}"
        if path.casefold() not in used:
            return path
        number += 1


async def current_plan_manifest(db: AsyncSession) -> PlanManifest:
    """Load all current revisions together and verify their files before publishing the inventory."""
    rows = (
        await db.execute(
            select(ReferenceDataset, PlanRevision, ObjectSite)
            .join(
                PlanRevision,
                and_(
                    PlanRevision.dataset_id == ReferenceDataset.id,
                    PlanRevision.version == ReferenceDataset.current_version,
                ),
            )
            .outerjoin(ObjectSite, ObjectSite.id == ReferenceDataset.object_id)
            .where(ReferenceDataset.kind == "pdf")
            .order_by(ReferenceDataset.id)
        )
    ).all()

    def build() -> PlanManifest:
        used: set[str] = set()
        plans: list[ManifestPlan] = []
        for dataset, revision, obj in rows:
            if obj is None or not dataset.module or dataset.storage_key != revision.storage_key:
                raise ValueError("Inconsistent current plan revision")
            with open(storage.local_path(revision.storage_key), "rb") as blob:
                size = os.fstat(blob.fileno()).st_size
            if revision.size_bytes is not None and revision.size_bytes != size:
                raise ValueError("Plan size differs from its revision")
            title = dataset.title or dataset.module
            path = plan_path(obj.address, obj.name, title, used)
            used.add(path.casefold())
            plans.append(
                ManifestPlan(
                    dataset_id=dataset.id,
                    object_id=obj.id,
                    object_name=obj.name,
                    object_address=obj.address,
                    module=dataset.module,
                    title=title,
                    version=revision.version,
                    sha256=revision.content_digest,
                    size_bytes=size,
                    content_type=revision.content_type,
                    updated_at=dataset.updated_at,
                    path=path,
                    url=f"/api/reference/{quote(dataset.id, safe=':')}?v={revision.version}",
                )
            )
        return PlanManifest(
            generated_at=datetime.now(UTC),
            count=len(plans),
            total_bytes=sum(p.size_bytes for p in plans),
            plans=sorted(plans, key=lambda p: p.path),
        )

    try:
        return await anyio.to_thread.run_sync(build)
    except (OSError, ValueError) as exc:
        raise HTTPException(status_code=503, detail="Planspeicher nicht lesbar") from exc
