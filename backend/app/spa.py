"""Serve the built Vite SPA from FastAPI (single-service, same-origin in production).

Static assets are served from ``<spa_dir>/assets``; every other non-API GET falls back
to ``index.html`` so client-side routing works. If the build dir is absent (e.g. running
the API standalone in dev with Vite on :5188), this is a no-op.

Compression: the build writes ``<file>.br`` and ``<file>.gz`` beside each text file
(scripts/precompress.mjs). A file with such a copy goes out as the copy when the request
takes that coding (`_precompressed`); everything else – index.html, a Range request, a
client that takes neither – goes through `SelectiveGZipMiddleware` (app/gzip_response.py)
as before, which passes an answer that already has a ``Content-Encoding`` untouched.

Updates: ``/app-patch/<build>`` answers with what changed since that build (app/app_patches.py).
"""

import asyncio
import hashlib
import logging
import mimetypes
import os
import stat
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.datastructures import Headers
from starlette.responses import Response
from starlette.staticfiles import NotModifiedResponse
from starlette.types import Scope

from .app_patches import BUILD_HEADER, build_id, patch_response
from .config import settings

logger = logging.getLogger(__name__)


# The PWA update chain lives or dies on these files being revalidated on every fetch: without
# an explicit Cache-Control the browser applies HEURISTIC freshness (10% of file age), so hours
# after a deploy a tablet could keep re-reading a stale sw.js/index.html from its HTTP cache and
# never learn a new build exists. A device asks again every 5 minutes (src/lib/swUpdate.ts), so an
# unchanged file is answered with a 304 (`_revalidated`).
# sw-media-cache.js is an importScripts of sw.js: with the default `updateViaCache: 'imports'`
# the browser fetches it THROUGH the HTTP cache, so a new sw.js could install with an hour-old
# import. Same rule as sw-notify.js.
# Every script the worker imports (vite.config · workbox.importScripts) belongs here: with an
# hour of HTTP cache a NEW worker installs with an OLD import (tests/test_spa_cache.py compares).
_NO_CACHE_FILES = {
    "index.html",
    "sw.js",
    "sw-app-patch.js",
    "sw-boot-timing.js",
    "sw-notify.js",
    "sw-media-cache.js",
    "sw-tile-store.js",
    "manifest.webmanifest",
    "registerSW.js",
}


def _cache_control(basename: str) -> str:
    return "no-cache" if basename in _NO_CACHE_FILES else "public, max-age=3600"


#: The build's copies, in order of preference: brotli is smaller where both are taken.
_SIBLINGS = (("br", ".br"), ("gzip", ".gz"))


def _accepted_codings(accept_encoding: str) -> set[str]:
    """The codings a request names with a q above 0 (`br;q=0` is a no). `*` names none, so a
    client that sends only `*` keeps today's answer."""
    codings: set[str] = set()
    for item in accept_encoding.split(","):
        name, *params = (part.strip() for part in item.split(";"))
        q = 1.0
        for param in params:
            key, _, value = param.partition("=")
            if key.strip().lower() == "q":
                try:
                    q = float(value)
                except ValueError:
                    q = 0.0
        if q > 0:
            codings.add(name.lower())
    return codings


def _precompressed(path: str, scope: Scope) -> tuple[str, str, os.stat_result] | None:
    """The build's copy of `path` this request takes – (coding, its path, its stat) – or None.
    Never for a Range request: a range of an encoded body is not a range of the file. The copy
    sits beside `path` (a suffix adds no directory), so it is as contained as `path` is."""
    headers = Headers(scope=scope)
    if "range" in headers:
        return None
    accepted = _accepted_codings(", ".join(headers.getlist("accept-encoding")))
    for coding, suffix in _SIBLINGS:
        if coding in accepted:
            try:
                stat_result = os.stat(path + suffix)
            except OSError:
                continue
            if stat.S_ISREG(stat_result.st_mode):
                return coding, path + suffix, stat_result
    return None


def _precompressed_response(
    original: str, sibling: tuple[str, str, os.stat_result], cache_control: str
) -> FileResponse:
    """The copy, sent as `original`: its type, today's `Cache-Control`, the coding, and an ETag
    of its own (the copy's stat plus the coding), so a 304 never confirms another coding. No
    `Last-Modified`: the copy's date would let `If-Modified-Since` confirm the file's other codings."""
    coding, path, stat_result = sibling
    response = FileResponse(
        path,
        stat_result=stat_result,
        media_type=mimetypes.guess_type(original)[0] or "application/octet-stream",
        headers={"Cache-Control": cache_control, "Content-Encoding": coding, "Vary": "Accept-Encoding"},
    )
    response.headers["etag"] = response.headers["etag"][:-1] + f'-{coding}"'
    del response.headers["last-modified"]
    return response


def _revalidated(request: Request, built: str) -> Response:
    """The `_NO_CACHE_FILES` file at `built`, or the 304 when the caller has this very content.

    ⚠️ The ETag is the CONTENT's hash, not the file's date and size as `FileResponse` makes it: two
    builds write a `sw.js` of the same length, and an image build may set every date alike. A 304
    across them would keep a device on the old build for good. For the same reason no `Last-Modified`.
    Weak and without the coding in it: a proxy or the gzip middleware may still encode the answer, and
    Caddy cuts a «-gzip» off the tag it hands back."""
    cache_control = _cache_control(os.path.basename(built))
    sibling = _precompressed(built, request.scope)
    response = (
        _precompressed_response(built, sibling, cache_control)
        if sibling is not None
        else FileResponse(built, stat_result=os.stat(built), headers={"Cache-Control": cache_control})
    )
    with open(built, "rb") as f:
        etag = f'W/"{hashlib.sha256(f.read()).hexdigest()[:32]}"'
    response.headers["etag"] = etag
    del response.headers["last-modified"]
    known = {tag.strip().removeprefix("W/") for tag in request.headers.get("if-none-match", "").split(",")}
    if etag.removeprefix("W/") not in known:
        return response
    unchanged = NotModifiedResponse(response.headers)
    unchanged.headers.setdefault("vary", "Accept-Encoding")
    return unchanged


