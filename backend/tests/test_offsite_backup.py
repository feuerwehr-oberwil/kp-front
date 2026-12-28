"""KP Front's half of the off-site backup: who may run it, what a night contains, and what shows
when it does not work. The engine: test_offsite_store.py. With real tools: scripts/offsite-drill.sh."""

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from pydantic import ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from app import attention, connector_state, offsite_backup, offsite_store, scheduler, storage
from app.config import Settings, settings
from app.models import ConnectorState, ReferenceDataset
from app.offsite_store import BackupError

PUBLIC = "age1" + "q" * 58
COMPLETE = {
    "tenant_id": "tenant",
    "client_id": "client",
    "client_secret": "an-app-secret",
    "drive_id": "drive",
    "folder_id": "folder",
    "age_recipient": PUBLIC,
}


@pytest.fixture
def live(monkeypatch):
    """A live station with a complete configuration."""
    for name in ("RAILWAY_ENVIRONMENT_NAME", "RAILWAY_ENVIRONMENT", "APP_ENV"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("ENVIRONMENT", "production")
    for name, value in COMPLETE.items():
        monkeypatch.setattr(settings, f"offsite_backup_{name}", value)


def _configure(monkeypatch, **values: str) -> Settings:
    for name, value in values.items():
        monkeypatch.setenv(f"OFFSITE_BACKUP_{name.upper()}", value)
    return Settings(_env_file=None)


def test_a_half_set_group_stops_the_start_and_names_what_is_missing_without_a_value(monkeypatch):
    assert _configure(monkeypatch, **dict.fromkeys(COMPLETE, "")).offsite_backup_folder_id == ""
    assert _configure(monkeypatch, **COMPLETE).offsite_backup_folder_id == "folder"
    with pytest.raises(ValidationError, match=r"Missing: OFFSITE_BACKUP_DRIVE_ID, OFFSITE_BACKUP_FOLDER_ID") as half:
        _configure(monkeypatch, **{**COMPLETE, "drive_id": "", "folder_id": " "})
    with pytest.raises(ValidationError, match="must be a public age key") as private:
        _configure(monkeypatch, **{**COMPLETE, "age_recipient": "AGE-SECRET-KEY-1ABC"})
    for refused in (half, private):
        assert "an-app-secret" not in str(refused.value) and "AGE-SECRET" not in str(refused.value)


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("ENVIRONMENT", "development"),
        ("ENVIRONMENT", "staging"),
        ("RAILWAY_ENVIRONMENT_NAME", "staging"),
        ("RAILWAY_ENVIRONMENT_NAME", "pr-12"),
    ],
)
async def test_a_copy_with_the_live_settings_never_touches_the_folder(live, monkeypatch, variable, value):
    assert offsite_backup.enabled()
    monkeypatch.setenv(variable, value)
    monkeypatch.setattr(offsite_backup, "run", None)  # calling it would raise
    await offsite_backup.tick(None, None)


async def test_the_public_demo_never_touches_the_folder(live, monkeypatch):
    monkeypatch.setattr(settings, "demo_reset_cron", "0 0 * * *")
    monkeypatch.setattr(offsite_backup, "run", None)  # calling it would raise
    await offsite_backup.tick(None, None)


async def test_a_night_holds_every_file_its_dump_names(live, engine, session_factory, tmp_path, monkeypatch):
    """While the dump runs another session replaces a file: the row moves to a new key and the old
    file is deleted. The dump still names the old one, so the inventory names it and it is in."""
    if engine.dialect.name != "postgresql":
        pytest.skip("two sessions and an exported snapshot")
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path / "storage"))
    storage.put_bytes("reference/old.pdf", b"old")
    async with session_factory() as db:
        db.add(ReferenceDataset(id="plan", kind="pdf", title="t", storage_key="reference/old.pdf"))
        await db.commit()
    dumped: list[str] = []

    async def replace_and_read(snapshot: str) -> None:
        other = create_async_engine(engine.url, poolclass=NullPool)
        async with other.begin() as db:
            storage.put_bytes("reference/new.pdf", b"new")
            await db.execute(text("UPDATE reference_datasets SET storage_key = 'reference/new.pdf'"))
        storage.delete("reference/old.pdf")
        async with other.connect() as db:  # what pg_dump reads
            await db.execution_options(isolation_level="REPEATABLE READ")
            await db.execute(text(f"SET TRANSACTION SNAPSHOT '{snapshot}'"))
            dumped.extend((await db.execute(text("SELECT storage_key FROM reference_datasets"))).scalars())

    def pg_dump(connection, environment, snapshot, recipient, destination):  # in its own thread
        asyncio.run(replace_and_read(snapshot))
        destination.write_bytes(b"dump")

    async def upload(client, *, dump, files, **given):
        assert not storage.exists("reference/old.pdf")  # the app is not held up by the upload
        taken = {p.relative_to(files).as_posix(): p.read_bytes() for p in files.rglob("*") if p.is_file()}
        return {"named": sorted(dump.named), "taken": taken}

    monkeypatch.setattr(offsite_store, "_pg_dump", pg_dump)
    monkeypatch.setattr(offsite_backup, "upload_set", upload)
    night = await offsite_backup.run(engine, session_factory, None)
    assert night["named"] == dumped == ["reference/old.pdf"]
    assert night["taken"] == {"reference/old.pdf": b"old", "reference/new.pdf": b"new"}


