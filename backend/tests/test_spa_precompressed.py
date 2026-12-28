"""The build's .br/.gz copies go out for the codings a request takes; every other request keeps
the answer the gzip middleware gives it (app/spa.py · _precompressed).

The copies here are stand-in bytes – the server's job is to send the copy as it is; that a copy
decodes to its file is scripts/precompress.test.mjs. Runs on the locked Starlette and on 1.10
(`uv run --with 'starlette>=1.10,<1.11' pytest tests/test_spa_precompressed.py`), because the
pass-through of an encoded answer lives inside Starlette's GZipMiddleware.
"""

import gzip
import mimetypes
import os
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app.config import settings
from app.gzip_response import SelectiveGZipMiddleware
from app.spa import mount_spa

pytestmark = pytest.mark.asyncio

SCRIPT = b"export const unit = 'TLF';\n" * 400
BR = b"brotli copy of App.js"  # stand-in bytes, see the module docstring
GZ = gzip.compress(SCRIPT, mtime=0)


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> httpx.AsyncClient:
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html><head></head></html>")
    for directory in (tmp_path / "assets", tmp_path):
        (directory / "App.js").write_bytes(SCRIPT)
        (directory / "App.js.br").write_bytes(BR)
        (directory / "App.js.gz").write_bytes(GZ)
    (tmp_path / "sw.js").write_bytes(SCRIPT)
    (tmp_path / "sw.js.br").write_bytes(BR)
    (tmp_path / "assets" / "only-gz.js").write_bytes(SCRIPT)
    (tmp_path / "assets" / "only-gz.js.gz").write_bytes(GZ)
    (tmp_path / "assets" / "font.woff2").write_bytes(SCRIPT)
    monkeypatch.setattr(settings, "spa_dir", str(tmp_path))
    # As in the image (Python 3.12, no /etc/mime.types): no type for `.woff2` until mount_spa adds it.
    mimetypes.guess_type("x")  # loads the tables, so the line below removes from the live one
    monkeypatch.delitem(mimetypes.types_map, ".woff2", raising=False)
    app = FastAPI()
    mount_spa(app)
    app.add_middleware(SelectiveGZipMiddleware, minimum_size=1024)
    # httpx would decode gzip itself (and fail on the stand-in brotli): read the wire bytes.
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


async def _wire(client: httpx.AsyncClient, path: str, headers: dict[str, str]) -> tuple[httpx.Response, bytes]:
    async with client.stream("GET", path, headers=headers) as r:
        return r, b"".join([chunk async for chunk in r.aiter_raw()])


@pytest.mark.parametrize("path", ["/assets/App.js", "/App.js"])
@pytest.mark.parametrize(
    ("accept_encoding", "coding"),
    [
        ("br", "br"),
        ("gzip, br", "br"),
        ("gzip, deflate, br, zstd", "br"),
        ("br;q=0, gzip", "gzip"),
        ("gzip;q=0, br", "br"),
        ("BR", "br"),
        ("gzip", "gzip"),
    ],
)
async def test_a_request_that_takes_a_coding_gets_the_builds_copy(
    client: httpx.AsyncClient, path: str, accept_encoding: str, coding: str
):
    r, body = await _wire(client, path, {"Accept-Encoding": accept_encoding})
    assert r.status_code == 200
    assert body == {"br": BR, "gzip": GZ}[coding]
    assert r.headers["content-encoding"] == coding
    assert r.headers["content-length"] == str(len(body))
    assert r.headers["vary"] == "Accept-Encoding"
    assert r.headers["content-type"].startswith(("text/javascript", "application/javascript"))
    assert r.headers["etag"].endswith(f'-{coding}"')


@pytest.mark.parametrize(
    ("accept_encoding", "encoding"),
    [(None, None), ("identity", None), ("*", None), ("br;q=0", None), ("xgzipx", "gzip"), ("brx", None)],
)
async def test_a_request_that_names_neither_coding_takes_todays_path(
    client: httpx.AsyncClient, accept_encoding: str | None, encoding: str | None
):
    headers = {"Accept-Encoding": accept_encoding} if accept_encoding is not None else {"Accept-Encoding": ""}
    r, body = await _wire(client, "/assets/App.js", headers)
    # today's path: the middleware's own answer (a substring «gzip» still gzips on request)
    assert (r.headers.get("content-encoding"), r.headers.get("vary")) == (encoding, "Accept-Encoding")
    assert (gzip.decompress(body) if encoding else body) == SCRIPT


