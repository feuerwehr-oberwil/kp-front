"""The original of an offline Einsatz, filed as a Beilage of the Einsatz it belongs to.

A tablet opened an Einsatz offline, and the server holds it because a running Einsatz may be the
same event (app/incident_duplicates). When the KP confirms that it is, `POST
/incidents/{incident_id}/offline-attachment` files the tablet's whole original with that Einsatz
(field test 21.12.2026, owner pick A «Original als Beilage sichern»):

- a ZIP with the original JSON and every media file, and a readable PDF of it (app/offline_pdf),
  as two ordinary `Media` rows of kind «file»;
- ONE system Verlauf row that links both.

⚠️ Nothing merges. The route creates no second Einsatz, starts no timer and never writes the
target's workspace. No device can patch the row: its id starts with `sys`.

One id is an Einsatz or a Beilage, never both. The ZIP's `Media.id` is the offline Einsatz's own
id, and this route and the publish (api/incidents · create_incident) take the create lock of
that id. `Media.upload_id` of the ZIP holds the receipt digest of the original.

The tablet can edit the original again after a stale match or a confirmed refusal.
Check for a concurrent receipt before either answer. A missing reply or a failed sign-in proves nothing.
"""

import hashlib
import json
import logging
import os
import tempfile
import uuid
import zipfile
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any, Literal, NamedTuple

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import FormData, UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException

from .. import audit, image_safety, offline_pdf, storage
from ..alarms import lock_alarm_identity
from ..auth.dependencies import CurrentEditor
from ..database import get_db
from ..geocode import geocode
from ..incident_duplicates import already_filed, filed_original, match_views, open_matches
from ..models import Incident, Media
from ..report.schema import KrokiIn
from ..schemas import IncidentCreate, _storable
from . import media
from .journal import append_rows

router = APIRouter(prefix="/incidents", tags=["incidents"])
logger = logging.getLogger(__name__)

#: `{code}` of the refusal for a target that is no longer a match: closed, moved, or outside the
#: time window. The answer names every current match (`matches`), like the hold of a publish.
STALE_MATCH_CODE = "stale_match"

#: `{code}` of the refusal for an offline Einsatz that is published as its own Einsatz already.
OFFLINE_PUBLISHED_CODE = "offline_published"

#: The `payload` field: the workspace at its JSON cap (config · max_json_body_mb) and as much
#: again for the Verlauf, the audit events and the display rows. A module constant, so a test
#: can shrink it.
MAX_PAYLOAD_BYTES = 16 * 1024 * 1024

#: The device's record. The digest and the ZIP hold these keys and nothing else: `lines` and
#: `kroki` are what the device DISPLAYED, they only feed the PDF.
ORIGINAL_KEYS = ("source", "owner", "started_at", "workspace", "journal", "audit", "media")

_CHUNK = 1024 * 1024


class _MediaItem(BaseModel):
    """One file of the device's upload queue, as the queue describes it."""

    rowId: str  # noqa: N815 – the device's camelCase field
    kind: Literal["photo", "audio", "file"]
    filename: str
    createdAt: str  # noqa: N815


class _DisplayRow(BaseModel):
    """One Verlauf row as the device showed it."""

    id: str
    at: str
    text: str


class OfflineOriginal(BaseModel):
    """The `payload` field of the request. Unknown keys pass: the ZIP keeps the JSON as it came."""

    source: IncidentCreate
    owner: uuid.UUID
    started_at: datetime
    workspace: dict[str, Any] | None = None
    journal: list[dict[str, Any]]
    audit: dict[str, Any] | None = None
    media: list[_MediaItem]
    lines: list[_DisplayRow]
    kroki: KrokiIn | None = None

    @field_validator("source", mode="before")
    @classmethod
    def _storable_source(cls, v: Any) -> Any:
        """Its title goes into the Verlauf, so it loses what the database cannot store."""
        return _storable(v)


class OfflineAttachmentOut(BaseModel):
    """The acknowledgement: the offline Einsatz and the Einsatz that holds its Beilage."""

    source_id: uuid.UUID
    incident_id: uuid.UUID


