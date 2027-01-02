"""Station capture surface (`/api/capture/*`) — the Erfassungs-Poster's backend.

The laminated poster in the Magazin carries one long-lived, admin-rotatable secret. Whoever
scans it can record attendance, material, and notes without a login — the trust model is
possession of the poster inside the fire station, the same as the clipboard it replaces.
Reachable incidents, never an archived one, both counted from the start of the Einsatz: one
without a completed Rapport – the backlog the station still owes paperwork for – for
`alarms.captureOpenDays` (default 14), and one whose Rapport is done for
`alarms.captureWindowHours` (default 12). After that the tablet still has it whole. Deliberately
narrow: list those incidents, read roster, read/save the ATTENDANCE PART of the workspace,
append journal rows, and upload or view a Rapport-Beilage (photo). No create/delete/meta/admin, nothing
when no secret is set (fail-closed). Of the deployment config it reads the parts its form
needs (``GET /config`` · api/config · ``CAPTURE_PARTS``), because the public config no longer
carries them.

The workspace endpoints are key-scoped (`CAPTURE_WORKSPACE_KEYS`). They used to hand out and
overwrite the whole `map_workspace_json` blob, which meant a poster token could read and
rewrite the tactical map — while ALARM-INTEGRATIONS.md promised "attendance/material/
journal/Einsatzende – no map, no admin, no history". The token goes to people outside the
command post, so the narrow reading is the right one and the code now matches the promise:
reads are projected down to the capture keys, and writes are merged over the server's copy
so a capture save cannot drop or alter anything it cannot see.
"""

import mimetypes
import secrets
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Literal

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .. import audit, storage
from .. import personnel as personnel_svc
from ..alarms import get_alarms_config
from ..api.media import (
    _ALLOWED_PHOTO,
    MAX_UPLOAD_BYTES,
    _matches_declared_type,
    refuse_too_many_pixels,
    uploaded_before,
)
from ..api.media import _CHUNK as _MEDIA_CHUNK
from ..auth.capture_limiter import capture_limiter
from ..auth.client_ip import client_ip
from ..auth.dependencies import CurrentAdmin
from ..auth.secret_token import SecretGate
from ..database import get_db
from ..deployment_config import config_row
from ..models import DeploymentConfig, Incident, IncidentEvent, Media, Personnel
from ..schemas import (
    CapturePersonOut,
    IncidentMeta,
    JournalAppendIn,
    JournalEntryOut,
    JournalPage,
    WorkspaceOut,
    WorkspacePut,
)
from ..storable_body import StorableRoute
from .config import CAPTURE_PARTS, pick_parts, stored_document

if TYPE_CHECKING:  # the composer chain is heavy; this file only names the type
    from .report import ReportAssetScope

# The only workspace keys the Erfassungs-Poster may see or change. Everything else in the
# blob — entities, drawings, board, building, planScale, timeline, trupps, shifts, bands,
# cameraViews, checklists, layerState, settings — is the tactical picture and stays with the
# logged-in editors.
#
# Derived from what src/capture/CaptureApp.tsx actually touches: it reads ws.attendance,
# ws.mittel and ws.reportMeta and nothing else, and its save actions (setAttendance,
# restoreAttendance, setTimes, setAttendanceNote, setMittel, setMeta, setZeit) write only those three.
# If the capture UI ever needs another key, widening this set is a deliberate decision with a
# doc change attached — which is exactly the review step that was missing before.
#
# Widened 2026-08-06 by `attachments` (Rapport-Beilagen): the poster is where the paperwork is
# done, and a photographed Ausweis or a damage close-up belongs to the same rapport the poster
# already fills in. It is REPORT material, not the tactical picture — no map, no history — so it
# is the same class of thing as attendance and Mittel. The photo bytes go through the capture
# media route below, which is as narrow as this list (photo only, one incident, rate-limited).
CAPTURE_WORKSPACE_KEYS = frozenset({"attendance", "mittel", "reportMeta", "attachments"})


