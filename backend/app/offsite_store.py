"""Nightly encrypted off-site backup: the engine KP Front and KP Rück share by copy.

The caller (``offsite_backup``) says WHAT is backed up and when; this module dumps, encrypts,
uploads and expires. ``offsite_restore`` is the way back.

What lies in the SharePoint folder, per app:

* ``<app>_<stamp>.objects.txt`` – the names of the encrypted files this night needs, and a last line
  that proves the list is whole;
* ``<app>_<stamp>.manifest.age`` – path, size and sha256 of every file, rows of every table;
* ``<app>_<stamp>.dump.age`` – the database. Uploaded last: a set without it is unfinished;
* ``<app>-files/<name>.age`` – each distinct file content once, however many nights need it.

⚠️ The app holds only the PUBLIC ``age`` key, so it cannot read a manifest back. The object list is
therefore plain text (opaque names, no paths). Nothing at all is deleted unless every list that is
still kept is whole, and a file only when none of them names it. The list goes up BEFORE the files, so a clean-up never takes a file of a running or
interrupted night, and the next night finds those files and skips them.
"""

import asyncio
import datetime
import hashlib
import io
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Collection, Iterable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import IO, Any
from urllib.parse import quote, urlencode

import httpx
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

logger = logging.getLogger(__name__)

GRAPH = "https://graph.microsoft.com/v1.0"
LOGIN = "https://login.microsoftonline.com"

#: Every set of the last KEEP_DAYS days, and the first complete one of each month for a year.
KEEP_DAYS = 30
KEEP_MONTHLY_DAYS = 366

#: One part of an upload session (a multiple of 320 KiB); a smaller file goes up in one request.
CHUNK = 10 * 1024 * 1024
#: The most of a file that is in memory at once.
PIECE = 1024 * 1024
#: A run stops here; the next one continues with the files that are still missing.
RUN_LIMIT_SECONDS = 4 * 3600
#: What a run may spend, in total, on waits SharePoint asks for.
WAIT_LIMIT_SECONDS = 1800
MAX_ATTEMPTS = 6
#: While the station is busy only this much is read and uploaded: a day's photos, never the first copy.
BUSY_UPLOAD_LIMIT = 200 * 1024 * 1024

_TRANSIENT = frozenset({429, 500, 502, 503, 504, 509})
#: https://learn.microsoft.com/graph/errors and the sign-in service's own.
_ERROR_CODES = frozenset(
    [
        "accessDenied",
        "activityLimitReached",
        "Authorization_RequestDenied",
        "badRequest",
        "BadRequest",
        "extensionError",
        "fragmentLengthRequired",
        "generalException",
        "InvalidAuthenticationToken",
        "invalidRange",
        "invalidRequest",
        "itemNotFound",
        "lockMismatch",
        "malwareDetected",
        "nameAlreadyExists",
        "notAllowed",
        "notSupported",
        "quotaLimitReached",
        "resourceModified",
        "resyncRequired",
        "serviceNotAvailable",
        "TooManyRequests",
        "unauthenticated",
        "uploadSessionNotFound",
        "invalid_client",
        "invalid_request",
        "invalid_scope",
        "unauthorized_client",
        "temporarily_unavailable",
    ]
)
PARTS = ("dump.age", "manifest.age", "objects.txt")
_OBJECT = re.compile(r"[0-9a-f]{64}\.age")
PUBLIC_KEY = re.compile(r"age1[02-9ac-hj-np-z]{58}")


class BackupError(Exception):
    """A backup or restore that did not complete. Its text never carries a URL or a secret."""


@dataclass(frozen=True)
class Target:
    """The backup folder, by drive and item id: its Entra app may open this one folder only."""

    tenant_id: str
    client_id: str
    client_secret: str
    drive_id: str
    folder_id: str
    recipient: str


@dataclass(frozen=True)
class Dump:
    path: Path
    sha256: str
    tables: dict[str, int]
    #: The files its rows name.
    named: frozenset[str]


@dataclass(frozen=True)
class StoredFile:
    sha256: str
    size: int
    object: str


# --- pg_dump and age ----------------------------------------------------------------------


