"""The shutdown limit cuts a request (app/cut_requests): what the device is told, and that its second
try of an upload loses and doubles nothing. Then the start: the volume sweep does not hold it up."""

import asyncio
import socket
import threading

import httpx
import pytest
import uvicorn
from fastapi import FastAPI
from sqlalchemy import func, select

import app.storage as storage_mod
from app import main, scheduler
from app.config import settings
from app.cut_requests import AnswerCutRequests, settle_cut_requests
from app.models import Media


async def test_a_request_held_past_the_limit_is_answered_like_a_restarting_server():
    held = asyncio.Event()
    order: list[str] = []

    async def hold(scope, receive, send) -> None:
        if scope["type"] == "lifespan":  # as main · lifespan: the shutdown waits for the cut ones
            await receive()
            await send({"type": "lifespan.startup.complete"})
            await receive()
            await settle_cut_requests()
            order.append("shutdown goes on")
            await send({"type": "lifespan.shutdown.complete"})
            return
        held.set()
        try:
            await asyncio.Event().wait()
        finally:
            await asyncio.sleep(0.3)  # the rollback
            order.append("request rolled back")

    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        config = uvicorn.Config(AnswerCutRequests(hold), log_config=None, timeout_graceful_shutdown=1)
        server = uvicorn.Server(config)
        serving = asyncio.create_task(server.serve(sockets=[sock]))
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{sock.getsockname()[1]}") as http:
            asking = asyncio.create_task(http.get("/held"))
            await asyncio.wait_for(held.wait(), timeout=5)
            server.should_exit = True
            answer = await asyncio.wait_for(asking, timeout=5)
            await asyncio.wait_for(serving, timeout=5)
    assert answer.status_code == 502
    assert answer.content == b""
    assert order == ["request rolled back", "shutdown goes on"]


async def test_a_cut_after_the_answer_began_stays_a_broken_answer():
    begun = asyncio.Event()

    async def half(_scope, _receive, send) -> None:
        await send({"type": "http.response.start", "status": 200, "headers": []})
        begun.set()
        await asyncio.Event().wait()

    sent: list[str] = []

    async def send(message) -> None:
        sent.append(message["type"])

    task = asyncio.create_task(AnswerCutRequests(half)({"type": "http"}, None, send))
    await begun.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert sent == ["http.response.start"]


async def test_a_cut_upload_leaves_nothing_and_its_second_try_stores_one_file(
    client, editor, db_session, tmp_path, monkeypatch
):
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))
    login = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert login.status_code == 200
    incident = (await client.post("/api/incidents", json={"title": "Test Einsatz"})).json()["id"]

    def send():
        return client.post(
            f"/api/incidents/{incident}/media",
            files={"file": ("foto.jpg", b"\xff\xd8\xff\xe0fakejpegbytes", "image/jpeg")},
            data={"kind": "photo", "upload_id": "mq1-cut"},
        )

    def stored() -> list:
        return [p for p in tmp_path.rglob("*") if p.is_file() and ".kp-backup" not in p.parts]

    writing = asyncio.Event()
    put_astream = storage_mod.put_astream

    async def stall(key, chunks, max_bytes=None):
        async def slow():
            async for chunk in chunks:
                yield chunk
                writing.set()
                await asyncio.Event().wait()

        return await put_astream(key, slow(), max_bytes)

    with monkeypatch.context() as patched:
        patched.setattr(storage_mod, "put_astream", stall)
        cut = asyncio.create_task(send())
        await asyncio.wait_for(writing.wait(), timeout=5)
        assert len(stored()) == 1  # the unpublished temporary file
        cut.cancel()
        assert (await cut).status_code == 502
    assert stored() == []

    assert (await send()).status_code == 201
    assert len(stored()) == 1
    assert (await db_session.execute(select(func.count()).select_from(Media))).scalar_one() == 1


async def test_neither_the_start_nor_the_stop_waits_for_the_volume_sweep(monkeypatch):
    sweeping, release = threading.Event(), threading.Event()

    def sweep() -> int:
        sweeping.set()
        release.wait(10)
        return 0

    async def nothing(*_args) -> None: ...

    class Engine:
        dispose = staticmethod(nothing)

    monkeypatch.setattr(storage_mod, "sweep_upload_leftovers", sweep)
    monkeypatch.setattr(settings, "seed_database", False)
    monkeypatch.setattr(settings, "dev_create_all", False)
    monkeypatch.setattr(main, "engine", Engine())
    monkeypatch.setattr(main, "keep_running_build", nothing)
    monkeypatch.setattr(scheduler, "start_scheduler", nothing)
    monkeypatch.setattr(scheduler, "stop_scheduler", nothing)
    try:
        async with asyncio.timeout(5):
            async with main.lifespan(FastAPI()):
                assert await asyncio.to_thread(sweeping.wait, 5)
    finally:
        release.set()