async def test_the_first_copy_does_not_even_start_while_an_einsatz_runs(live, session_factory, tmp_path, monkeypatch):
    """Later nights do: their dump and new files are small."""
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path / "storage"))
    done: list[str] = []

    async def running(db, now):
        return True

    async def dump(*given):
        done.append("dump")

    async def upload(client, **given):
        return {}

    monkeypatch.setattr("app.vehicle_presence.running_incident_exists", running)
    monkeypatch.setattr(offsite_backup, "dump_database", dump)
    monkeypatch.setattr(offsite_backup, "upload_set", upload)
    with pytest.raises(BackupError, match="the first copy waits for a running Einsatz"):
        await offsite_backup.run(None, session_factory, None)
    assert done == []
    (Path(storage.backup_directory()) / "offsite-index.complete").touch()
    await offsite_backup.run(None, session_factory, None)
    assert done == ["dump"]


async def test_a_success_ends_the_night_and_a_failure_is_tried_again(live, session_factory, db_session, monkeypatch):
    outcomes: list = [BackupError("SharePoint answered 403"), OSError("/secret/path"), {"files": 3}]

    async def run(engine, sessions, client):
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    async def row() -> ConnectorState:
        db_session.expire_all()
        query = select(ConnectorState).where(ConnectorState.name == connector_state.OFFSITE_BACKUP)
        return (await db_session.execute(query)).scalar_one()

    monkeypatch.setattr(offsite_backup, "run", run)
    await offsite_backup.tick(None, session_factory)
    assert (await row()).last_error == "SharePoint answered 403" and (await row()).last_success_at is None
    await offsite_backup.tick(None, session_factory)
    assert (await row()).last_error == "OSError"
    await offsite_backup.tick(None, session_factory)
    assert (await row()).last_error is None and (await row()).detail["files"] == 3
    await offsite_backup.tick(None, session_factory)  # fresh: `outcomes` is empty and is not asked
    states = await connector_state.states(db_session, (connector_state.BACKUP,))
    assert states[connector_state.BACKUP]["lastSuccess"] is not None


async def test_two_days_without_a_success_show_and_fail_the_monitor(live, db_session, session_factory, monkeypatch):
    """Counted from the moment it was switched on: also when the nightly job never ran."""

    async def items(**row) -> list[attention.Item]:
        if row:
            await db_session.merge(ConnectorState(name=connector_state.OFFSITE_BACKUP, last_error="403", **row))
            await db_session.commit()
        db_session.expire_all()
        return await attention.attention_items(db_session, connectors=[])

    def ago(hours: int) -> datetime:
        return datetime.now(UTC) - timedelta(hours=hours)

    [unknown] = await items()  # not even the start was noted
    assert (unknown.area, unknown.since) == ("backup", None)
    await offsite_backup.note_switch(session_factory)
    assert await items() == []
    await items(detail={"since": ago(50).isoformat()})
    await offsite_backup.note_switch(session_factory)  # a restart does not start the clock again
    [never] = await items()
    assert (never.area, never.since, never.error) == ("backup", None, "403")
    assert attention.heartbeat_items([never]) == [never] and "403" not in never.line()
    assert await items(detail={"since": ago(90).isoformat()}, last_success_at=ago(47)) == []
    assert [i.area for i in await items(detail={"since": ago(90).isoformat()}, last_success_at=ago(49))] == ["backup"]
    monkeypatch.setattr(settings, "offsite_backup_folder_id", "")
    await offsite_backup.note_switch(session_factory)
    assert await items() == []
    monkeypatch.setattr(settings, "offsite_backup_folder_id", "folder")  # on again after months
    await offsite_backup.note_switch(session_factory)
    assert await items() == []


async def test_a_failed_clean_up_shows_although_the_backup_worked(live, session_factory, db_session, monkeypatch):
    async def run(engine, sessions, client):
        return {"files": 3, "cleanupError": "nothing is deleted, the object list of x is not whole"}

    monkeypatch.setattr(offsite_backup, "run", run)
    await offsite_backup.note_switch(session_factory)
    await offsite_backup.tick(None, session_factory)
    [item] = await attention.attention_items(db_session, connectors=[])
    assert (item.area, item.detail) == ("backup", "cleanup") and "not whole" in (item.error or "")
    assert item.line().startswith("Externe Sicherung: alte Sicherungen nicht gelöscht")


async def test_the_app_notes_the_switch_when_it_starts(live, session_factory, db_session, monkeypatch):
    from app.main import app

    async def standby() -> None:
        return None

    monkeypatch.setattr(scheduler, "async_session_maker", session_factory)
    monkeypatch.setattr(scheduler, "_acquire_scheduler_lock", standby)
    await scheduler.start_scheduler(app)
    await scheduler.stop_scheduler()
    row = await db_session.get(ConnectorState, connector_state.OFFSITE_BACKUP)
    assert row is not None and row.detail["since"]


async def test_the_files_the_rows_name_are_read_from_every_table(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("reads the PostgreSQL catalogue")
    db_session.add(ReferenceDataset(id="d", kind="geojson", title="t", storage_key="reference/d.json"))
    await db_session.commit()
    assert await offsite_backup.named_files(await db_session.connection()) == {"reference/d.json"}