def _capture_view(workspace: dict | None) -> dict | None:
    """Project a stored workspace down to the keys the poster is allowed to see.

    ``None`` stays ``None``: "this incident has no workspace yet" and "it has one, but
    nothing in it concerns you" are different answers, and the form already distinguishes
    them.
    """
    if workspace is None:
        return None
    return {k: v for k, v in workspace.items() if k in CAPTURE_WORKSPACE_KEYS}


def _merge_capture_keys(stored: dict | None, submitted: dict | None) -> dict:
    """Server's workspace with only the capture keys replaced by the client's.

    Merging rather than overwriting is what makes the read restriction hold up: the poster
    never receives the map, so it could not send it back even in good faith, and a naive
    write of what it holds would erase it.
    """
    merged = dict(stored or {})
    for key in CAPTURE_WORKSPACE_KEYS:
        # A key absent from the payload means "no change", not "delete" — the poster form
        # only ever sends back the sections it loaded.
        if submitted and key in submitted:
            merged[key] = submitted[key]
    return merged


async def _rate_limit(request: Request) -> None:
    """Per-IP token bucket over the whole capture surface (see capture_limiter for sizing:
    a fast legit operator never trips it, only scripted abuse of the poster token does).

    ⚠️ `client_ip`, never the raw first `X-Forwarded-For` hop. That value is written by the
    caller, so keying on it handed a scripted poster-token holder an unlimited supply of empty
    buckets (SEC-08); `auth/client_ip` walks the chain from the right instead."""
    wait = capture_limiter.check(client_ip(request))
    if wait:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Zu viele Anfragen — bitte kurz warten.",
            headers={"Retry-After": str(wait)},
        )


router = APIRouter(prefix="/capture", tags=["capture"], dependencies=[Depends(_rate_limit)], route_class=StorableRoute)


# --- admin: the poster secret ---------------------------------------------------------
# Gated by the deployment admin (ADMIN_SECRET session), NOT the editor role: whoever can
# print the poster grants station-wide capture access, which is deployment administration.


