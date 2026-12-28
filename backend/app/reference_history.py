"""The way back for uploaded files: map layers, checklists, board templates.

``keep`` is called by every write of the reference API (api/reference) in place of deleting the old
blob: the file it replaces stays until ``KEEP`` newer changes of the same dataset push it out.
``restore`` puts one back through a normal write, so an undo is itself undoable. Plans have
revisions of their own, and what a connection delivers would be back with its next run.
"""

import uuid
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from . import storage
from .agent_context import current_agent
from .models import ReferenceDataset, ReferenceHistory

#: How many earlier files one dataset keeps. A checklist is a few KB, a layer up to some MB.
KEEP = 10
_TRACKED = ("geo:", "checklists:", "tafel:")


def tracked(dataset_id: str) -> bool:
    return dataset_id.startswith(_TRACKED)


async def keep(
    db: AsyncSession,
    dataset_id: str,
    before: ReferenceDataset | None,
    action: Literal["created", "replaced", "deleted"],
    *,
    title: str | None = None,
    actor_id: uuid.UUID | None = None,
) -> None:
    """Record one change, with the file it replaced. Call it BEFORE the row changes; ``version`` is
    what the row holds afterwards."""
    version = 1 if before is None else before.current_version + (action == "replaced")
    db.add(
        ReferenceHistory(
            dataset_id=dataset_id,
            action=action,
            title=title or (before.title if before else None),
            storage_key=before.storage_key if before else None,
            content_type=before.content_type if before else None,
            source_note=before.source_note if before else None,
            version=version,
            changed_by=actor_id,
            agent=current_agent.get(),
        )
    )
    await db.flush()
    old = select(ReferenceHistory).where(ReferenceHistory.dataset_id == dataset_id)
    for row in (await db.execute(old.order_by(ReferenceHistory.id.desc()).offset(KEEP))).scalars():
        storage.delete_after_commit(db, row.storage_key)
        await db.delete(row)


async def undoable(db: AsyncSession, entry: ReferenceHistory) -> bool:
    """Whether the dataset still stands where this change left it, and the old file is there."""
    now = await db.get(ReferenceDataset, entry.dataset_id)
    if entry.storage_key and not storage.exists(entry.storage_key):
        return False
    if entry.action == "deleted":
        return now is None and entry.storage_key is not None
    return now is not None and now.current_version == entry.version and now.source_type == "uploaded"


async def restore(db: AsyncSession, entry: ReferenceHistory, actor_id: uuid.UUID | None = None) -> None:
    """Undo one change; the caller has asked ``undoable``."""
    now = await db.get(ReferenceDataset, entry.dataset_id)
    if entry.storage_key is None:  # the change created it
        if now is not None:
            await keep(db, entry.dataset_id, now, "deleted", actor_id=actor_id)
            await db.delete(now)
        return
    with open(storage.local_path(entry.storage_key), "rb") as file:  # noqa: ASYNC230 – a few MB, one admin click
        data = file.read()
    key = storage.new_key("reference", f"-{entry.dataset_id.replace(':', '_')}")
    storage.put_bytes(key, data)
    storage.created_in_transaction(db, key)
    await keep(db, entry.dataset_id, now, "replaced" if now else "created", title=entry.title, actor_id=actor_id)
    if now is None:
        kind = entry.dataset_id.split(":")[0]
        # ⚠️ a higher number than it ever had: devices cache a file by its version
        now = ReferenceDataset(
            id=entry.dataset_id,
            kind="geojson" if kind == "geo" else kind,
            title=entry.title,
            source_type="uploaded",
            current_version=entry.version + 1,
        )
        db.add(now)
    else:
        now.current_version += 1
    now.title = entry.title
    now.source_note = entry.source_note
    now.content_type = entry.content_type
    now.storage_key = key
    now.size_bytes = len(data)
    now.updated_by = actor_id
    await db.flush()