class _File(NamedTuple):
    """One checked media file: its bytes, its type and its numeric name in the ZIP."""

    name: str
    content_type: str
    data: bytes


def _refuse_constant(name: str) -> None:
    raise ValueError(f"{name} ist kein JSON")


def _decode(text: str) -> tuple[dict[str, Any], OfflineOriginal]:
    """Parse and validate the `payload` field. Blocking (megabytes of JSON): run it in a worker
    thread. The first value is the JSON as it came – what the ZIP and the PDF get."""
    raw = json.loads(text, parse_constant=_refuse_constant)
    return raw, OfflineOriginal.model_validate(raw)


async def _parse_form(request: Request) -> FormData:
    """The multipart body. FastAPI's `Form()` keeps Starlette's limit of 1 MiB per field, and a
    busy Tafel alone is larger, so this route reads the form itself: one field, `payload`."""
    try:
        return await request.form(max_fields=1, max_part_size=MAX_PAYLOAD_BYTES)
    except StarletteHTTPException as exc:
        # Starlette answers every unreadable multipart with one 400 and an English sentence.
        if "maximum size" in str(exc.detail):
            raise HTTPException(
                status_code=413,
                detail=f"Originaldaten zu gross (Maximum {MAX_PAYLOAD_BYTES // (1024 * 1024)} MB)",
            ) from exc
        raise HTTPException(status_code=400, detail="Anfrage ist kein lesbares Formular") from exc


async def _read_original(form: FormData) -> tuple[dict[str, Any], OfflineOriginal, list[UploadFile]]:
    """Identify the original and its owner before checking the files."""
    text = form.get("payload")
    uploads = [part for part in form.getlist("files") if isinstance(part, UploadFile)]
    if not isinstance(text, str) or len(uploads) != len(form.getlist("files")):
        raise HTTPException(status_code=422, detail="Erwartet: Feld «payload» (JSON) und Dateien «files»")
    try:
        raw, original = await anyio.to_thread.run_sync(_decode, text)
    except ValidationError as exc:
        # the app's own 422, without the submitted values (main · validation_exception_handler)
        raise RequestValidationError(exc.errors(include_url=False)) from exc
    except (ValueError, RecursionError) as exc:
        raise HTTPException(status_code=422, detail="payload ist kein gültiges JSON") from exc
    return raw, original, uploads


async def _read_files(original: OfflineOriginal, uploads: list[UploadFile]) -> list[_File]:
    """Require one complete file per media entry, in order, within the upload limits."""
    if len(uploads) != len(original.media):
        raise HTTPException(
            status_code=422,
            detail=f"Dateien unvollständig: {len(original.media)} erwartet, {len(uploads)} erhalten",
        )
    if sum(upload.size or 0 for upload in uploads) > media.MAX_UPLOAD_BYTES:
        raise _too_large()
    files: list[_File] = []
    for number, (upload, item) in enumerate(zip(uploads, original.media, strict=True), 1):
        data = await upload.read()
        if not data:
            raise HTTPException(status_code=422, detail=f"Datei {number} ist leer")
        content_type = media.declared_type(upload.content_type)
        # ⚠️ The name in the ZIP is the number, never the device's filename: no path can leave it.
        files.append(
            _File(f"dateien/{number:03d}{media.stored_extension(item.kind, content_type, data)}", content_type, data)
        )
    return files


def _check_photos(original: OfflineOriginal, files: list[_File]) -> None:
    """Reject unreadable headers and oversized photos before the PDF renderer opens them."""
    for item, file in zip(original.media, files, strict=True):
        if item.kind != "photo":
            continue
        head = image_safety.header(file.data)
        if head is None:
            raise HTTPException(status_code=415, detail="Foto nicht lesbar")
        fmt, width, height = head
        if width * height > image_safety.pixel_limit(fmt, file.data):
            raise HTTPException(status_code=413, detail="Bild zu gross (zu viele Pixel)")


def _too_large() -> HTTPException:
    return HTTPException(
        status_code=413,
        detail=f"Beilage zu gross (Maximum {media.MAX_UPLOAD_BYTES // (1024 * 1024)} MB)",
    )


