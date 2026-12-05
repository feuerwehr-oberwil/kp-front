"""Build the native app's offline PDF inventory from one snapshot of the current revisions."""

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
from sqlalchemy import and_, select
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
        path = f"{folder}/{_segment(title, suffix)}"
        if path.casefold() not in used:
            return path
        number += 1


async def current_plan_manifest(db: AsyncSession) -> PlanManifest:
    """Load all current revisions together and verify their files before publishing the inventory."""
    rows = (
        await db.execute(
            select(ReferenceDataset, PlanRevision, ObjectSite)
            .outerjoin(
                PlanRevision,
                and_(
                    PlanRevision.dataset_id == ReferenceDataset.id,
                    PlanRevision.version == ReferenceDataset.current_version,
                ),
            )
            .outerjoin(ObjectSite, ObjectSite.id == ReferenceDataset.object_id)
            .where(ReferenceDataset.kind == "pdf", ReferenceDataset.id.startswith("plan:"))
            .order_by(ReferenceDataset.id)
        )
    ).all()

    # Older datasets carry their object and module only in the canonical id.
    entries = []
    for dataset, revision, obj in rows:
        target = plan_identity(dataset.id)
        if target is None:
            continue
        object_id, module = target
        if dataset.object_id is None:
            obj = await db.get(ObjectSite, object_id)
        entries.append((dataset, revision, obj, object_id, module))

    def build() -> PlanManifest:
        used: set[str] = set()
        plans: list[ManifestPlan] = []
        for dataset, revision, obj, object_id, module in entries:
            try:
                if revision is None:
                    raise ValueError("Missing current revision")
                if obj is None or obj.id != object_id or (dataset.module and dataset.module != module):
                    raise ValueError("Inconsistent object or module")
                if dataset.storage_key != revision.storage_key:
                    raise ValueError("Inconsistent storage keys")
                with open(storage.local_path(revision.storage_key), "rb") as blob:
                    size = os.fstat(blob.fileno()).st_size
                if revision.size_bytes is not None and revision.size_bytes != size:
                    raise ValueError("Plan size differs from its revision")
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

    return await anyio.to_thread.run_sync(build)
