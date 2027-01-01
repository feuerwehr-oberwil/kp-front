"""Crew photos: one small picture per person, beside the name in the Anwesenheit.

Only the Verwaltung (the deployment admin) adds or removes one, and only for an active person; it
goes when the person leaves (models · ``_leaver_keeps_no_photo``). ⚠️ Only signed-in accounts and
the Verwaltung read them: every incident link, the Erfassungs-Poster and the agent keys are refused
(docs/roles-and-access.md). So the pictures have a table and a read of their own – never add one to
``PersonnelOut`` or another roster answer, which links, posters and exports read.
"""

import base64
import hashlib
import io
import uuid
from collections.abc import Iterable
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentAdmin
from ..auth.incident_link import LINK_MODE_HEADER
from ..config import settings
from ..database import get_db
from ..image_safety import upright_thumbnail
from ..models import Personnel, PersonnelPhoto, User
from ..schemas import CrewPhotosOut
from .station_reference import StationReader

router = APIRouter(prefix="/personnel", tags=["personnel"])

#: The stored square's edge: the row draws 44 px, so three device pixels for each.
EDGE = 132
#: The app holds them in memory only, so «Abmelden» leaves none: the browser's cache must hold none either.
_NO_STORE = {"Cache-Control": "private, no-store"}


def _square(data: bytes) -> bytes:
    """The picture as the stored JPEG: upright, cut to a square a little above the middle (where a
    portrait has the face), and without its metadata. Raises for a file that is no picture."""
    im = upright_thumbnail(data, 1600).convert("RGB")
    im = ImageOps.fit(im, (EDGE, EDGE), Image.Resampling.LANCZOS, centering=(0.5, 0.35))
    out = io.BytesIO()
    im.info.clear()  # a comment of the source would be written again
    im.save(out, "JPEG", quality=82, optimize=True)
    return out.getvalue()


def _etag(marks: Iterable[tuple[uuid.UUID, uuid.UUID]]) -> str:
    return '"' + hashlib.sha256("|".join(f"{pid}:{v}" for pid, v in marks).encode()).hexdigest()[:32] + '"'


async def _own_app(request: Request, reader: StationReader) -> User | None:
    """The ordinary app or the Verwaltung, which say so themselves (``LINK_MODE_HEADER`` = "off"). ⚠️ An
    alarm or Rapport link on a signed-in phone says nothing and answers as that account, and the
    poster sends its token beside one: both are pages for others to look at."""
    if request.headers.get(LINK_MODE_HEADER) != "off" or request.headers.get("x-capture-token"):
        raise HTTPException(status_code=403, detail="Fotos zeigt nur die angemeldete App")
    return reader


@router.get("/photos", response_model=CrewPhotosOut)
async def crew_photos(
    request: Request,
    response: Response,
    _reader: Annotated[User | None, Depends(_own_app)],
    db: AsyncSession = Depends(get_db),
) -> CrewPhotosOut | Response:
    """Every photo of the active crew in one answer; 304 while nothing changed since ``If-None-Match``."""
    active = select(Personnel.id).where(Personnel.is_active.is_(True))
    marks = (
        await db.execute(
            select(PersonnelPhoto.personnel_id, PersonnelPhoto.version)
            .where(PersonnelPhoto.personnel_id.in_(active))
            .order_by(PersonnelPhoto.personnel_id)
        )
    ).all()
    etag = _etag((pid, version) for pid, version in marks)
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, **_NO_STORE})
    rows = (
        await db.execute(
            select(PersonnelPhoto.personnel_id, PersonnelPhoto.version, PersonnelPhoto.jpeg)
            .where(PersonnelPhoto.personnel_id.in_(active))
            .order_by(PersonnelPhoto.personnel_id)
        )
    ).all()
    # the tag of THESE rows: one changed since `marks` must not go out under the older tag
    response.headers.update({"ETag": _etag((pid, version) for pid, version, _ in rows), **_NO_STORE})
    return CrewPhotosOut(photos={str(pid): base64.b64encode(jpeg).decode() for pid, _, jpeg in rows})


@router.put("/{person_id}/photo", status_code=204)
async def set_photo(
    person_id: uuid.UUID,
    _admin: CurrentAdmin,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
) -> None:
    """Set or replace a person's photo. The original is not kept."""
    limit = settings.max_upload_mb * 1024 * 1024
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(status_code=413, detail=f"Datei zu gross (max. {settings.max_upload_mb} MB)")
    try:
        jpeg = await run_in_threadpool(_square, data)
    except (OSError, ValueError, SyntaxError, EOFError, Image.DecompressionBombError) as e:
        raise HTTPException(status_code=415, detail="Das Bild ist nicht lesbar oder zu gross") from e
    # locked until the commit: a person deactivated at this moment keeps no photo
    person = await db.scalar(select(Personnel).where(Personnel.id == person_id).with_for_update())
    if person is None:
        raise HTTPException(status_code=404, detail="Person nicht gefunden")
    if not person.is_active:
        raise HTTPException(status_code=409, detail="Nur aktive Personen haben ein Foto")
    photo = await db.get(PersonnelPhoto, person_id) or PersonnelPhoto(personnel_id=person_id)
    photo.jpeg, photo.version = jpeg, uuid.uuid4()
    db.add(photo)


@router.delete("/{person_id}/photo", status_code=204)
async def remove_photo(person_id: uuid.UUID, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> None:
    """Remove a person's photo; none there is the same answer."""
    # the lock of `set_photo`: a replacement on its way comes before or after this, never in between
    await db.scalar(select(Personnel.id).where(Personnel.id == person_id).with_for_update())
    photo = await db.get(PersonnelPhoto, person_id)
    if photo is not None:
        await db.delete(photo)
