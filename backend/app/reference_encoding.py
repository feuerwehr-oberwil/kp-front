"""How the station's large text answers go out: compressed once, kept, and sent again as they are.

The gzip middleware compressed a 9 MB Leitungen layer anew for every device that asked. Here an
answer is made and compressed once per process and kept (`EncodedCache`), and a device that takes
brotli – every browser and both apps over HTTPS – gets that:

* first at quality 5, which costs what the gzip did (0.2 s for the largest layer), so nobody waits
  longer than before;
* then, for a whole file in columns (app/compact_reference), at quality 10 behind the first answer:
  12–20 % smaller, and 1–5 s in a worker thread that does not hold the GIL. The next device gets it.
  An Einsatz's cut-outs stay at 5: they are made in the minute of the alarm, when the server has
  better things to do. So does the plain form: only an app that does not know the columns asks for it, and
  its megabytes would take 25 s.

Used by api/reference (stored files, crops) and api/station_reference (outlines). An answer sets its
own ``Content-Encoding``, which the middleware passes untouched. Never stale: the key names the stored
bytes (a replaced file gets a new storage key), so an old answer just ages out.
"""

import asyncio
import gzip
from collections import OrderedDict
from collections.abc import Callable
from typing import Literal, NamedTuple

import anyio
import brotli
from fastapi import Request
from starlette.responses import Response

from .gzip_response import COMPRESS_LEVEL
from .spa import accepted_codings

type Coding = Literal["br", "gzip"]
#: what the answer is (storage key, form, box …), without its coding
type Name = tuple[object, ...]
type _Key = tuple[Name, Coding]

FAST_QUALITY = 5
BEST_QUALITY = 10
#: What the best quality is for: below, it saves a few hundred bytes; above, the columns did not fit
#: and the plain file is here, which would take the core for half a minute.
WORTH_IMPROVING = range(8 * 1024, 8 * 1024 * 1024)


class Encoded(NamedTuple):
    body: bytes
    #: the length before compression: what a client that counts its download divides by
    raw_size: int


class EncodedCache:
    """LRU of finished answers, capped by the bytes it holds. One per process and use."""

    def __init__(self, max_bytes: int) -> None:
        self.max_bytes = max_bytes
        self.size = 0
        self._entries: OrderedDict[_Key, Encoded] = OrderedDict()
        #: One lock per answer being made: at alarm time every device warms the same layers for the
        #: same box at once (`useOfflinePrefetch`), and each making parses megabytes with the GIL held.
        self.locks: dict[_Key, anyio.Lock] = {}
        self._improving: set[asyncio.Task[None]] = set()

    def get(self, key: _Key) -> Encoded | None:
        hit = self._entries.get(key)
        if hit is not None:
            self._entries.move_to_end(key)
        return hit

    def put(self, key: _Key, answer: Encoded) -> None:
        if len(answer.body) > self.max_bytes:
            return  # would only flush every other answer and then itself
        replaced = self._entries.pop(key, None)
        self._entries[key] = answer
        self.size += len(answer.body) - (len(replaced.body) if replaced else 0)
        while self.size > self.max_bytes:
            _, dropped = self._entries.popitem(last=False)
            self.size -= len(dropped.body)

    def clear(self) -> None:
        self._entries.clear()
        self.size = 0

    async def answer(
        self, name: Name, coding: Coding, make: Callable[[], bytes | None], *, improve: bool = False
    ) -> Encoded | None:
        """`make`'s bytes, compressed: made once per (`name`, `coding`) and process. Requests that
        arrive meanwhile wait for it. `make` runs in a worker thread; its None is not kept, and what
        it raises, this raises. `improve`: compress again at the best quality behind this answer."""
        key = (name, coding)
        if (hit := self.get(key)) is not None:
            return hit
        lock = self.locks.setdefault(key, anyio.Lock())
        try:
            async with lock:
                if (hit := self.get(key)) is None:
                    made = await anyio.to_thread.run_sync(_make, make, coding, limiter=_make_slots)
                    if made is None:
                        return None
                    raw, hit = made
                    self.put(key, hit)
                    if improve and coding == "br" and len(raw) in WORTH_IMPROVING:
                        task = asyncio.create_task(self._improve(key, raw))
                        self._improving.add(task)
                        task.add_done_callback(self._improving.discard)
                return hit
        finally:
            # A release hands the lock straight to the next waiter, so it stays locked until the last.
            # A cancelled waiter may resume after a newer lock took this key – leave that one alone.
            if not lock.locked() and self.locks.get(key) is lock:
                del self.locks[key]

    async def _improve(self, key: _Key, raw: bytes) -> None:
        body = await anyio.to_thread.run_sync(_brotli, raw, BEST_QUALITY, limiter=_improve_slot)
        kept = self._entries.get(key)  # not `get`: improving is no use of the answer
        if kept is not None and len(body) < len(kept.body):
            self._entries[key] = Encoded(body, kept.raw_size)
            self.size += len(body) - len(kept.body)