_IMMUTABLE = "public, max-age=31536000, immutable"


class ImmutableStaticFiles(StaticFiles):
    """/assets/* carries a content hash in the filename — safe to cache forever."""

    def file_response(
        self, full_path: str | os.PathLike[str], stat_result: os.stat_result, scope: Scope, status_code: int = 200
    ) -> Response:
        sibling = _precompressed(str(full_path), scope)
        if sibling is None:
            return super().file_response(full_path, stat_result, scope, status_code)
        response = _precompressed_response(str(full_path), sibling, _IMMUTABLE)
        if self.is_not_modified(response.headers, Headers(scope=scope)):
            return NotModifiedResponse(response.headers)
        return response

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = _IMMUTABLE
        return response


# The public demo advertises itself: a forwarded demo link shows a card in WhatsApp/Teams. The
# picture is the landing page's hero, so the two stay one image (site/capture.mjs refreshes
# both). A station never gets these — its Lagekarte is nobody's link preview.
_DEMO_OG = """<meta property="og:type" content="website">
<meta property="og:title" content="KP Front – Demo: Zimmerbrand in Musterdorf">
<meta property="og:description" content="Ohne Login ausprobieren – Karte, Pläne, Trupps, Verlauf und Rapport in einer App.">
<meta property="og:image" content="https://kp-front.ch/shots/lage.jpg">
<meta name="twitter:card" content="summary_large_image">
"""


def with_demo_og(html: str, public_url: str = "") -> str:
    """index.html with the demo's Open Graph tags inserted before </head> (unchanged if absent).
    Only meta tags go in, so the CSP's inline-script hashes (app/csp.py) still match."""
    tags = _DEMO_OG + (f'<meta property="og:url" content="{public_url.rstrip("/")}/">\n' if public_url else "")
    head, sep, tail = html.partition("</head>")
    return head + tags + sep + tail if sep else html


def _read_text(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


def spa_index_path() -> str:
    """Absolute path of the served index.html — also the CSP's hash source (app/csp.py)."""
    return os.path.abspath(os.path.join(os.path.dirname(__file__), "..", settings.spa_dir, "index.html"))


def mount_spa(app: FastAPI) -> None:
    # Python 3.12 without /etc/mime.types (the image) knows no `.woff2`: it went out as
    # application/octet-stream and was gzipped for nothing. `font/woff2` is in ALREADY_COMPRESSED.
    mimetypes.add_type("font/woff2", ".woff2")
    index = spa_index_path()
    spa_dir = os.path.dirname(index)
    if not os.path.isfile(index):
        logger.info("SPA build not found at %s — API runs standalone (Vite serves the SPA in dev).", spa_dir)
        return

    assets_dir = os.path.join(spa_dir, "assets")
    if os.path.isdir(assets_dir):
        app.mount("/assets", ImmutableStaticFiles(directory=assets_dir), name="assets")

    running = build_id(Path(spa_dir))
    revalidated = {name: os.path.join(spa_dir, name) for name in _NO_CACHE_FILES}

    @app.get("/{full_path:path}", response_model=None, include_in_schema=False)
    async def spa_fallback(request: Request, full_path: str) -> Response:
        # Never swallow API routes.
        if full_path.startswith("api/"):
            return JSONResponse({"detail": "Not Found"}, status_code=404)
        # In here, not as a route of its own: a phone on an Einsatz-Link updates its app too, and this
        # route is the one its session may read (auth/incident_link).
        if full_path.startswith("app-patch/"):
            takes_gzip = "gzip" in _accepted_codings(", ".join(request.headers.getlist("accept-encoding")))
            return await patch_response(full_path.removeprefix("app-patch/"), Path(spa_dir), takes_gzip=takes_gzip)
        built = revalidated.get(full_path)
        if built is not None and os.path.isfile(built):
            answer = await asyncio.to_thread(_revalidated, request, built)
            if full_path == "index.html":
                answer.headers[BUILD_HEADER] = running
            return answer
        # Serve a real file if it exists (favicon, plans, leitungskataster, …), but only
        # if it resolves to within spa_dir — never let "../" escape the build directory.
        candidate = os.path.abspath(os.path.join(spa_dir, full_path))
        if full_path and (candidate == spa_dir or candidate.startswith(spa_dir + os.sep)) and os.path.isfile(candidate):
            cache_control = _cache_control(os.path.basename(candidate))
            sibling = _precompressed(candidate, request.scope)
            if sibling is not None:
                return _precompressed_response(candidate, sibling, cache_control)
            return FileResponse(candidate, headers={"Cache-Control": cache_control})
        if settings.is_public_demo:
            html = await asyncio.to_thread(_read_text, index)
            return HTMLResponse(with_demo_og(html, settings.public_url), headers={"Cache-Control": "no-cache"})
        return FileResponse(index, headers={"Cache-Control": "no-cache"})

    logger.info("Serving SPA from %s", spa_dir)
