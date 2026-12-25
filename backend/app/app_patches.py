"""An app update as a patch: a device gets what changed in the app files, not the files again.

One changed line gives its chunk a new content hash, every chunk that imports it gets a new one
too, and the minifier hands out other short names. So a deploy cost every device ~1 MB, although
the builds were almost the same text (measured over ten merges: 9.7 MB of whole
files, 0.5 MB as patches).

* `keep_running_build` (main · lifespan) keeps the installed app files of the last `KEEP_BUILDS` builds
  this server sent, under `app-files/` of the storage volume (~3 MB gzipped, ~1 MB more per build).
  They are DERIVED: `app.backup` skips them, and an empty folder only means whole files once more.
* An installing service worker asks `GET /app-patch/<the build it has>` (public/sw-app-patch.js).
  The patch is made on the first request for that pair (1–3 s in a thread) and kept.
* No patch (404) for an unknown build. The device then loads whole files, as every device did
  before, and it does the same for each file that the patch leaves out or that it cannot rebuild.

A build's id is the MD5 of its index.html: the revision Workbox writes into the precache, so a
device knows it without asking. index.html itself is never patched – its answer carries the CSP
that fits its inline script.

The body, gzipped: one JSON line, then four sections, each the files' parts one after the other:

1. steps    – varint triples: copy n bytes of the old file, append n new bytes, move in the old file
2. gaps     – varints: how many bytes of the new file lie between two changed bytes in the copies
3. changed  – those bytes
4. appended – the new bytes of the steps
"""

import asyncio
import bz2
import gzip
import hashlib
import json
import logging
import re
import shutil
from pathlib import Path

import anyio
import bsdiff4
import numpy as np
from fastapi.responses import JSONResponse
from starlette.responses import Response

from . import storage

logger = logging.getLogger(__name__)

#: On a day with a dozen deploys a tablet in the cupboard is this far behind; older loads it whole.
KEEP_BUILDS = 20
#: The volume holds the Einsätze first: with less than this free, no build is kept.
RESERVE_BYTES = 500 * 1024 * 1024
#: public/sw-app-patch.js reads nothing else: a server without this route answers with index.html.
MEDIA_TYPE = "application/vnd.kp-front.app-patch"

_INDEX = "app-files/builds.json"
#: Two devices with the same old build must not compute the same patch twice, and one that asks right
#: after the start waits until the new build is kept.
_working = asyncio.Lock()
#: Builds whose patch failed (a full volume, a lost file): no second try before the next start, or each
#: device that asks costs the 1–3 s again.
_failed: set[str] = set()

#: Which build an answer belongs to: on index.html and on a patch, compared by public/sw-app-patch.js.
BUILD_HEADER = "X-App-Build"


def build_id(spa_dir: Path) -> str:
    return hashlib.md5((spa_dir / "index.html").read_bytes(), usedforsecurity=False).hexdigest()


def _installed(spa_dir: Path) -> list[str]:
    """The `/assets` files of the build's precache list (sw.js): their names carry a content hash."""
    return re.findall(r'\burl:"assets/([^"]+)"', (spa_dir / "sw.js").read_text(encoding="utf-8"))


def _builds() -> dict[str, list[str]]:
    """The kept builds, newest first: id → its files. Empty when there is no readable index."""
    try:
        return json.loads(storage.get_bytes(_INDEX))
    except (OSError, ValueError):
        return {}


def _file_key(name: str) -> str:
    return f"app-files/files/{name}.gz"


def _patch_key(build: str, current: str) -> str:
    """Both ends in the name: a server that is about to stop may still write one after the new one's start."""
    return f"app-files/patches/{build}-{current}.gz"


def _free_bytes() -> int:
    """Free space on the storage volume (a fresh one has no `app-files/` yet)."""
    folder = Path(storage.local_path(_INDEX)).parent
    while not folder.exists():
        folder = folder.parent
    return shutil.disk_usage(folder).free


def remember_build(spa_dir: Path) -> None:
    """Keep the running build for the patches of later ones, and drop what is past `KEEP_BUILDS`.
    The index is written before a file goes and after it came, so it never names a missing one."""
    current, names = build_id(spa_dir), _installed(spa_dir)
    if next(iter(_builds()), None) == current:
        return
    if (free := _free_bytes()) < RESERVE_BYTES:
        logger.warning(
            "Only %d MB free – this build's app files are not kept, the next update loads whole files", free >> 20
        )
        return
    with storage.app_files_guard():
        for name in names:
            if not storage.exists(_file_key(name)):
                data = gzip.compress((spa_dir / "assets" / name).read_bytes(), 6, mtime=0)
                storage.put_bytes(_file_key(name), data, durable=False)
        older = [(build, files) for build, files in _builds().items() if build != current]
        kept = dict([(current, names), *older[: KEEP_BUILDS - 1]])
        storage.put_bytes(_INDEX, json.dumps(kept).encode(), durable=False)
        # Every patch made so far leads to the build that was current until now. By the folders' own lists,
        # so what an interrupted start left behind goes as well. ⚠️ Not `storage.delete`: beside a running
        # backup it deletes later, and a build that brings the name back would lose its file. No backup
        # reads this folder (app/backup).
        used = {_file_key(name) for files in kept.values() for name in files}
        for folder in ("app-files/patches", "app-files/files"):
            for path in Path(storage.local_path(folder)).glob("*.gz"):
                if f"{folder}/{path.name}" not in used:
                    path.unlink(missing_ok=True)