#: After a deploy one map asks for a station's nine layers at once, and each is parsed whole: this many
#: are in memory together, and the server's other work keeps its worker threads.
_make_slots = anyio.CapacityLimiter(2)
#: One answer at a time: the best quality takes a whole core for seconds.
_improve_slot = anyio.CapacityLimiter(1)


def _brotli(raw: bytes, quality: int) -> bytes:
    return brotli.compress(raw, quality=quality)


def _make(make: Callable[[], bytes | None], coding: Coding) -> tuple[bytes, Encoded] | None:
    """Make and compress in one thread hop."""
    raw = make()
    if raw is None:
        return None
    body = _brotli(raw, FAST_QUALITY) if coding == "br" else gzip.compress(raw, COMPRESS_LEVEL, mtime=0)
    return raw, Encoded(body, len(raw))


class Compressed(NamedTuple):
    data: bytes
    coding: Coding | None


#: Not worth a coding below this (the gzip middleware's own minimum, main.py).
_MIN_SIZE = 1024


def compress(raw: bytes, coding: Coding | None) -> Compressed:
    """An answer of its own for each request (nothing kept): at a good quality for 0.1–0.3 MB, which
    is a few milliseconds – in a worker thread."""
    if coding is None or len(raw) < _MIN_SIZE:
        return Compressed(raw, None)
    if coding == "gzip":
        return Compressed(gzip.compress(raw, COMPRESS_LEVEL, mtime=0), coding)
    return Compressed(_brotli(raw, 9), coding)


def coding_for(request: Request) -> Coding | None:
    """The coding to answer in, or None for a client that takes neither."""
    accepted = accepted_codings(", ".join(request.headers.getlist("accept-encoding")))
    return "br" if "br" in accepted else "gzip" if "gzip" in accepted else None


async def encoded_response(
    request: Request, cache: EncodedCache, name: Name, make: Callable[[], bytes | None], *, improve: bool = False
) -> tuple[Response, int] | None:
    """The answer from `cache`, and its uncompressed length; None when `make` had nothing. The caller
    sets its own headers (media type, ETag, caching) on it."""
    coding = coding_for(request)
    # a client without either is rare enough (a health check, a script) to undo the gzip for it
    kept = await cache.answer(name, coding or "gzip", make, improve=improve)
    if kept is None:
        return None
    if coding is None:
        response = Response(await anyio.to_thread.run_sync(gzip.decompress, kept.body))
    else:
        response = Response(kept.body, headers={"Content-Encoding": coding})
    response.headers["Vary"] = "Accept-Encoding"
    return response, kept.raw_size


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Weak comparison (RFC 9110 §13.1.2) against every tag the client lists."""
    opaque = etag.removeprefix("W/")
    return any(tag.strip().removeprefix("W/") == opaque for tag in (if_none_match or "").split(","))