def _receipt(raw: dict[str, Any], files: list[_File]) -> tuple[str, list[str]]:
    """The digest that makes two requests the same original, and each file's SHA-256.

    Over the device's record (`ORIGINAL_KEYS`) and the file contents, in canonical JSON. Not over
    `lines` and `kroki`: a retry may render them again. Blocking: run it in a worker thread.

    ⚠️ The digest is stored. A change to how it is computed refuses every retry that crosses the
    deploy as «another original».
    """
    hashes = [hashlib.sha256(file.data).hexdigest() for file in files]
    record = {key: raw.get(key) for key in ORIGINAL_KEYS} | {"files": hashes}
    encoded = json.dumps(record, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode()).hexdigest(), hashes


def _json_bytes(document: object) -> bytes:
    """Readable JSON for the ZIP. JSON may escape a lone surrogate, which has no UTF-8 form: it
    goes back in as the escape it came as."""
    return json.dumps(document, ensure_ascii=False, indent=2).encode("utf-8", "backslashreplace")


def _write_zip(path: str, raw: dict[str, Any], files: list[_File], manifest: dict[str, Any]) -> None:
    """Write the ZIP: `original.json`, the files under their numbers, and `manifest.json`, which
    ties each number to its `media` entry. Sync on purpose: run it in a worker thread."""
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as archive:  # media is already compressed
        original = {key: raw.get(key) for key in ORIGINAL_KEYS}
        archive.writestr("original.json", _json_bytes(original), compress_type=zipfile.ZIP_DEFLATED)
        for file in files:
            archive.writestr(file.name, file.data)
        archive.writestr("manifest.json", _json_bytes(manifest), compress_type=zipfile.ZIP_DEFLATED)


async def _chunks(path: str) -> AsyncIterator[bytes]:
    async with await anyio.open_file(path, "rb") as fh:
        while chunk := await fh.read(_CHUNK):
            yield chunk


async def _store_zip(key: str, raw: dict[str, Any], files: list[_File], manifest: dict[str, Any]) -> None:
    """Build the ZIP beside the request and stream it into storage, so the files are held in
    memory once. Over the cap of a stored file → 413."""
    fd, path = tempfile.mkstemp(suffix=".zip")
    os.close(fd)
    try:
        await anyio.to_thread.run_sync(_write_zip, path, raw, files, manifest)
        await storage.put_astream(key, _chunks(path), max_bytes=media.MAX_UPLOAD_BYTES)
    except storage.TooLargeError:
        raise _too_large() from None
    finally:
        os.unlink(path)


async def _held_answer(
    db: AsyncSession, source_id: uuid.UUID, incident_id: uuid.UUID, user_id: uuid.UUID, digest: str | None
) -> OfflineAttachmentOut | None:
    """The answer for an offline Einsatz the server holds already, or None when it holds none.

    The same original from the same editor for the same Einsatz gets the first answer again.
    Everything else is refused: a Beilage of another Einsatz, of another editor or with other
    contents, and an Einsatz published as its own.
    """
    filed = await filed_original(db, source_id)
    if filed is not None:
        if digest and filed.incident_id == incident_id and filed.created_by == user_id and filed.upload_id == digest:
            return OfflineAttachmentOut(source_id=source_id, incident_id=incident_id)
        raise already_filed(filed)
    published = (await db.execute(select(Incident.id).where(Incident.id == source_id))).scalar_one_or_none()
    if published is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": OFFLINE_PUBLISHED_CODE,
                "message": "Das Original ist bereits ein eigener Einsatz",
                "incident_id": str(source_id),
            },
        )
    return None


async def _checked_refusal(
    db: AsyncSession,
    source_id: uuid.UUID,
    incident_id: uuid.UUID,
    user_id: uuid.UUID,
    digest: str | None,
    error: HTTPException,
) -> OfflineAttachmentOut:
    """A retry can fail after another request filed the original. Only a matching receipt retires the device copy."""
    await lock_alarm_identity(db, "manual-create", str(source_id))
    if answer := await _held_answer(db, source_id, incident_id, user_id, digest):
        return answer
    raise HTTPException(
        status_code=error.status_code,
        detail={
            "code": "offline_not_filed",
            "message": error.detail,
            "source_id": str(source_id),
            "incident_id": str(incident_id),
        },
    ) from error


