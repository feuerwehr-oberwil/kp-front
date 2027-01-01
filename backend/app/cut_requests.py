"""What a request gets that the shutdown limit cuts (`--timeout-graceful-shutdown`, backend/start.sh).

uvicorn cancels the requests still open at the limit and would answer them 500. To a device that is
the server's own fault about THIS request: a photo can end as «failed», a save goes out again at once
in its other form. A 502 is what the proxy says while the app restarts, so the device keeps the work
and sends it again under the same id. Not a 503: that ends the vehicle poll for the session.

The transaction of a cut request rolls back (database · _committing_session). Was it cut during its
commit, the id decides: the retry finds what is stored, or stores it.
"""

import asyncio
from typing import cast

from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: How long the shutdown lets the cut requests roll back and answer. Counted on top of the limit;
#: both together stay under the 10 s after which a container host kills.
SETTLE_LIMIT_S = 2.0

_open: set[asyncio.Task[object]] = set()


async def settle_cut_requests() -> None:
    """Wait for the cut requests to end. uvicorn starts the lifespan's shutdown in the moment it
    cancels them and leaves right after it, so main · lifespan calls this first."""
    if _open:
        await asyncio.wait(_open, timeout=SETTLE_LIMIT_S)


class AnswerCutRequests:
    """ASGI middleware, installed outermost. Only the shutdown limit cancels a request's own task;
    a client that hangs up does not."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        task = cast("asyncio.Task[object]", asyncio.current_task())  # an ASGI app always runs in one
        _open.add(task)
        started = False

        async def noting_send(message: Message) -> None:
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, receive, noting_send)
        except asyncio.CancelledError:
            if started:  # half an answer is out: uvicorn closes the connection, the device sees it break
                raise
            await send(
                {
                    "type": "http.response.start",
                    "status": 502,
                    "headers": [(b"content-length", b"0"), (b"connection", b"close")],
                }
            )
            await send({"type": "http.response.body", "body": b""})
        finally:
            _open.discard(task)