async def test_a_range_request_gets_the_file_not_a_copy(client: httpx.AsyncClient):
    r, body = await _wire(client, "/assets/App.js", {"Accept-Encoding": "br", "Range": "bytes=0-9"})
    assert (r.status_code, body, r.headers.get("content-encoding")) == (206, SCRIPT[:10], None)


async def test_without_a_br_copy_a_br_and_gzip_client_gets_the_gz_copy(client: httpx.AsyncClient):
    r, body = await _wire(client, "/assets/only-gz.js", {"Accept-Encoding": "gzip, br"})
    assert (r.headers["content-encoding"], body) == ("gzip", GZ)


async def test_a_304_confirms_only_the_coding_it_was_given_for(client: httpx.AsyncClient):
    first, _ = await _wire(client, "/assets/App.js", {"Accept-Encoding": "br"})
    etag = first.headers["etag"]
    same = await client.get("/assets/App.js", headers={"Accept-Encoding": "br", "If-None-Match": etag})
    assert (same.status_code, same.headers["etag"], same.headers["vary"]) == (304, etag, "Accept-Encoding")
    other, body = await _wire(client, "/assets/App.js", {"Accept-Encoding": "gzip", "If-None-Match": etag})
    assert (other.status_code, body) == (200, GZ)


async def test_the_copys_date_never_confirms_another_coding(client: httpx.AsyncClient):
    first, _ = await _wire(client, "/assets/App.js", {"Accept-Encoding": "br"})
    assert "last-modified" not in first.headers
    # a date a client could only have from the copy (later than the file) confirms no coding
    later = "Fri, 01 Jan 2100 00:00:00 GMT"
    br, body = await _wire(client, "/assets/App.js", {"Accept-Encoding": "br", "If-Modified-Since": later})
    assert (br.status_code, body) == (200, BR)


@pytest.mark.parametrize("accept_encoding", ["br", "identity"])
async def test_an_update_check_gets_a_304_until_the_bytes_change(
    client: httpx.AsyncClient, tmp_path: Path, accept_encoding: str
):
    """Every device asks for the worker files every 5 minutes. A new build's file has other bytes, but
    may have the same length and date – it must never be confirmed as the old one."""
    take = {"Accept-Encoding": accept_encoding}
    first, _ = await _wire(client, "/sw.js", take)
    known = {**take, "If-None-Match": first.headers["etag"]}
    same, body = await _wire(client, "/sw.js", known)
    assert (same.status_code, body, same.headers["cache-control"]) == (304, b"", "no-cache")
    assert (same.headers["etag"], same.headers["vary"]) == (first.headers["etag"], "Accept-Encoding")
    # the same content in the other coding is not sent again either
    other = {**known, "Accept-Encoding": "identity" if accept_encoding == "br" else "br"}
    assert (await _wire(client, "/sw.js", other))[0].status_code == 304

    for name in ("sw.js", "sw.js.br"):
        file = tmp_path / name
        old = file.stat()
        file.write_bytes(file.read_bytes()[::-1])
        os.utime(file, ns=(old.st_atime_ns, old.st_mtime_ns))
    changed, body = await _wire(client, "/sw.js", known)
    assert (changed.status_code, body) == (200, (BR if accept_encoding == "br" else SCRIPT)[::-1])
    # a date alone confirms nothing
    later = {**take, "If-Modified-Since": "Fri, 01 Jan 2100 00:00:00 GMT"}
    assert "last-modified" not in changed.headers
    assert (await _wire(client, "/sw.js", later))[0].status_code == 200


async def test_accept_encoding_on_two_header_lines_is_read_as_one(client: httpx.AsyncClient):
    async with client.stream(
        "GET", "/assets/App.js", headers=[("Accept-Encoding", "gzip"), ("Accept-Encoding", "br")]
    ) as r:
        assert r.headers["content-encoding"] == "br"


async def test_head_answers_like_get(client: httpx.AsyncClient):
    r = await client.head("/assets/App.js", headers={"Accept-Encoding": "br"})
    assert (r.status_code, r.headers["content-encoding"], r.headers["content-length"]) == (200, "br", str(len(BR)))


async def test_woff2_is_a_font_and_not_gzipped(client: httpx.AsyncClient):
    r, body = await _wire(client, "/assets/font.woff2", {"Accept-Encoding": "gzip"})
    assert (r.headers["content-type"], r.headers.get("content-encoding"), body) == ("font/woff2", None, SCRIPT)