async def _require_match(
    db: AsyncSession,
    incident_id: uuid.UUID,
    source: IncidentCreate,
    started_at: datetime,
    place: tuple[float | None, float | None],
    *,
    lock: bool = False,
) -> None:
    """The target must still be a match of the offline Einsatz: running, same class, same place
    and time – the question the publish asks (incident_duplicates · open_matches). `lock` takes
    the incident row first, so a close cannot commit between this check and the Verlauf row."""
    if lock:
        await db.execute(select(Incident.id).where(Incident.id == incident_id).with_for_update())
    matches = await open_matches(
        db,
        own_id=source.id,
        is_exercise=source.is_exercise,
        started_at=started_at,
        address=source.address,
        lat=place[0],
        lng=place[1],
    )
    if all(match.id != incident_id for match in matches):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": STALE_MATCH_CODE,
                "message": "Der Einsatz passt nicht mehr – Zuordnung erneut prüfen",
                "matches": match_views(matches),
            },
        )


@router.post(
    "/{incident_id}/offline-attachment",
    response_model=OfflineAttachmentOut,
    status_code=status.HTTP_201_CREATED,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "multipart/form-data": {
                    "schema": {
                        "type": "object",
                        "required": ["payload"],
                        "properties": {
                            "payload": {
                                "type": "string",
                                "description": (
                                    "JSON: {source: IncidentCreate with id, owner, started_at, workspace, "
                                    "journal, audit, media: [{rowId, kind, filename, createdAt, …}], "
                                    "lines: [{id, at, text}], kroki}"
                                ),
                            },
                            "files": {
                                "type": "array",
                                "items": {"type": "string", "format": "binary"},
                                "description": "One file per `media` entry, in that order.",
                            },
                        },
                    }
                }
            },
        }
    },
)
async def attach_offline_original(
    incident_id: uuid.UUID,
    request: Request,
    user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
) -> OfflineAttachmentOut:
    """File the original of an offline Einsatz as a Beilage of this Einsatz.

    The Einsatz gets one system Verlauf row that links a PDF and a ZIP of the original. Nothing
    else changes. The same original again gets the same answer and no second Beilage.

    Refusals: 403 another editor's original · 409 `stale_match` (the target closed, disappeared
    or no longer matches, and `matches` names the current ones) · 409
    `offline_attached` / `offline_published` (the original is filed or published already;
    `incident_id` names where) · 413 too large · 415 a file type no upload may have · 422
    incomplete or invalid. Only `offline_not_filed` with both ids or `stale_match` releases an unanswered upload for editing.
    """
    # This route reads the body itself, after the sign-in check opened a transaction. An upload
    # over a field uplink takes minutes: end the transaction, so it holds no pooled connection.
    await db.commit()
    form = await _parse_form(request)
    try:
        raw, original, uploads = await _read_original(form)
        source = original.source
        # Other tabs share the session cookie. The original belongs to the editor who opened it.
        if original.owner != user.id:
            raise HTTPException(status_code=403, detail="Eine andere Person ist angemeldet.")
        if source.id is None:
            raise HTTPException(status_code=422, detail="source.id fehlt")
        if (source.lat is None) != (source.lng is None):
            raise HTTPException(status_code=422, detail="lat und lng müssen beide oder keine gesetzt sein")
        try:
            files = await _read_files(original, uploads)
        except HTTPException as exc:
            return await _checked_refusal(db, source.id, incident_id, user.id, None, exc)
    finally:
        await form.close()

    digest, hashes = await anyio.to_thread.run_sync(_receipt, raw, files)
    if (answer := await _held_answer(db, source.id, incident_id, user.id, digest)) is not None:
        return answer
    # The publish geocodes an address without a coordinate before it matches, so this does too.
    place = (source.lat, source.lng)
    if source.lat is None and source.address:
        place = await geocode(source.address) or place
    started_at = source.started_at or original.started_at
    try:
        await _require_match(db, incident_id, source, started_at, place)
    except HTTPException:
        # A twin can file the original and the KP can close the target during geocoding.
        # Returning stale_match then would let the tablet edit an already filed original.
        await lock_alarm_identity(db, "manual-create", str(source.id))
        if (answer := await _held_answer(db, source.id, incident_id, user.id, digest)) is not None:
            return answer
        raise

    # Release the connection while the PDF fetches tiles and the ZIP streams to storage.
    await db.commit()
    try:
        await anyio.to_thread.run_sync(_check_photos, original, files)
        pdf = await anyio.to_thread.run_sync(offline_pdf.render_offline_pdf, raw, [file.data for file in files])
    except HTTPException as exc:
        return await _checked_refusal(db, source.id, incident_id, user.id, digest, exc)
    except Exception:
        logger.exception("Offline-Beilage %s: das PDF konnte nicht erstellt werden", source.id)
        error = HTTPException(status_code=500, detail="Beilage-PDF konnte nicht erstellt werden.")
        return await _checked_refusal(db, source.id, incident_id, user.id, digest, error)
    now = datetime.now(UTC)
    pdf_id = uuid.uuid4()
    zip_key = storage.new_key(f"media/{incident_id}", ".zip")
    pdf_key = storage.new_key(f"media/{incident_id}", ".pdf")
    # Rollback hooks need a transaction even if the second file fails before the next SQL
    # statement. Starting it here checks out no database connection.
    await db.begin()
    storage.created_in_transaction(db, zip_key)
    storage.created_in_transaction(db, pdf_key)
    manifest = {
        "format": "kp-front/offline-original/1",
        "source_id": str(source.id),
        "incident_id": str(incident_id),
        "owner": str(user.id),
        "filed_at": now.isoformat(),
        "receipt": digest,
        "files": [
            {
                "file": file.name,
                "content_type": file.content_type,
                "bytes": len(file.data),
                "sha256": sha,
                "media": item,
            }
            for file, sha, item in zip(files, hashes, raw["media"], strict=True)
        ],
    }
    try:
        await _store_zip(zip_key, raw, files, manifest)
    except HTTPException as exc:
        return await _checked_refusal(db, source.id, incident_id, user.id, digest, exc)
    await storage.aput_bytes(pdf_key, pdf)

    # The create lock of the offline Einsatz's id: a publish of it, or a twin of this request,
    # either committed before this point or waits for this transaction.
    await lock_alarm_identity(db, "manual-create", str(source.id))
    if (answer := await _held_answer(db, source.id, incident_id, user.id, digest)) is not None:
        # A twin filed the same original meanwhile. This transaction commits nothing, so the
        # rollback hooks never run: give the blobs back here.
        storage.delete(zip_key)
        storage.delete(pdf_key)
        return answer
    await _require_match(db, incident_id, source, started_at, place, lock=True)

    db.add_all(
        [
            Media(
                id=source.id,
                incident_id=incident_id,
                kind="file",
                storage_key=zip_key,
                content_type="application/zip",
                created_by=user.id,
                upload_id=digest,
            ),
            Media(
                id=pdf_id,
                incident_id=incident_id,
                kind="file",
                storage_key=pdf_key,
                content_type="application/pdf",
                created_by=user.id,
            ),
        ]
    )
    await db.flush()
    name = f"Original {source.title[:60].strip()}"
    await append_rows(
        db,
        incident_id,
        [
            {
                "id": f"sysoffline{source.id.hex}",
                "t": "",
                "at": now.isoformat(),
                "icon": "attach",
                "text": (
                    f"Original der offline erfassten Übung «{source.title}» als Beilage gesichert"
                    if source.is_exercise
                    else f"Original des offline erfassten Einsatzes «{source.title}» als Beilage gesichert"
                ),
                "files": [
                    {"url": f"/api/media/{pdf_id}", "name": f"{name}.pdf"},
                    {"url": f"/api/media/{source.id}", "name": f"{name}.zip"},
                ],
            }
        ],
    )
    await audit.append_event(
        db,
        incident_id=incident_id,
        op_type="incident.attach",
        source="status",
        user_id=user.id,
        payload={"source_id": str(source.id), "title": source.title, "request_hash": digest},
    )
    return OfflineAttachmentOut(source_id=source.id, incident_id=incident_id)
