"""KP Front's half of the nightly encrypted off-site backup: when it runs, what it takes, what it reports.

The engine (dump, encryption, SharePoint, retention) is ``offsite_store``, shared with KP Rück.

The scheduler asks several times a night; :func:`tick` does nothing once a backup of the last
``FRESH`` hours exists, so a restart or a SharePoint outage costs an hour, not the night. The dump
comes FIRST and the files second, both under the storage's deletion guard: a file is published
before its row commits, and a deleted one stays until the guard opens. So every file the dump names
is pinned, whatever is written meanwhile.
"""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession, async_sessionmaker

from . import connector_state, storage
from .backup import backup_run, pin_blobs
from .config import offsite_backup_allowed, settings
from .models import ConnectorState
from .offsite_store import BackupError, Target, dump_database, refuse_first_copy_while_busy, upload_set

logger = logging.getLogger(__name__)

APP = "kp-front"
#: How long a backup counts as «tonight's»: less than a day, more than the night's own window.
FRESH = timedelta(hours=20)
#: The attempts of one night, Europe/Zurich.
NIGHT_CRON = {"hour": "1-4", "minute": 17}


def enabled() -> bool:
    """Configured, and this is the live station: never staging, a dev machine or the public demo."""
    return bool(settings.offsite_backup_folder_id) and offsite_backup_allowed() and not settings.is_public_demo


def _target() -> Target:
    return Target(
        tenant_id=settings.offsite_backup_tenant_id,
        client_id=settings.offsite_backup_client_id,
        client_secret=settings.offsite_backup_client_secret,
        drive_id=settings.offsite_backup_drive_id,
        folder_id=settings.offsite_backup_folder_id,
        recipient=settings.offsite_backup_age_recipient,
    )


async def named_files(db: AsyncConnection) -> set[str]:
    """Every file a row names: each ``storage_key`` column of the schema."""
    tables = await db.execute(
        text(
            "SELECT quote_ident(table_name) FROM information_schema.columns "
            "WHERE table_schema = 'public' AND column_name = 'storage_key'"
        )
    )
    named: set[str] = set()
    for table in tables.scalars().all():
        rows = await db.execute(text(f"SELECT storage_key FROM {table} WHERE storage_key <> ''"))  # noqa: S608
        named.update(rows.scalars())
    return named


async def run(engine: AsyncEngine, sessions: async_sessionmaker[AsyncSession], client: httpx.AsyncClient) -> dict:
    """Take and upload one backup. Raises when it is not complete."""
    from .vehicle_presence import running_incident_exists

    target = _target()

    async def busy() -> bool:
        async with sessions() as db:
            return await running_incident_exists(db, datetime.now(UTC))

    index = Path(storage.backup_directory()) / "offsite-index.json"
    await refuse_first_copy_while_busy(index, busy)
    with backup_run() as work:
        files = work / "blobs"
        with storage.backup_guard():
            dump = await dump_database(engine, target.recipient, work / "db.dump.age", named_files)
            await asyncio.to_thread(pin_blobs, files)
        await asyncio.to_thread(storage.collect_deferred_deletes)
        return await upload_set(
            client,
            app=APP,
            target=target,
            dump=dump,
            files=files,
            index=index,
            work=work,
            busy=busy,
        )


async def note_switch(sessions: async_sessionmaker[AsyncSession]) -> None:
    """Keep the moment this backup was switched on in the status row (``detail.since``), and drop it
    when it is off. Called at every start of the app, so a backup whose job never runs is missed too
    (app/attention.py counts from it)."""
    async with sessions() as db:
        row = await db.get(ConnectorState, connector_state.OFFSITE_BACKUP)
        if not enabled():
            if row is None or not row.detail:
                return
            row.detail = None
        else:
            if row is None:
                row = ConnectorState(name=connector_state.OFFSITE_BACKUP)
                db.add(row)
            if (row.detail or {}).get("since"):
                return
            row.detail = {**(row.detail or {}), "since": datetime.now(UTC).isoformat()}
        await db.commit()


async def tick(engine: AsyncEngine, sessions: async_sessionmaker[AsyncSession]) -> None:
    """One attempt, unless tonight's backup exists. Success and failure go to ``connector_state``,
    which the Status page and «Braucht Aufmerksamkeit» read."""
    if not enabled():
        return
    name = connector_state.OFFSITE_BACKUP
    now = datetime.now(UTC)
    await note_switch(sessions)
    async with sessions() as db:
        row = (await connector_state.states(db, (name,)))[name]
        if row["lastSuccess"] and now - datetime.fromisoformat(row["lastSuccess"]) < FRESH:
            return
    try:
        async with httpx.AsyncClient(timeout=120) as client:
            report = await run(engine, sessions, client)
    except Exception as error:
        logger.exception("BACKUP FAILED: the off-site backup did not complete")
        # A BackupError's text is safe to show; any other exception leaves as its type.
        reason = str(error) if isinstance(error, BackupError) else type(error).__name__
        async with sessions() as db:
            await connector_state.record(db, name, ok=False, error=reason[:400])
            await db.commit()
        return
    async with sessions() as db:
        await connector_state.record(db, name, ok=True, detail={"since": row["counts"]["since"], **report})
        await connector_state.record(db, connector_state.BACKUP, ok=True)
        await db.commit()
    logger.info("Off-site backup complete: %s", report)
