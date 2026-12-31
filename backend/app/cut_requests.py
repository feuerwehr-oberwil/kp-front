"""What a request gets that the shutdown limit cuts (`--timeout-graceful-shutdown`, backend/start.sh).

uvicorn cancels the requests still open at the limit and would answer them 500. To a device that is
the server's own fault about THIS request: a photo can end as «failed», a save goes out again at once
in its other form. A 502 is what the proxy says while the app restarts, so the device keeps the work
and sends it again under the same id. Not a 503: that ends the vehicle poll for the session.

The transaction of a cut request rolls back (database · _committing_session). Was it cut during its
commit, the id decides: the retry finds what is stored, or stores it.
"""

import asyncio

from starlette.types import ASGIApp, Message, Receive, Scope, Send


class AnswerCutRequests:
    """ASGI middleware, installed outermost. Only the shutdown limit cancels a request's own task;
    a client that hangs up does not."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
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
