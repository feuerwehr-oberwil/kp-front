"""KP Front's half of the off-site backup: who may run it, what a night contains, and what shows
when it does not work. The engine: test_offsite_store.py. With real tools: scripts/offsite-drill.sh."""

from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError
from sqlalchemy import select

from app import attention, connector_state, offsite_backup, storage
from app.config import Settings, settings
from app.models import ConnectorState, ReferenceDataset
from app.offsite_store import BackupError, Dump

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


def test_the_public_demo_never_touches_the_folder(live, monkeypatch):
    monkeypatch.setattr(settings, "demo_reset_cron", "0 0 * * *")
    assert not offsite_backup.enabled()


async def test_a_night_holds_every_file_its_dump_names(live, session_factory, tmp_path, monkeypatch):
    """While the dump runs a photo it names is deleted, and a new one arrives: both are in."""
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path / "storage"))
    storage.put_bytes("media/named.jpg", b"named by the dump")
    taken: dict[str, bytes] = {}

    async def dump(engine, recipient, destination):
        storage.delete("media/named.jpg")
        storage.put_bytes("media/new.jpg", b"new")
        destination.write_bytes(b"dump")
        return Dump(destination, "0" * 64, {})

    async def upload(client, *, files, **given):
        assert not storage.exists("media/named.jpg")  # the app is not held up by the upload
        taken.update({p.relative_to(files).as_posix(): p.read_bytes() for p in files.rglob("*") if p.is_file()})
        return {}

    async def named(db):
        return set()

    monkeypatch.setattr(offsite_backup, "dump_database", dump)
    monkeypatch.setattr(offsite_backup, "upload_set", upload)
    monkeypatch.setattr(offsite_backup, "named_files", named)
    await offsite_backup.run(None, session_factory, None)
    assert taken == {"media/named.jpg": b"named by the dump", "media/new.jpg": b"new"}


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
    assert (await row()).last_error is None and (await row()).detail == {"files": 3}
    await offsite_backup.tick(None, session_factory)  # fresh: `outcomes` is empty and is not asked
    states = await connector_state.states(db_session, (connector_state.BACKUP,))
    assert states[connector_state.BACKUP]["lastSuccess"] is not None


async def test_two_days_without_a_success_show_and_fail_the_monitor(live, db_session, monkeypatch):
    async def items() -> list[attention.Item]:
        return await attention.attention_items(db_session, connectors=[])

    now = datetime.now(UTC)
    row = ConnectorState(name=connector_state.OFFSITE_BACKUP, last_attempt_at=now, last_error="403")
    row.detail = {"since": (now - timedelta(hours=40)).isoformat()}
    db_session.add(row)
    await db_session.commit()
    assert await items() == []
    row.detail = {"since": (now - timedelta(hours=50)).isoformat()}
    await db_session.commit()
    [never] = await items()
    assert (never.area, never.since, never.error) == ("backup", None, "403")
    assert attention.heartbeat_items([never]) == [never] and "403" not in never.line()
    row.detail, row.last_success_at = {"files": 3}, now - timedelta(hours=47)
    await db_session.commit()
    assert await items() == []
    row.last_success_at = now - timedelta(hours=49)
    await db_session.commit()
    assert [item.area for item in await items()] == ["backup"]
    monkeypatch.setattr(settings, "offsite_backup_folder_id", "")
    assert await items() == []


async def test_the_files_the_rows_name_are_read_from_every_table(db_session):
    if db_session.bind.dialect.name != "postgresql":
        pytest.skip("reads the PostgreSQL catalogue")
    db_session.add(ReferenceDataset(id="d", kind="geojson", title="t", storage_key="reference/d.json"))
    await db_session.commit()
    assert await offsite_backup.named_files(db_session) == {"reference/d.json"}