def libpq_target(database_url: str) -> tuple[str, dict[str, str]]:
    """A libpq URI without the password, plus the environment that carries it (PGPASSWORD).

    Percent encoding throughout, query spaces included: SQLAlchemy's own renderer writes '+' there.
    """
    url = make_url(database_url)
    query = dict(url.query)
    password = query.pop("password", url.password)
    if isinstance(password, tuple):
        password = password[-1]
    environment = os.environ.copy()
    if password is not None:
        environment["PGPASSWORD"] = password
    host = url.host or ""
    if ":" in host:
        host = f"[{host}]"
    authority = f"{quote(url.username, safe='')}@" if url.username is not None else ""
    authority += host + (f":{url.port}" if url.port is not None else "")
    # make_url decodes credentials and query values but leaves the database's percent escapes.
    connection = f"postgresql://{authority}/{quote(url.database or '', safe='%')}"
    if query:
        connection += "?" + urlencode(query, doseq=True, quote_via=quote)
    return connection, environment


def tool(name: str) -> str:
    path = shutil.which(name)
    if path is None:
        raise BackupError(f"{name} is not installed in this image")
    return path


def encrypt(source: IO[bytes], recipient: str, destination: Path) -> str:
    """Encrypt a stream for the public key, a chunk at a time. Returns the sha256 of what was read."""
    if not PUBLIC_KEY.fullmatch(recipient):
        # never repeated here: it could be the private key
        raise BackupError("the age recipient is not a public key (age1…)")
    digest = hashlib.sha256()
    with tempfile.TemporaryFile() as errors:
        # Fixed executable, argv without a shell; the public key is the only setting in it.
        with subprocess.Popen(  # noqa: S603
            [tool("age"), "--encrypt", "--recipient", recipient, "--output", str(destination)],
            stdin=subprocess.PIPE,
            stderr=errors,
        ) as process:
            assert process.stdin is not None  # noqa: S101 - PIPE above
            try:
                while chunk := source.read(PIECE):
                    digest.update(chunk)
                    process.stdin.write(chunk)
                process.stdin.close()
            except BrokenPipeError:
                pass  # age ended early: its exit code and message below say why
            except BaseException:
                process.kill()
                raise
        if process.returncode != 0:
            errors.seek(0)
            raise BackupError(f"age failed: {errors.read(500).decode(errors='replace').strip()}")
    return digest.hexdigest()


def sha256_of(path: Path) -> str:
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def _pg_dump(connection: str, environment: dict[str, str], snapshot: str, recipient: str, destination: Path) -> None:
    """pg_dump straight into age, so no readable copy of the database touches the disk."""
    command = [tool("pg_dump"), "--no-password", "--format=custom", "--lock-wait-timeout=60s"]
    with tempfile.TemporaryFile() as errors:
        with subprocess.Popen(  # noqa: S603
            [*command, f"--snapshot={snapshot}", "--dbname", connection],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=errors,
            env=environment,
        ) as process:
            assert process.stdout is not None  # noqa: S101 - PIPE above
            try:
                encrypt(process.stdout, recipient, destination)
            except BaseException:
                process.kill()
                raise
        if process.returncode != 0:
            errors.seek(0)
            raise BackupError(f"pg_dump failed: {errors.read(500).decode(errors='replace').strip()}")


