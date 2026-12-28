"""KP Front's part of the off-site drill (offsite_drill.py): its example data and its backup run."""

from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app import offsite_backup, storage
from app.config import settings
from app.models import Incident, Media, ReferenceDataset

APP = offsite_backup.APP
STORAGE = Path(settings.media_storage_dir)


async def seed(sessions: async_sessionmaker[AsyncSession], night: int) -> None:
    async with sessions() as db:
        if night == 1:
            incident = Incident(
                title="Brand «Bäckerei»\n\\. '; SET transaction_timeout = 0;", status="abgeschlossen", source="manual"
            )
            plan = ReferenceDataset(id="plan:1:modul1", kind="pdf", storage_key="plans/1/modul1.pdf")
            storage.put_bytes("plans/1/modul1.pdf", b"%PDF-1.7 plan " * 1_000_000)
            storage.put_bytes("reference/empty.json", b"")
            db.add_all([incident, plan])
            await db.flush()
        else:
            incident = (await db.execute(select(Incident).order_by(Incident.created_at.desc()).limit(1))).scalar_one()
        key = f"media/{incident.id}/night-{night}.jpg"
        storage.put_bytes(key, f"photo of night {night}".encode())
        db.add(Media(incident_id=incident.id, kind="photo", storage_key=key))
        await db.commit()


async def run_backup(
    engine: AsyncEngine, sessions: async_sessionmaker[AsyncSession], client: httpx.AsyncClient
) -> dict:
    return await offsite_backup.run(engine, sessions, client)
