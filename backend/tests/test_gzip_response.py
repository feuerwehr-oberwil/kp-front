"""Response gzip: text shrinks, bytes that are compressed already pass untouched.

`SelectiveGZipMiddleware` sits on Starlette's public `GZipMiddleware`; these tests run on the locked
Starlette and on the newer one Dependabot proposes, so a change inside Starlette shows up here.
"""

from pathlib import Path

import httpx
import pytest
from starlette.applications import Starlette
from starlette.responses import FileResponse, Response, StreamingResponse
from starlette.routing import Mount, Route

from app.gzip_response import SelectiveGZipMiddleware

pytestmark = pytest.mark.asyncio

BODY = b"plan tile " * 400  # well past the minimum size, and it would shrink


def _app() -> Starlette:
    def serve(media_type: str):
        async def endpoint(_request) -> Response:
            return Response(BODY, media_type=media_type)

        return endpoint

    app = Starlette(
        routes=[
            Route("/json", serve("application/json")),
            Route("/svg", serve("image/svg+xml")),
            Route("/tile", serve("image/webp")),
            Route("/pdf", serve("application/pdf")),
            Route("/map", serve("application/vnd.kp-front.map-slice")),
        ]
    )
    app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)
    return app


@pytest.mark.parametrize(
    ("path", "encoded"), [("/json", True), ("/svg", True), ("/tile", False), ("/pdf", False), ("/map", False)]
)
async def test_only_compressible_types_are_gzipped(path: str, encoded: bool):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=_app()), base_url="http://test") as client:
        r = await client.get(path, headers={"Accept-Encoding": "gzip"})
    assert r.content == BODY
    assert (r.headers.get("content-encoding") == "gzip") is encoded


PLAN = bytes(range(256)) * 800  # a plan PDF of 200 KiB: FileResponse sends it in several chunks
SCRIPT = b"export const unit = 'TLF';\n" * 4000  # app JS, also several chunks


async def _chunks():
    for _ in range(3):
        yield BODY


@pytest.fixture
def files_app(tmp_path: Path) -> Starlette:
    (tmp_path / "plan.pdf").write_bytes(PLAN)
    (tmp_path / "app.js").write_bytes(SCRIPT)

    async def plan(_request) -> FileResponse:
        return FileResponse(tmp_path / "plan.pdf")

    async def script(_request) -> FileResponse:
        return FileResponse(tmp_path / "app.js")

    async def stream(_request) -> StreamingResponse:
        return StreamingResponse(_chunks(), media_type="text/plain")

    app = Starlette(routes=[Route("/plan", plan), Route("/app.js", script), Route("/stream", stream)])
    app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)
    return app


@pytest.mark.parametrize(
    ("path", "request_headers", "status", "body", "encoding", "vary"),
    [
        ("/app.js", {"Accept-Encoding": "gzip"}, 200, SCRIPT, "gzip", "Accept-Encoding"),
        ("/stream", {"Accept-Encoding": "gzip"}, 200, BODY * 3, "gzip", "Accept-Encoding"),
        ("/plan", {"Accept-Encoding": "gzip"}, 200, PLAN, None, None),
        ("/plan", {"Accept-Encoding": "gzip", "Range": "bytes=100-70099"}, 206, PLAN[100:70100], None, None),
        # A client without gzip still gets the `Vary` Starlette's identity responder adds.
        ("/plan", {"Accept-Encoding": "identity"}, 200, PLAN, None, "Accept-Encoding"),
    ],
)
async def test_files_ranges_and_streams_encode_as_before(
    files_app: Starlette,
    path: str,
    request_headers: dict[str, str],
    status: int,
    body: bytes,
    encoding: str | None,
    vary: str | None,
):
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=files_app), base_url="http://test") as client:
        r = await client.get(path, headers=request_headers)
    assert (r.status_code, r.content) == (status, body)
    assert (r.headers.get("content-encoding"), r.headers.get("vary")) == (encoding, vary)
    if encoding is None:
        assert r.headers["content-length"] == str(len(body))


async def test_a_pdf_that_fails_after_its_start_still_ends_as_500():
    async def broken_plan(_scope, _receive, send) -> None:
        # FileResponse sends its start, then opens the file – which is gone.
        await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"application/pdf")]})
        raise FileNotFoundError("plan.pdf")

    app = Starlette(routes=[Mount("/plan", broken_plan)])
    app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/plan/", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 500