@router.get("/secret")
async def get_capture_secret(_admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    row = await config_row(db)
    return {"configured": bool(row.capture_secret), "token": row.capture_secret}


@router.post("/secret/rotate")
async def rotate_capture_secret(_admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    """Mint a fresh poster secret — every previously printed poster stops working at once."""
    row = await config_row(db)
    row.capture_secret = secrets.token_urlsafe(18)
    await db.flush()
    return {"configured": True, "token": row.capture_secret}


@router.delete("/secret")
async def disable_capture(_admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    row = await config_row(db)
    row.capture_secret = None
    await db.flush()
    return {"configured": False}


# --- station capture (poster token) ----------------------------------------------------


#: ``?t=`` as well as the header: the poster is a QR code, and what it encodes is a URL.
#: Fail-closed — no poster secret configured means the whole capture surface is off.
_POSTER = SecretGate(
    query_param="t",
    disabled_detail="Erfassung deaktiviert (kein Erfassungs-Token gesetzt)",
    invalid_detail="Ungültiger Erfassungs-Token",
)


async def _check_token(
    request: Request,
    x_capture_token: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> None:
    """The poster gate, as a dependency — every route below carries it.

    Reads the secret column, not the config document, and never creates the row: a deployment
    that never minted a poster secret answers 403 and must not gain a config row from being probed.
    """
    secret = (
        await db.execute(select(DeploymentConfig.capture_secret).where(DeploymentConfig.id == 1))
    ).scalar_one_or_none()
    _POSTER.check_request(secret, request, x_capture_token)


async def _capture_incidents(db: AsyncSession) -> list[Incident]:
    """Reachable incidents, newest first (module docstring: which ones, and for how long)."""
    cfg = await get_alarms_config(db)
    now = datetime.now(UTC)
    open_since = now - timedelta(days=cfg.captureOpenDays)
    done_since = now - timedelta(hours=cfg.captureWindowHours)
    rows = (
        await db.execute(
            select(Incident)
            .where(
                Incident.is_archived.is_(False),
                or_(
                    and_(Incident.report_done_at.is_(None), Incident.started_at >= open_since),
                    and_(Incident.report_done_at.is_not(None), Incident.started_at >= done_since),
                ),
            )
            .order_by(Incident.started_at.desc())
        )
    ).scalars()
    return list(rows)


async def _get_in_window(db: AsyncSession, incident_id: uuid.UUID) -> Incident:
    for inc in await _capture_incidents(db):
        if inc.id == incident_id:
            return inc
    # Too old, archived, or unknown — one answer for all of them (no probing), so it names every
    # reason and the way on.
    days = (await get_alarms_config(db)).captureOpenDays
    raise HTTPException(
        status_code=404,
        detail=f"Einsatz hier nicht mehr erfassbar: rapportiert, archiviert oder älter als {days} Tage. "
        "Am KP-Tablet nachtragen oder der Einsatzleitung melden.",
    )


async def _reachable_incident(
    incident_id: uuid.UUID,
    _token: None = Depends(_check_token),
    db: AsyncSession = Depends(get_db),
) -> Incident:
    """The incident this path names, if the poster may reach it at all — the second half of
    the gate, for every route that addresses one.

    ⚠️ Order is part of the answer: the token is checked FIRST (it is a sub-dependency, so
    FastAPI solves it before this runs), which is why a wrong token on an unknown incident is
    still a 401 and never a 404 that would confirm what does not exist.
    """
    return await _get_in_window(db, incident_id)


@router.get("/incidents", response_model=list[IncidentMeta], dependencies=[Depends(_check_token)])
async def list_capture_incidents(db: AsyncSession = Depends(get_db)) -> list[Incident]:
    return await _capture_incidents(db)


@router.get("/config", dependencies=[Depends(_check_token)])
async def capture_config(db: AsyncSession = Depends(get_db)) -> dict:
    """The parts of the deployment config the poster's form and its Rapport-PDF read
    (api/config · ``CAPTURE_PARTS``), in the config document's own shape."""
    doc, _raw = await stored_document(db)
    return pick_parts(doc.model_dump(mode="json"), CAPTURE_PARTS)


@router.get("/roster", response_model=list[CapturePersonOut], dependencies=[Depends(_check_token)])
async def capture_roster(db: AsyncSession = Depends(get_db)):
    """Active Mannschaft for the attendance checklist and the Einsatzleiter/Rückmeldung pickers.
    Names and ranks only: no Divera id (``CapturePersonOut``)."""
    rows = list((await db.execute(select(Personnel).where(Personnel.is_active.is_(True)))).scalars())
    # Same names, same order, same sort as the KP tablet's roster — the two lists are read
    # side by side (phone ticks off, tablet checks) and must not disagree on either.
    order = await personnel_svc.load_roster_name_order(db) or personnel_svc.DEFAULT_NAME_ORDER
    out = []
    for p in rows:
        served = CapturePersonOut.model_validate(p)
        served.display_name = personnel_svc.person_display_name(p, order)
        out.append(served)
    out.sort(key=lambda person: personnel_svc.name_sort_key(person.display_name))
    return out


async def _bump_capture_usage(db: AsyncSession, incident_id: uuid.UUID) -> None:
    """Count one successful capture write (workspace PUT / journal append) — the KP tablet
    surfaces it as «QR: N Einträge · zuletzt HH:MM», so operators know the QR self-reporting
    is in use and nobody needs paper sheets. updated_at is pinned to itself: the write that
    changed content already bumped it; the counter alone is bookkeeping."""
    from sqlalchemy import func, update

    await db.execute(
        update(Incident)
        .where(Incident.id == incident_id)
        .values(
            capture_writes=Incident.capture_writes + 1,
            capture_last_at=func.now(),
            updated_at=Incident.updated_at,
        )
    )


@router.get("/incidents/{incident_id}/status")
async def capture_incident_status(inc: Incident = Depends(_reachable_incident)) -> dict:
    """Tiny cross-visibility poll for the open capture form: has the KP tablet opened this
    incident (the editor_opened_at latch)? The form polls ~45 s ONLY while false — once
    true it stays true (latched), so the common case costs zero polls after the initial
    list load (which already carries editor_opened_at)."""
    return {"kp_active": inc.editor_opened_at is not None}


_OP_HEADER = Header(default=None, alias="X-Capture-Op", pattern=r"^qr[0-9]{13}-[a-z0-9]{2,5}$")
_Receipt = Literal["current", "superseded", "missing"]


class CaptureWorkspaceOut(WorkspaceOut):
    """Only a poster checking its own operation receives a receipt. No history is exposed."""

    receipt: _Receipt | None = None


async def _capture_receipt(db: AsyncSession, inc: Incident, op: str) -> _Receipt:
    """Check whether another save changed the same person or role after this operation."""
    # A save can commit between loading the incident and either query. Bound both
    # ends of the lookup by the revision of the workspace we actually return.
    saves = select(IncidentEvent).where(IncidentEvent.incident_id == inc.id, IncidentEvent.op_type == "workspace.save")
    saved = await db.scalar(saves.where(IncidentEvent.source == "capture", IncidentEvent.client_id == f"capture:{op}"))
    payload = saved.payload_json if saved else None
    if not saved or not payload or payload["rev"] > inc.workspace_rev:
        return "missing"
    keys = payload["attendanceChanges"]
    if payload["rev"] != inc.workspace_rev:
        later = await db.scalars(
            saves.with_only_columns(IncidentEvent.payload_json).where(IncidentEvent.seq > saved.seq)
        )
        for row in later:
            if not row or row.get("rev", 0) > inc.workspace_rev:
                continue
            changes = row.get("attendanceChanges")
            if isinstance(changes, list) and any(k in changes for k in keys):
                return "superseded"
    return "current"


@router.get("/incidents/{incident_id}/workspace", response_model=CaptureWorkspaceOut, response_model_exclude_unset=True)
async def capture_get_workspace(
    inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
    op: str | None = _OP_HEADER,
) -> CaptureWorkspaceOut:
    view = _capture_view(inc.map_workspace_json)
    if op is None:
        return CaptureWorkspaceOut(workspace=view, workspace_rev=inc.workspace_rev)
    receipt = await _capture_receipt(db, inc, op)
    return CaptureWorkspaceOut(workspace=view, workspace_rev=inc.workspace_rev, receipt=receipt)


@router.put("/incidents/{incident_id}/workspace", response_model=WorkspaceOut)
async def capture_put_workspace(
    incident_id: uuid.UUID,
    body: WorkspacePut,
    inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
    op: str | None = _OP_HEADER,
) -> WorkspaceOut:
    """Same optimistic-concurrency save as the editor endpoint (shared helper), so capture
    edits merge with a live KP tablet exactly like a second editor would — but only across
    CAPTURE_WORKSPACE_KEYS. Everything else is carried over from the server's own copy.

    The read-then-conditional-update is not a race: apply_workspace_put bumps the rev only if
    it still equals base_rev, so a tablet that saved in between makes this a 409 rather than
    a silent overwrite of the map with a stale snapshot.
    """
    from ..incident_service import apply_workspace_put

    # The incoming WorkspacePut is validated already. Merging its permitted keys must
    # not reject unchanged legacy fields owned by the main app.
    scoped = WorkspacePut.model_construct(
        workspace=_merge_capture_keys(inc.map_workspace_json, body.workspace),
        base_rev=body.base_rev,
    )
    try:
        saved = await apply_workspace_put(
            db, incident_id, scoped, user_id=None, source="capture", inc=inc, capture_op=op
        )
    except audit.EventIdentityConflictError as exc:
        raise HTTPException(status_code=409, detail="Ereignis-ID bereits für einen anderen Eintrag verwendet") from exc
    await _bump_capture_usage(db, incident_id)  # only after an ACCEPTED save (409 raises above)
    # Hand back the projection, not the merged blob the editor endpoint would return.
    return WorkspaceOut(workspace=_capture_view(saved.workspace), workspace_rev=saved.workspace_rev)


@router.get("/incidents/{incident_id}/verify")
async def capture_verify_chain(
    incident_id: uuid.UUID,
    _inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Read-only audit-chain check for the capture Rapport-PDF — same output as the
    editor endpoint, so the QR-generated PDF shows a real Prüfnachweis."""
    from .. import audit

    return await audit.verify_chain(db, incident_id)


def _asset_scope(inc: Incident) -> "ReportAssetScope":
    """What the poster may put INTO its rapport — the other half of `_reachable_incident`.

    The route decides which incident this token may address; this decides which server-owned
    files the payload it sends may then name. Without it the two came apart: the composer's
    resolver looked media up by UUID alone, so a payload for a permitted incident could carry
    an archived incident's photo id and get the bytes back inside the PDF (SEC-06).

    · media — this incident's own, and nothing else. The rapport is OF this Einsatz, and the
      only upload path the poster has (`capture_upload_media`) stamps this incident on the row.
    · plans — none at all. `CAPTURE_WORKSPACE_KEYS` never hands the poster the board, and the
      capture form posts `plans: []`; a reference-plan URL can therefore only come from a
      caller reaching past its own surface.
    · signatures — none. `CAPTURE_WORKSPACE_KEYS` leaves them out and the form sends none; a hand-made
      payload that matches a signed Rapport would otherwise print it with the stored signature.
    """
    from .report import ReportAssetScope

    return ReportAssetScope(
        incident_id=inc.id,
        media_incident_ids=frozenset({inc.id}),
        plan_dataset_ids=frozenset(),
        signatures=False,
    )


@router.post("/incidents/{incident_id}/report/pdf")
async def capture_report_pdf(
    payload: str = Form(...),
    inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
):
    """Data-only Rapport-PDF for the capture view (no kiosk cookie there — poster token
    auth). Same composer as the editor endpoint; journal photos resolve from the media
    store server-side (the poster token never carried the media cookie, so the old
    client-side photo fetch silently dropped them). Read-only output."""
    # ⚠️ The composer is shared with the logged-in path, so the poster's narrower reach has to
    # TRAVEL with the payload (`_asset_scope`) instead of being left behind in this route —
    # that gap is what let a permitted incident's rapport pull an archived one's photo (SEC-06).
    # (Kept out of the docstring: route docstrings are published in docs/openapi.json.)
    from fastapi.responses import Response

    from .report import compose_report_from_payload

    pdf, _ = await compose_report_from_payload(db, inc.id, payload, scope=_asset_scope(inc))
    return Response(content=pdf, media_type="application/pdf")


# --- station print relay (poster token; twins of the /api/print* editor routes) --------


@router.get("/print/status", dependencies=[Depends(_check_token)])
async def capture_print_status() -> dict:
    from .print_relay import print_status

    return print_status()


@router.post("/incidents/{incident_id}/report/print")
async def capture_report_print(
    payload: str = Form(...),
    job_id: uuid.UUID | None = Form(None),
    inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Queue the data-only Rapport-PDF on the station printer — the phone needs no
    printer setup, possession of the poster token is the authority (same as the PDF)."""
    # ⚠️ The poster's narrower reach travels with the payload, exactly as on the PDF twin: the
    # composer refuses before anything is queued, so a refusal leaves no job for the agent.
    # (Kept out of the docstring: route docstrings are published in docs/openapi.json.)
    from .print_relay import enqueue_print_job

    job, _ = await enqueue_print_job(
        db, inc, payload, kind="capture_report", requested_by=None, scope=_asset_scope(inc), job_id=job_id
    )
    return {"job_id": str(job.id), "status": job.status}


@router.get("/print-jobs/{job_id}", dependencies=[Depends(_check_token)])
async def capture_print_job(job_id: uuid.UUID, db: AsyncSession = Depends(get_db)) -> dict:
    """Poll a just-queued job's lifecycle (queued → printing → done/failed) for the live
    toast. Token holders may only read jobs of incidents still reachable through the poster."""
    from ..models import PrintJob
    from .print_relay import job_view

    job = (await db.execute(select(PrintJob).where(PrintJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Druckauftrag nicht gefunden")
    await _get_in_window(db, job.incident_id)
    return job_view(job)


@router.delete("/print-jobs/{job_id}", dependencies=[Depends(_check_token)])
async def capture_print_cancel(job_id: uuid.UUID, db: AsyncSession = Depends(get_db)) -> dict:
    """Rückgängig for a just-queued job. Token holders may only touch jobs of incidents
    still reachable through the poster (and never already-claimed ones)."""
    from ..models import PrintJob
    from .print_relay import cancel_print_job

    job = (await db.execute(select(PrintJob).where(PrintJob.id == job_id))).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Druckauftrag nicht gefunden")
    await _get_in_window(db, job.incident_id)
    return await cancel_print_job(db, job_id)


@router.post("/incidents/{incident_id}/media", status_code=201)
async def capture_upload_media(
    incident_id: uuid.UUID,
    file: UploadFile = File(...),
    upload_id: str | None = Form(None, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"),
    _inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Upload one Rapport-Beilage (photo) from the poster.

    PHOTOS ONLY, and only for an incident this token may reach — the poster records paperwork,
    and a Beilage is paperwork. Everything else about the upload is the editor route's rules
    (`api/media`): the same content-type allowlist, the same size and pixel caps, the same storage. No
    `kind` parameter, because there is exactly one kind the poster may add: audio would be a
    recording of people, which is not what the clipboard by the door is for.

    The returned URL is what the caller writes into `attachments` on the workspace.
    """
    # the same photo again, its first answer lost on the way (api/media · upload_media)
    if upload_id and (stored := await uploaded_before(db, incident_id, upload_id)):
        return {"id": str(stored.id), "url": f"/api/media/{stored.id}", "kind": "photo"}
    content_type = file.content_type or "application/octet-stream"
    if content_type not in _ALLOWED_PHOTO:
        raise HTTPException(
            status_code=415,
            detail=f"Dateityp {content_type!r} nicht erlaubt (erwartet: {', '.join(sorted(_ALLOWED_PHOTO))})",
        )
    # Same magic-byte rule as the editor route (api/media · _matches_declared_type): this is
    # the ONE upload path a poster token holds, so a body merely LABELLED image/* must not be
    # stored under that trusted label here either.
    first = await file.read(_MEDIA_CHUNK)
    if not _matches_declared_type(content_type, first):
        raise HTTPException(status_code=415, detail=f"Dateiinhalt entspricht nicht dem Typ {content_type!r}")
    ext = mimetypes.guess_extension(content_type) or ".jpg"
    key = storage.new_key(f"media/{incident_id}", ext)

    async def _chunks():
        chunk = first
        while chunk:
            yield chunk
            chunk = await file.read(_MEDIA_CHUNK)

    try:
        await storage.put_astream(key, _chunks(), max_bytes=MAX_UPLOAD_BYTES)
    except storage.TooLargeError:
        raise HTTPException(
            status_code=413,
            detail=f"Datei zu gross (Maximum {MAX_UPLOAD_BYTES // (1024 * 1024)} MB)",
        ) from None
    await refuse_too_many_pixels(key)

    # created_by stays NULL: a poster upload has no user behind it, and inventing one would put
    # a name on the record that nobody typed.
    media = Media(
        incident_id=incident_id, kind="photo", storage_key=key, content_type=content_type, upload_id=upload_id
    )
    try:
        # a savepoint, as in upload_media: a retry can overtake the first request, and the loser
        # gives its file back and answers with the winner's
        async with db.begin_nested():
            storage.created_in_transaction(db, key)
            db.add(media)
            await db.flush()
    except IntegrityError:
        if not upload_id or not (stored := await uploaded_before(db, incident_id, upload_id)):
            raise
        media = stored
    return {"id": str(media.id), "url": f"/api/media/{media.id}", "kind": "photo"}


@router.get("/incidents/{incident_id}/media/{media_id}")
async def capture_get_media(
    media_id: uuid.UUID,
    inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    """One photo of the Rapport («Fotos» on the poster), for a phone without a login.

    Only a photo of this incident that its `attachments` name: not the Verlauf's, no audio, no
    Datei. Everything else is the same 404."""
    listed = (inc.map_workspace_json or {}).get("attachments") or []
    media = None
    if any(isinstance(a, dict) and a.get("url") == f"/api/media/{media_id}" for a in listed):
        media = await db.scalar(
            select(Media).where(Media.id == media_id, Media.incident_id == inc.id, Media.kind == "photo")
        )
    if media is None or not storage.exists(media.storage_key):
        raise HTTPException(status_code=404, detail="Medium nicht gefunden")
    # no-store: a cached copy would outlive the token and the Einsatz's time on the poster
    return FileResponse(
        storage.local_path(media.storage_key),
        media_type=media.content_type or None,
        headers={"Cache-Control": "private, no-store"},
    )


#: The `via` stamp on every Verlauf row the poster writes (types · TimelineEvent.via).
CAPTURE_VIA = "capture"


@router.get("/incidents/{incident_id}/journal", response_model=JournalPage)
async def capture_read_journal(
    incident_id: uuid.UUID,
    _inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> JournalPage:
    """Read-only Verlauf for the capture view's data-only Rapport-PDF."""
    from sqlalchemy import select as sa_select

    from ..models import JournalEntry

    rows = (
        await db.execute(
            sa_select(JournalEntry).where(JournalEntry.incident_id == incident_id).order_by(JournalEntry.seq.asc())
        )
    ).scalars()
    entries = [JournalEntryOut(seq=r.seq, row=r.row_json) for r in rows]
    return JournalPage(entries=entries, latest_seq=entries[-1].seq if entries else 0)


@router.post("/incidents/{incident_id}/journal", response_model=JournalPage, status_code=201)
async def capture_append_journal(
    incident_id: uuid.UUID,
    body: JournalAppendIn,
    _inc: Incident = Depends(_reachable_incident),
    db: AsyncSession = Depends(get_db),
) -> JournalPage:
    from sqlalchemy import func as sa_func

    from ..models import JournalEntry
    from .journal import MAX_BATCH, append_rows, patches_stay_in_channel

    if len(body.entries) > MAX_BATCH:
        raise HTTPException(status_code=422, detail=f"Batch zu gross (max. {MAX_BATCH})")
    # The poster writes record lines without a `kind` (lib/captureClient ·
    # captureJournalRows) and corrects only its own (RBAC audit S2, 22.10.2026): a `patchOf`
    # onto another channel's row would hide or reword it on every device and in the Rapport, and
    # a `kind` would make the line Atemschutz-Tafel or Karte. Every row is stamped `via`, the
    # server's provenance mark — never the poster's claim.
    if any(e.get("kind") is not None for e in body.entries) or not await patches_stay_in_channel(
        db, incident_id, body.entries, CAPTURE_VIA
    ):
        raise HTTPException(status_code=403, detail="Diese Zeile kann die Erfassung nicht schreiben")
    for e in body.entries:
        e["via"] = CAPTURE_VIA
    accepted = await append_rows(db, incident_id, body.entries)
    if accepted:
        # journal rows from the capture surface count as QR usage too (idempotent replays
        # that appended nothing don't — the counter mirrors real record growth)
        await _bump_capture_usage(db, incident_id)
        latest = accepted[-1].seq
    else:
        latest = (
            await db.execute(select(sa_func.max(JournalEntry.seq)).where(JournalEntry.incident_id == incident_id))
        ).scalar_one() or 0
    return JournalPage(entries=accepted, latest_seq=latest)