async def keep_running_build(spa_dir: Path) -> None:
    """`remember_build` in a thread, once per start. Without a build (the API alone) nothing happens."""
    if not (spa_dir / "sw.js").is_file():
        return
    try:
        async with _working:
            await anyio.to_thread.run_sync(remember_build, spa_dir)
    except Exception:
        logger.exception("Keeping this build's app files failed – the next update loads whole files")


def _varints(values: np.ndarray) -> bytes:
    """LEB128, for values below 2^35: seven bits per byte, the eighth says that more follow."""
    column = np.arange(5)
    groups = values.astype(np.int64)[:, None] >> (7 * column)
    last = np.maximum(np.count_nonzero(groups, axis=1) - 1, 0)[:, None]
    return ((groups & 0x7F) | np.where(column < last, 0x80, 0)).astype(np.uint8)[column <= last].tobytes()


def _delta(old: bytes, new: bytes) -> tuple[bytes, bytes, bytes, bytes]:
    """The four parts (module docstring) that make `new` out of `old`."""
    # The published BSDIFF40 format: magic, three lengths, then a bz2 block of int64 triples
    # (sign and magnitude), one of byte differences and one of new bytes.
    patch = bsdiff4.diff(old, new)
    steps_end = 32 + int.from_bytes(patch[8:16], "little")
    differences_end = steps_end + int.from_bytes(patch[16:24], "little")
    raw = np.frombuffer(bz2.decompress(patch[32:steps_end]), "<u8").reshape(-1, 3)
    back = (raw >> np.uint64(63)).astype(np.int64)
    triples = (raw & np.uint64((1 << 63) - 1)).astype(np.int64)
    copies, appends = triples[:, 0], triples[:, 1]
    # zigzag (0 → 0, -1 → 1, 1 → 2, -2 → 3): a move back in the old file stays a short varint
    steps = np.column_stack([copies, appends, triples[:, 2] * 2 - back[:, 2]])

    # A difference is counted along the copies alone; the device wants its place in the new file.
    changed = np.flatnonzero(np.frombuffer(bz2.decompress(patch[steps_end:differences_end]), np.uint8))
    copy_starts = np.cumsum(copies) - copies
    step = np.searchsorted(copy_starts, changed, side="right") - 1
    places = changed - copy_starts[step] + (np.cumsum(copies + appends) - copies - appends)[step]
    return (
        _varints(steps.reshape(-1)),
        _varints(np.diff(places, prepend=-1) - 1),
        np.frombuffer(new, np.uint8)[places].tobytes(),
        bz2.decompress(patch[differences_end:]),
    )


def _stem(name: str) -> str:
    """`App-E76sgxTp.js` → `App.js`: what stays of a name from build to build."""
    return re.sub(r"-[\w-]{8}(\.\w+)$", r"\1", name)


def make_patch(old: dict[str, bytes], new: dict[str, bytes]) -> bytes:
    """The patch body (module docstring, not gzipped) for the files of `new` that `old` lacks."""
    files, sections = [], [bytearray() for _ in range(4)]
    for name, data in new.items():
        bases = [base for base in old if _stem(base) == _stem(name)]
        if name in old or not bases:
            continue
        # several chunks share a name (one `help` per language): the nearest size is the same one
        base = min(bases, key=lambda b: abs(len(old[b]) - len(data)))
        parts = _delta(old[base], data)
        # a rewritten file: whole and in brotli it is about a quarter of its size
        if sum(map(len, parts)) > len(data) // 4:
            continue
        for section, part in zip(sections, parts, strict=True):
            section += part
        files.append(
            {
                "name": name,
                "from": base,
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
                "parts": [len(part) for part in parts],
            }
        )
    return b"".join([json.dumps({"files": files}, separators=(",", ":")).encode(), b"\n", *sections])


def _patch_from(build: str, spa_dir: Path) -> bytes | None:
    """The patch from `build` to the running build, gzipped, or None when there is none. The bytes, not the
    file: a second server on the volume may delete the file before the answer is sent."""
    builds, current = _builds(), build_id(spa_dir)
    if build not in builds or build == current or current not in builds:
        return None
    key = _patch_key(build, current)
    if storage.exists(key):
        return storage.get_bytes(key)
    if _free_bytes() < RESERVE_BYTES:
        return None
    fresh = [name for name in builds[current] if name not in builds[build]]
    stems = {_stem(name) for name in fresh}
    old = {name: gzip.decompress(storage.get_bytes(_file_key(name))) for name in builds[build] if _stem(name) in stems}
    new = {name: (spa_dir / "assets" / name).read_bytes() for name in fresh}
    patch = gzip.compress(make_patch(old, new), 9, mtime=0)
    storage.put_bytes(key, patch, durable=False)
    return patch


async def patch_response(build: str, spa_dir: Path, *, takes_gzip: bool) -> Response:
    """The answer to `GET /app-patch/<build>` (app/spa.py)."""
    patch = None
    if takes_gzip:
        async with _working:
            if build not in _failed:
                try:
                    patch = await anyio.to_thread.run_sync(_patch_from, build, spa_dir)
                except Exception:
                    _failed.add(build)
                    logger.exception("No app patch from build %r – the device loads whole files", build[:40])
    if patch is None:
        return JSONResponse({"detail": "Not Found"}, status_code=404, headers={"Cache-Control": "no-store"})
    return Response(
        patch,
        media_type=MEDIA_TYPE,
        headers={"Content-Encoding": "gzip", "Cache-Control": "no-store", BUILD_HEADER: build_id(spa_dir)},
    )
