"""Response gzip that leaves already-compressed bodies alone.

Starlette's `GZipMiddleware` compresses every response above the minimum size, at level 9, on
the one server process that also answers the saves. Two things were wasted: level 9 buys 0.3 %
over level 6 on the app's JS, and WebP plan tiles, JPEG photos, PDFs and the media ZIP do not
shrink at all — a crew opening an object makes every tablet prefetch its tiles at once.

Built on Starlette's public API only: its `GZipMiddleware` does the compressing, and the app it
wraps sends an already-compressed response straight to the server, past the gzip responder.

The SPA's text files mostly arrive here encoded already – the build's .br/.gz copies, picked in
app/spa.py – and `GZipMiddleware` passes an answer with a `Content-Encoding` through untouched.
"""

from starlette.datastructures import Headers
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

#: Content types whose bytes are compressed already. `image/svg+xml` is text and stays in; the map
#: slice (app/offline_map.py) is mostly JPEG, and large enough to hold the event loop.
ALREADY_COMPRESSED = (
    "image/",
    "audio/",
    "video/",
    "application/pdf",
    "application/zip",
    "application/vnd.kp-front.map-slice",
    "font/woff",
)
COMPRESS_LEVEL = 6


def _is_already_compressed(start: Message) -> bool:
    content_type = Headers(raw=start["headers"]).get("content-type", "")
    return content_type.startswith(ALREADY_COMPRESSED) and not content_type.startswith("image/svg")


class SelectiveGZipMiddleware:
    """Used once, in `main.py`, in place of Starlette's own."""

    def __init__(self, app: ASGIApp, minimum_size: int = 500) -> None:
        self.app = app
        self.minimum_size = minimum_size

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Only a client that takes gzip skips the responder: without gzip, Starlette's identity
        # responder still adds `Vary: Accept-Encoding` to a large PDF or tile, as it always did.
        if scope["type"] != "http" or "gzip" not in Headers(scope=scope).get("Accept-Encoding", ""):
            await GZipMiddleware(self.app, self.minimum_size, COMPRESS_LEVEL)(scope, receive, send)
            return

        async def app_skipping_compressed(scope: Scope, receive: Receive, gzip_send: Send) -> None:
            # The response start decides once where every message of this response goes. A skipped
            # start waits for the first body, as in the gzip responder: a file that fails to open
            # after its start still ends as a 500, not as an empty 200.
            target = gzip_send
            held_start: Message | None = None

            async def route(message: Message) -> None:
                nonlocal target, held_start
                if message["type"] == "http.response.start" and _is_already_compressed(message):
                    target, held_start = send, message
                    return
                if held_start is not None:
                    await send(held_start)
                    held_start = None
                await target(message)

            await self.app(scope, receive, route)

        await GZipMiddleware(app_skipping_compressed, self.minimum_size, COMPRESS_LEVEL)(scope, receive, send)
