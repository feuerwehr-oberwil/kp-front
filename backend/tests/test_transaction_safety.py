"""Non-database side effects follow the transaction which made them reachable."""

import asyncio
from contextlib import asynccontextmanager
from datetime import UTC, datetime

import anyio
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app import database, push, storage, webhooks
from app.models import Incident
from app.transaction_hooks import after_commit, after_rollback

pytestmark = pytest.mark.asyncio


@pytest.fixture
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    return tmp_path


async def _start_transaction(db) -> None:
    await db.execute(select(Incident.id).limit(1))


async def test_new_blob_is_compensated_on_rollback(db_session, isolated_storage):
    await _start_transaction(db_session)
    storage.put_bytes("media/new.jpg", b"new")
    storage.created_in_transaction(db_session, "media/new.jpg")

    await db_session.rollback()

    assert not storage.exists("media/new.jpg")


async def test_obsolete_blob_is_deleted_only_after_commit(db_session, isolated_storage):
    storage.put_bytes("plans/old.pdf", b"old")
    await _start_transaction(db_session)
    storage.delete_after_commit(db_session, "plans/old.pdf")
    assert storage.exists("plans/old.pdf")

    await db_session.rollback()
    assert storage.exists("plans/old.pdf")

    await _start_transaction(db_session)
    storage.delete_after_commit(db_session, "plans/old.pdf")
    await db_session.commit()
    assert not storage.exists("plans/old.pdf")


async def test_savepoint_completion_does_not_fire_outer_callbacks(db_session):
    seen: list[str] = []
    async with db_session.begin():
        after_commit(db_session, lambda: seen.append("commit"))
        after_rollback(db_session, lambda: seen.append("rollback"))
        async with db_session.begin_nested():
            pass
        assert seen == []
    assert seen == ["commit"]


async def test_savepoint_rollback_compensates_inner_work_but_keeps_outer_callbacks(db_session, isolated_storage):
    seen: list[str] = []
    transaction = await db_session.begin()
    after_commit(db_session, lambda: seen.append("commit"))
    after_rollback(db_session, lambda: seen.append("rollback"))
    savepoint = await db_session.begin_nested()
    storage.put_bytes("media/savepoint.jpg", b"inner")
    storage.created_in_transaction(db_session, "media/savepoint.jpg")
    await savepoint.rollback()
    assert seen == []
    assert not storage.exists("media/savepoint.jpg")

    await transaction.rollback()
    assert seen == ["rollback"]


async def test_successful_savepoint_remains_covered_by_outer_rollback(db_session, isolated_storage):
    transaction = await db_session.begin()
    async with db_session.begin_nested():
        storage.put_bytes("snapshots/inner.json", b"{}")
        storage.created_in_transaction(db_session, "snapshots/inner.json")
    assert storage.exists("snapshots/inner.json")

    await transaction.rollback()
    assert not storage.exists("snapshots/inner.json")


async def test_webhook_is_dropped_on_rollback(db_session, monkeypatch):
    row = Incident(title="Rollback", source="manual", status="offen", started_at=datetime.now(UTC))
    db_session.add(row)
    await db_session.flush()
    calls: list[tuple[str, dict]] = []

    async def fake_deliver(url: str, payload: dict) -> None:
        calls.append((url, payload))

    async def fake_config(_db):
        return type("Config", (), {"webhooks": ["https://hook.example.test/incident"]})()

    monkeypatch.setattr(webhooks, "_deliver", fake_deliver)
    monkeypatch.setattr("app.alarms.get_alarms_config", fake_config)
    await webhooks.notify_incident_created(db_session, row)

    await db_session.rollback()
    await asyncio.sleep(0)
    assert calls == []


async def test_push_runs_after_commit_and_not_after_rollback(db_session, monkeypatch):
    monkeypatch.setattr(push, "push_enabled", lambda: True)
    calls: list[dict] = []

    async def fake_broadcast(_db, **kwargs):
        calls.append(kwargs)
        return 1

    async def fake_load(_db):
        return None

    monkeypatch.setattr(push, "broadcast", fake_broadcast)
    monkeypatch.setattr("app.credentials.load", fake_load)

    await _start_transaction(db_session)
    assert await push.notify_new_alarm(db_session, tag="rolled-back") == 1
    await db_session.rollback()
    await asyncio.sleep(0)
    assert calls == []

    await _start_transaction(db_session)
    assert await push.notify_new_alarm(db_session, tag="committed") == 1
    await db_session.commit()
    await asyncio.gather(*tuple(push._inflight))  # the push reads its audience, then sends
    assert [call["tag"] for call in calls] == ["committed"]