async def dump_database(
    engine: AsyncEngine,
    recipient: str,
    destination: Path,
    named_files: Callable[[AsyncConnection], Awaitable[set[str]]],
) -> Dump:
    """Dump the database, encrypted. The row count of every table and the files the rows name are
    read in the SAME snapshot, so they describe the dump whatever is written meanwhile."""
    connection, environment = libpq_target(engine.url.render_as_string(hide_password=False))
    async with engine.connect() as db:
        await db.execution_options(isolation_level="REPEATABLE READ")
        snapshot = str((await db.execute(text("SELECT pg_export_snapshot()"))).scalar_one())
        names = (await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"))).scalars().all()
        tables: dict[str, int] = {}
        for name in sorted(names):
            quoted = name.replace('"', '""')
            # The name comes from the catalogue and is quoted; a table cannot be a bind parameter.
            count = await db.execute(text(f'SELECT count(*) FROM public."{quoted}"'))  # noqa: S608
            tables[name] = count.scalar_one()
        named = frozenset(await named_files(db))
        await asyncio.to_thread(_pg_dump, connection, environment, snapshot, recipient, destination)
    return Dump(destination, await asyncio.to_thread(sha256_of, destination), tables, named)


# --- the SharePoint folder ----------------------------------------------------------------


def object_list(names: Iterable[str]) -> bytes:
    """The names, one a line, and the checksum of those lines."""
    lines = "".join(f"{name}\n" for name in sorted(names)).encode()
    return lines + f"sha256 {hashlib.sha256(lines).hexdigest()}\n".encode()


def read_object_list(content: bytes) -> set[str] | None:
    """The names, or None when the list is cut, empty or changed in any way."""
    lines, mark, _ = content.rpartition(b"sha256 ")
    names = set(lines.decode(errors="replace").split())
    whole = bool(mark) and all(map(_OBJECT.fullmatch, names)) and object_list(names) == content
    return names if whole else None


async def _pieces(source: Path, offset: int, size: int) -> AsyncIterator[bytes]:
    """The body of one upload request, read while it is sent. httpx keeps a finished request until
    the garbage collector runs, and with it a body that was given as bytes."""
    with source.open("rb") as file:
        file.seek(offset)
        while size > 0 and (piece := await asyncio.to_thread(file.read, min(size, PIECE))):
            size -= len(piece)
            yield piece


class Folder:
    """The backup folder on Microsoft Graph. One request at a time, never a whole file in memory."""

    def __init__(self, client: httpx.AsyncClient, target: Target) -> None:
        self._client = client
        self._target = target
        self._drive = f"{GRAPH}/drives/{quote(target.drive_id, safe='')}"
        self._token = ""
        self._token_ends = 0.0
        self._patience = float(WAIT_LIMIT_SECONDS)

    async def _authorization(self) -> str:
        if time.monotonic() >= self._token_ends:
            response = await self._request(
                "POST",
                f"{LOGIN}/{quote(self._target.tenant_id, safe='')}/oauth2/v2.0/token",
                signed=False,
                data={
                    "client_id": self._target.client_id,
                    "client_secret": self._target.client_secret,
                    "grant_type": "client_credentials",
                    "scope": "https://graph.microsoft.com/.default",
                },
            )
            body = response.json()
            self._token = body["access_token"]
            self._token_ends = time.monotonic() + max(60, int(body.get("expires_in", 3600)) - 300)
        return f"Bearer {self._token}"

    async def _request(
        self,
        method: str,
        url: str,
        *,
        signed: bool = True,
        accept: Iterable[int] = (),
        body: tuple[Path, int, int] | None = None,
        **options: Any,
    ) -> httpx.Response:
        """One request, asked again after a transient answer or a lost connection. ``body``: a
        file, and the offset and size of what is sent of it.

        A stated ``Retry-After`` is waited out in full or not at all: asking sooner prolongs the
        throttle, so a wait past the run's patience leaves the rest to the next night.
        """
        for attempt in range(1, MAX_ATTEMPTS + 1):
            headers = dict(options.pop("headers", {}))
            if signed:
                headers["Authorization"] = await self._authorization()
            if body:
                options["content"] = _pieces(*body)
                headers["Content-Length"] = str(body[2])
            wait = float(min(2**attempt, 60))
            try:
                response = await self._client.request(method, url, headers=headers, **options)
            except httpx.TransportError as error:
                problem = f"{method} {httpx.URL(url).host}: {type(error).__name__}"
            else:
                if response.is_success or response.status_code in accept:
                    return response
                problem = f"{method} {httpx.URL(url).host} answered {response.status_code}: {_graph_error(response)}"
                if response.status_code not in _TRANSIENT:
                    raise BackupError(problem)
                stated = response.headers.get("retry-after", "")
                wait = float(stated) if stated.isdecimal() else wait
            options["headers"] = {k: v for k, v in headers.items() if k != "Authorization"}
            if attempt == MAX_ATTEMPTS or wait > self._patience:
                break
            self._patience -= wait
            logger.info("Off-site backup: %s – again in %d s", problem, wait)
            await asyncio.sleep(wait)
        raise BackupError(problem)

    async def files(self, folder_id: str | None = None) -> dict[str, str]:
        """Name → item id of every file in the folder (the backup folder itself by default)."""
        found: dict[str, str] = {}
        url = f"{self._item(folder_id)}/children?$select=id,name,file&$top=999"
        while url:
            page = (await self._request("GET", url)).json()
            found.update({item["name"]: item["id"] for item in page["value"] if "file" in item})
            url = page.get("@odata.nextLink", "")
        return found

    async def subfolder(self, name: str) -> str:
        """The id of a folder in the backup folder, created on the first night."""
        by_name = f"{self._item()}:/{quote(name, safe='')}"
        response = await self._request("GET", by_name, accept=(404,))
        if response.status_code == 404:
            body = {"name": name, "folder": {}, "@microsoft.graph.conflictBehavior": "fail"}
            response = await self._request("POST", f"{self._item()}/children", json=body, accept=(409,))
            if response.status_code == 409:  # created, but the answer was lost
                response = await self._request("GET", by_name)
        return str(response.json()["id"])

    async def upload(self, name: str, source: Path, folder_id: str | None = None) -> None:
        """Store one file. It appears under its name only when every byte of it has arrived."""
        size = source.stat().st_size
        item = f"{self._item(folder_id)}:/{quote(name, safe='')}:"
        if size <= CHUNK:
            stored = await self._request("PUT", f"{item}/content", body=(source, 0, size))
        else:
            body = {"item": {"@microsoft.graph.conflictBehavior": "replace"}}
            session = str((await self._request("POST", f"{item}/createUploadSession", json=body)).json()["uploadUrl"])
            stored = await self._upload_parts(session, source, size)
        if stored.json().get("size") != size:
            raise BackupError(f"SharePoint stored {stored.json().get('size')} of {size} bytes")

    async def _upload_parts(self, session: str, source: Path, size: int) -> httpx.Response:
        offset = 0
        while True:
            length = min(CHUNK, size - offset)
            headers = {"Content-Range": f"bytes {offset}-{offset + length - 1}/{size}"}
            # The session's URL is its own permission: a token must not go to that host.
            stored = await self._request(
                "PUT", session, signed=False, body=(source, offset, length), headers=headers, accept=(416,)
            )
            if stored.status_code in (200, 201):
                return stored
            if stored.status_code == 416:  # that part arrived, its answer was lost
                stored = await self._request("GET", session, signed=False)
            following = int(str(stored.json()["nextExpectedRanges"][0]).split("-")[0])
            if following <= offset:
                raise BackupError("the upload session does not advance")
            offset = following

    async def read(self, item_id: str) -> bytes:
        # httpx drops the token when the redirect leads to the storage host.
        response = await self._request("GET", f"{self._item(item_id)}/content", follow_redirects=True)
        return response.content

    async def delete(self, item_id: str) -> None:
        await self._request("DELETE", self._item(item_id), accept=(404,))

    def _item(self, item_id: str | None = None) -> str:
        return f"{self._drive}/items/{quote(item_id or self._target.folder_id, safe='')}"


def _graph_error(response: httpx.Response) -> str:
    """The error code, if it is one Microsoft documents, or the AADSTS number of a refused sign-in.
    Never any other text of the answer: it can repeat the request, and an upload URL is a permission."""
    try:
        body = response.json()
        error = body.get("error")
        code = error.get("code") if isinstance(error, dict) else error
        sign_in = re.search(r"AADSTS\d+", str(body.get("error_description")))
    except (ValueError, AttributeError):
        return "no readable answer"
    known = [code] if isinstance(code, str) and code in _ERROR_CODES else []
    return " ".join([*known, *([sign_in[0]] if sign_in else [])]) or "unknown error"


# --- one night ----------------------------------------------------------------------------


def object_name(recipient: str, sha256: str) -> str:
    """Content-addressed, so a file goes up once and a rewritten one again. The key is part of the
    name: after a key change the old copies do not count, because the new key cannot open them."""
    return hashlib.sha256(f"{recipient}:{sha256}".encode()).hexdigest() + ".age"


def _done_once(index: Path) -> Path:
    return index.with_suffix(".complete")


async def refuse_first_copy_while_busy(index: Path, busy: Callable[[], Awaitable[bool]]) -> None:
    """Call it before anything else. The first copy reads every file; a later night is small."""
    if not _done_once(index).exists() and await busy():
        raise BackupError("the first copy waits for a running Einsatz")


async def describe_files(
    files: Path, index: Path, recipient: str, busy: Callable[[], Awaitable[bool]]
) -> dict[str, StoredFile]:
    """Path → checksum of every file. ``index`` remembers the checksums of unchanged files (same
    size, time and inode), so an ordinary night reads only what is new, and a paused one goes on."""

    def survey() -> tuple[dict[str, list[Any]], dict[str, list[Any]]]:
        try:
            known = json.loads(index.read_text())
        except (OSError, ValueError):
            known = {}
        read, unread = {}, {}
        for path in sorted(p for p in files.rglob("*") if p.is_file()):
            name, status = path.relative_to(files).as_posix(), path.stat()
            mark = [status.st_size, status.st_mtime_ns, status.st_ino]
            if name in known and known[name][:3] == mark:
                read[name] = known[name]
            else:
                unread[name] = mark
        return read, unread

    def remember() -> None:
        partial = index.with_suffix(".part")
        partial.write_text(json.dumps(read))
        partial.replace(index)

    first = not _done_once(index).exists()
    read, unread = await asyncio.to_thread(survey)
    remaining = sum(mark[0] for mark in unread.values())
    try:
        for done, (name, mark) in enumerate(unread.items()):
            if (first or remaining > BUSY_UPLOAD_LIMIT) and await busy():
                raise BackupError(f"paused for a running Einsatz, {len(unread) - done} files are not read yet")
            read[name] = [*mark, await asyncio.to_thread(sha256_of, files / name)]
            remaining -= mark[0]
    finally:
        await asyncio.to_thread(remember)
    return {
        name: StoredFile(sha256, size, object_name(recipient, sha256))
        for name, (size, _, _, sha256) in sorted(read.items())
    }


async def upload_set(
    client: httpx.AsyncClient,
    *,
    app: str,
    target: Target,
    dump: Dump,
    files: Path,
    index: Path,
    work: Path,
    busy: Callable[[], Awaitable[bool]],
) -> dict[str, Any]:
    """Upload one night and expire the old ones. Returns the counts for the status row.

    ``files``: a tree that does not change during the run and was pinned AFTER the dump. A
    file the dump names that is gone at the source is reported and does not stop
    the backup of everything else. An empty storage means a volume that is not mounted: the database
    is saved, nothing expires, and the night is no success.
    """
    started = time.monotonic()
    now = datetime.datetime.now(datetime.UTC)
    prefix = f"{app}_{now:%Y-%m-%dT%H%M%SZ}"
    described = await describe_files(files, index, target.recipient, busy)
    missing = sorted(dump.named - described.keys())
    if missing:
        shown = ", ".join(missing[:20]) + (" …" if len(missing) > 20 else "")
        logger.error("Off-site backup: %d file(s) the database names are not in the storage: %s", len(missing), shown)

    folder = Folder(client, target)
    store = await folder.subfolder(f"{app}-files")
    needed = {file.object: name for name, file in described.items()}

    async def upload_bytes(suffix: str, content: bytes, *, encrypted: bool) -> None:
        path = work / suffix
        if encrypted:
            await asyncio.to_thread(encrypt, io.BytesIO(content), target.recipient, path)
        else:
            path.write_bytes(content)
        await folder.upload(f"{prefix}.{suffix}", path)

    await upload_bytes("objects.txt", object_list(needed), encrypted=False)
    present = await folder.files(store)
    todo = sorted(needed.keys() - present.keys(), key=lambda name: (described[needed[name]].size, name))
    first = not _done_once(index).exists()
    remaining = total = sum(described[needed[name]].size for name in todo)
    for done, name in enumerate(todo):
        if time.monotonic() - started > RUN_LIMIT_SECONDS:
            raise BackupError(f"time limit reached after {done} of {len(todo)} new files; the next run continues")
        if (first or remaining > BUSY_UPLOAD_LIMIT) and await busy():
            raise BackupError(f"paused for a running Einsatz after {done} of {len(todo)} new files")
        file = described[needed[name]]
        encrypted = work / "object.age"
        with (files / needed[name]).open("rb") as source:
            if await asyncio.to_thread(encrypt, source, target.recipient, encrypted) != file.sha256:
                raise BackupError("a stored file changed while it was backed up")
        await folder.upload(name, encrypted, store)
        encrypted.unlink()
        remaining -= file.size

    manifest = {
        "version": 1,
        "app": app,
        "created": now.isoformat(timespec="seconds"),
        "dump": {"sha256": dump.sha256, "tables": dump.tables},
        "files": {name: asdict(file) for name, file in described.items()},
        "missing": missing,
    }
    await upload_bytes("manifest.age", json.dumps(manifest).encode(), encrypted=True)
    await folder.upload(f"{prefix}.dump.age", dump.path)
    if missing and not described:
        raise BackupError("only the database was saved, the storage is empty – is the volume mounted?")
    _done_once(index).touch()
    cleanup_error = None
    try:
        await expire(folder, app, store, now.date())
    except BackupError as error:  # tonight's copy is complete; the next run cleans up
        logger.error("Off-site backup: the clean-up failed: %s", error)
        cleanup_error = str(error)[:400]
    return {
        "set": prefix,
        "files": len(described),
        "bytes": sum(file.size for file in described.values()),
        "uploadedFiles": len(todo),
        "uploadedBytes": total,
        "missingFiles": len(missing),
        "cleanupError": cleanup_error,
    }


# --- retention ------------------------------------------------------------------------------


def backup_sets(app: str, names: Iterable[str]) -> dict[str, set[str]]:
    """Set name → the parts of it that are there. Any other file in the folder is not ours."""
    pattern = re.compile(rf"({re.escape(app)}_\d{{4}}-\d\d-\d\dT\d{{6}}Z)\.({'|'.join(map(re.escape, PARTS))})")
    sets: dict[str, set[str]] = {}
    for name in names:
        if match := pattern.fullmatch(name):
            sets.setdefault(match[1], set()).add(match[2])
    return sets


def expired_sets(sets: dict[str, set[str]], today: datetime.date, empty: Collection[str] = ()) -> list[str]:
    """The sets KEEP_DAYS and KEEP_MONTHLY_DAYS no longer cover. An unfinished set never counts as
    the one of its month; one without files (``empty``) only when the month has no other."""
    months: dict[str, str] = {}
    for name in sorted(sets, key=lambda name: (name in empty, name)):
        if sets[name] == set(PARTS):
            months.setdefault(name.rsplit("_", 1)[1][:7], name)
    result = []
    for name in sorted(sets):
        date = datetime.date.fromisoformat(name.rsplit("_", 1)[1][:10])
        if (today - date).days > (KEEP_MONTHLY_DAYS if name in months.values() else KEEP_DAYS):
            result.append(name)
    return result


async def expire(folder: Folder, app: str, store: str, today: datetime.date) -> None:
    """Delete expired sets, then the files no remaining set names. Every list is read before the
    first deletion, and the kept ones must be whole."""
    items = await folder.files()
    sets = backup_sets(app, items)
    lists: dict[str, set[str] | None] = {}
    for name in sets:
        if (today - datetime.date.fromisoformat(name.rsplit("_", 1)[1][:10])).days > KEEP_MONTHLY_DAYS:
            lists[name] = set()  # it goes in any case, so its list may be broken
            continue
        item = items.get(f"{name}.objects.txt")
        lists[name] = read_object_list(await folder.read(item)) if item else None
    expired = expired_sets(sets, today, [name for name, names in lists.items() if names == set()])
    needed: set[str] = set()
    for name in sorted(sets.keys() - set(expired)):
        names = lists[name]
        if names is None:
            raise BackupError(f"nothing is deleted, the object list of {name} is not whole")
        needed |= names
    for name in expired:
        # The list last: a set without one would keep everything from being deleted.
        for part in PARTS:
            if part in sets[name]:
                await folder.delete(items[f"{name}.{part}"])
        logger.info("Off-site backup: expired set %s deleted", name)
    for name, item_id in (await folder.files(store)).items():
        if _OBJECT.fullmatch(name) and name not in needed:
            await folder.delete(item_id)