async def _reached(event: asyncio.Event, request: asyncio.Task) -> None:
    """The request got to the point the test cancels it at. One that failed on the way (no database
    connection left, 25.12.2026) raises here; waiting for the event alone never ended."""
    waiting = asyncio.create_task(event.wait())
    done, _ = await asyncio.wait({waiting, request}, return_when=asyncio.FIRST_COMPLETED)
    if waiting not in done:
        waiting.cancel()
        await request
        pytest.fail("the request ended before it got there")


async def _request_until_cancelled(on_stored, at_work=lambda _db: anyio.sleep_forever()) -> None:
    """A request as FastAPI runs it: `_committing_session` around an endpoint that has stored a
    new blob for its row and is still at work (`at_work`) when the cancel arrives."""
    async with asynccontextmanager(database._committing_session)() as db:
        await _start_transaction(db)
        storage.put_bytes("media/cancelled.jpg", b"new")
        storage.created_in_transaction(db, "media/cancelled.jpg")
        on_stored()
        await at_work(db)


async def _a_running_query(db) -> None:
    await db.execute(text("SELECT pg_sleep(2)"))


async def _a_flush_behind_a_row_lock(db) -> None:
    """The flush's UPDATE waits for the row lock the test holds (a cancel inside a flush can break
    SQLAlchemy's own rollback, which then never announces it)."""
    row = (await db.execute(select(Incident).where(Incident.title == "Gesperrt"))).scalar_one()
    row.title = "Geändert"
    await db.flush()


@pytest.mark.parametrize("at_work", [None, _a_running_query, _a_flush_behind_a_row_lock])
@pytest.mark.parametrize("cancel", ["task", "scope"])
async def test_a_cancelled_request_rolls_back_and_drops_its_new_blob(
    cancel, at_work, session_factory, isolated_storage, monkeypatch
):
    """`task`: asyncio's own cancel (uvicorn's shutdown). `scope`: an anyio cancel scope (Starlette,
    task groups), which cancels every later await in it again – the rollback must not be one."""
    if at_work is not None and session_factory.kw["bind"].dialect.name != "postgresql":
        pytest.skip("a query that waits needs Postgres")
    monkeypatch.setattr(database, "async_session_maker", session_factory)
    scope = anyio.CancelScope()

    async def request() -> None:
        with scope:
            await _request_until_cancelled(stored.set, *([at_work] if at_work else []))

    async with session_factory() as holder:
        holder.add(Incident(title="Gesperrt", source="manual", status="offen", started_at=datetime.now(UTC)))
        await holder.commit()
        await holder.execute(select(Incident).where(Incident.title == "Gesperrt").with_for_update())
        stored = asyncio.Event()
        task = asyncio.create_task(request())
        await _reached(stored, task)
        await asyncio.sleep(0.3)  # the endpoint is inside its await now
        if cancel == "task":
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert task.cancelled()  # the cancel goes on unchanged
        else:
            scope.cancel()
            await task
            assert scope.cancelled_caught
        await holder.rollback()
    assert not storage.exists("media/cancelled.jpg")


async def test_a_cancel_during_the_commit_keeps_the_blob(session_factory, isolated_storage, monkeypatch):
    """The server may already have committed the row, so no rollback hook may delete its blob."""
    monkeypatch.setattr(database, "async_session_maker", session_factory)
    committing = asyncio.Event()

    async def commit_in_flight(_session) -> None:  # waits for the server's answer
        committing.set()
        await anyio.sleep_forever()

    monkeypatch.setattr(AsyncSession, "commit", commit_in_flight)

    async def request() -> None:
        async with asynccontextmanager(database._committing_session)() as db:
            await _start_transaction(db)
            storage.put_bytes("media/committing.jpg", b"new")
            storage.created_in_transaction(db, "media/committing.jpg")

    task = asyncio.create_task(request())
    await _reached(committing, task)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert storage.exists("media/committing.jpg")


async def test_a_stalled_rollback_does_not_hold_a_cancelled_request(session_factory, isolated_storage, monkeypatch):
    """The rollback is shielded from the cancel, but a database that never answers it must not
    keep the cancelled request (and its connection) forever."""
    monkeypatch.setattr(database, "async_session_maker", session_factory)
    monkeypatch.setattr(database, "ROLLBACK_LIMIT_S", 0.2)
    real_rollback = AsyncSession.rollback
    stalled = 0

    async def rollback_never_answered(session) -> None:
        nonlocal stalled
        stalled += 1
        if stalled == 1:  # the shielded one; the session's close may roll back for real
            await anyio.sleep_forever()
        await real_rollback(session)

    monkeypatch.setattr(AsyncSession, "rollback", rollback_never_answered)
    stored = asyncio.Event()
    scope = anyio.CancelScope()

    async def request() -> None:
        with scope:
            await _request_until_cancelled(stored.set)

    task = asyncio.create_task(request())
    await _reached(stored, task)
    scope.cancel()
    await asyncio.wait_for(task, 5)
    assert scope.cancelled_caught
