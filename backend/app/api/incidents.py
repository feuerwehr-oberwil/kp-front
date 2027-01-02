"""Incidents: CRUD and the workspace routes (optimistic concurrency + snapshots).

The incident service underneath – loading an incident, its lifecycle and the closed-Einsatz
rule, the shared workspace save – is `app/incident_service`; the per-incident link routes
(view-, Einsatz- and Atemschutz-Link) live next to their secrets in `api/incident_link`.
"""

import hashlib
import json
import logging
import uuid
from collections.abc import Sequence
from copy import deepcopy
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path
from typing import NamedTuple

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Query, Response, status
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from .. import (
    alarm_update,
    audit,
    incident_archive,
    kp_rueck_link,
    kp_rueck_link_fields,
    kp_rueck_send,
    live_wait,
    storage,
    workspace_changes,
)
from .. import personnel as personnel_svc
from ..alarm_validation import validate_trupp
from ..alarms import find_by_source_ref, is_demo_deployment, kp_rueck_numbers, lock_alarm_identity
from ..auth.dependencies import (
    CurrentAtemschutzWriter,
    CurrentEditor,
    CurrentRecordWriter,
    CurrentUser,
    EditorOrAdmin,
    UserOrAdmin,
    _admin_session_valid,
    atemschutz_link_source,
    is_atemschutz_link,
    is_link_session,
    is_view_link,
)
from ..auth.viewer_scope import is_viewer, viewer_history, viewer_window_clause
from ..database import execute_dml, get_db
from ..deployment_config import read_config
from ..geocode import geocode
from ..incident_duplicates import (
    POSSIBLE_DUPLICATE_CODE,
    already_filed,
    filed_original,
    lock_offline_publications,
    match_views,
    open_matches,
)
from ..incident_service import (
    INCIDENT_NOT_FOUND,
    IncidentLifecycle,
    apply_workspace_put,
    current_close,
    get_incident_or_404,
    happened_after_close,
    incident_closed,
    resolved_lifecycle,
    save_that_made,
    workspace_revision_conflict,
)
from ..link_people import ReaderIsBehindError, for_reader, reader_scope
from ..models import INCIDENT_ACTIVE_STATUSES, Incident, IncidentEvent
from ..push import due_trupps
from ..schemas import (
    AlarmUpdateAccept,
    AtemschutzDue,
    IncidentCreate,
    IncidentFull,
    IncidentMeta,
    IncidentPatch,
    KpRueckAnswer,
    KpRueckDetails,
    KpRueckLinkDecision,
    KpRueckLinkDerived,
    SignatureCheckIn,
    SignatureCheckOut,
    TruppsPut,
    WorkspaceChangesPut,
    WorkspaceOut,
    WorkspacePut,
    WorkspaceRead,
    _scrub_drawing_props,
)
from ..storable_body import StorableRoute
from ..vehicle_presence import keep_server_gps
from ..workspace_kinds import (
    UNVERSIONED_SLICE_VERSION,
    holds_data,
    keep_newer_board_kinds,
    record_slice_stamp,
    schema_version_of,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/incidents", tags=["incidents"], route_class=StorableRoute)


#: The Einsatzdaten a correction is worth recording. Everything a reconstruction needs to say
#: «the sheet was signed with THIS address» — and nothing that is not a dispatch fact. `text` (the
#: Alarmmeldung) since 15.11.2026: «Alarm aktualisiert» reads these events to know which fields
#: the crew changed by hand (app/alarm_update · hand_edited).
_TRACKED_META = ("title", "type", "priority", "text", "address", "lng", "lat", "started_at")


def _numeric(v: object) -> object:
    """A `Numeric` column's value as the plain float everything else in this app treats it as.

    ⚠️ `lat`/`lng` are `Numeric(10, 7)`, and a row read back from the database hands them over
    as `Decimal` — while the patch that is about to overwrite them carries a `float`. Two
    consequences, both bugs: `Decimal('47.5123456') != 47.5123456`, so re-sending an untouched
    coordinate looked like a correction, and a `Decimal` cannot be encoded into the JSONB
    payload below at all.
    """
    return float(v) if isinstance(v, Decimal) else v


def _json_safe(v: object) -> object:
    """A value the audit payload can hold. The tracked fields are strings, two coordinates and
    one datetime; the payload is stored as JSONB *and* hashed as JSON, so a datetime has to
    become a string and a `Decimal` a float HERE rather than at serialisation time — the hash
    must be reproducible from the stored row.

    ⚠️ Not cosmetic. The JSONB encoder is plain `json.dumps`, which refuses a `Decimal`
    outright: correcting the Einsatzort of an incident that already HAD one — moving the pin,
    picking another address, clearing it — died on the INSERT and answered «Interner Fehler».
    Every other tracked field is a string, which is why this only ever hit the location.
    """
    return v.isoformat() if isinstance(v, datetime) else _numeric(v)


#: Workspace keys that are the VIEW of the Einsatz, not an operation in it (the closed-Einsatz
#: rule itself: app/incident_service): which plan is open,
#: the Ebenen, the recent symbols, the saved views, the picked object, the frozen plan bindings,
#: the review stamp. A save that changes only these (and the record) is not refused on a closed
#: Einsatz — refusing it took the Rapport edit riding in the same save down with it.
VIEW_WORKSPACE_KEYS = frozenset(
    {
        "activePlanId",
        "activeModule",
        "layerState",
        "recent",
        "cameraViews",
        "pickedObjectId",
        "intakeReviewedAt",
        # which build wrote the blob: a v3 device correcting the Rapport of an Einsatz last saved
        # by a v2 one is not an operation in it (review of #338 — every closed Einsatz on prod)
        "schemaVersion",
    }
)
# ⚠️ NOT `planBindings`: a binding FREEZES which plan revision and fit this Einsatz ran on
# (lib/incidentPlanBindings) — part of what the record says, not a way of looking at it.


def operational_keys_changed(stored: dict, submitted: dict) -> list[str]:
    """The workspace keys OUTSIDE the record that a full save would change — what a closed
    Einsatz refuses. Both sides are compared scrubbed (`_scrub_drawing_props`, the same pass the
    save applies), so an untouched legacy key resubmitted as-is compares equal. A key without data is
    the same as no key: a phone app older than the web does not send the empty list of a new one. Deep
    copies, because the scrub mutates; this runs only for a closed Einsatz, never on the live save path."""
    keys = (set(stored) | set(submitted)) - RECORD_WORKSPACE_KEYS - VIEW_WORKSPACE_KEYS
    before = deepcopy({k: stored[k] for k in keys if holds_data(stored.get(k))})
    after = deepcopy({k: submitted[k] for k in keys if holds_data(submitted.get(k))})
    _scrub_drawing_props(before)
    _scrub_drawing_props(after)
    return sorted(k for k in keys if before.get(k) != after.get(k))


def _paper_since(inc: Incident, since: datetime | None) -> bool:
    """Was a Rapport made (a PDF, or a print the relay reported done – the client stamps
    `reportMeta.reportMadeAt` in the workspace) after `since`, the close before this one? Read
    BEFORE this request stamps its own close. Unreadable or absent → no."""
    ws = inc.map_workspace_json if isinstance(inc.map_workspace_json, dict) else {}
    meta = ws.get("reportMeta")
    made = meta.get("reportMadeAt") if isinstance(meta, dict) else None
    if not isinstance(made, str) or since is None:
        return False
    try:
        at = datetime.fromisoformat(made.replace("Z", "+00:00"))
    except ValueError:
        return False
    return at.tzinfo is not None and at > since


@router.get("", response_model=list[IncidentMeta])
async def list_incidents(
    user: UserOrAdmin,
    archived: bool | None = None,
    # Bounded at the edge: a negative LIMIT/OFFSET reached Postgres, which refuses it, and
    # the caller got a 500 for a malformed query string. 500 is the most the admin history asks for.
    limit: int = Query(default=100, ge=1, le=500),
    skip: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
) -> Sequence[Incident | IncidentMeta]:
    # IncidentMeta never carries the heavy JSONB blobs — defer them so the list (hit on open
    # and every 30 s) doesn't drag every workspace + details out of Postgres.
    q = select(Incident).options(defer(Incident.map_workspace_json), defer(Incident.details_json))
    if archived is not None:
        q = q.where(Incident.is_archived.is_(archived))
    if user is not None and is_viewer(user):
        q = q.where(viewer_window_clause(await viewer_history(db)))  # running + the last days (auth/viewer_scope)
    # `id` breaks a tie of `started_at`, so a page edge never splits an order the next page
    # reads differently (lib/api/incidents · listAllIncidents pages through `skip`)
    q = q.order_by(Incident.started_at.desc(), Incident.id.desc()).limit(limit).offset(skip)
    rows = list((await db.execute(q)).scalars())
    due = await _atemschutz_due(db, [i.id for i in rows if i.is_open])
    ended = await _report_ended(db, [i.id for i in rows if not i.is_open])
    numbers = await kp_rueck_numbers(db, [i.id for i in rows])
    links = await kp_rueck_link.views(db, rows)
    if not due and not ended and not numbers and not links:
        return rows
    return [
        IncidentMeta.model_validate(i).model_copy(
            update={
                **({"atemschutz_due": due[i.id]} if i.id in due else {}),
                **({"report_ended_at": ended[i.id]} if i.id in ended else {}),
                **({"kp_rueck_numbers": numbers[i.id]} if i.id in numbers else {}),
                **({"kp_rueck_link": links[i.id]} if i.id in links else {}),
            }
        )
        if i.id in due or i.id in ended or i.id in numbers or i.id in links
        else i
        for i in rows
    ]


async def _report_ended(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, str]:
    """The Rapport's Einsatzende per CLOSED Einsatz (workspace `reportMeta.endedAt`) – the end the
    Rapport and the PDF print. The list showed the LAST close, so a Nachtrag next morning made an
    Einsatz «run all night» there (owner pick UX journeys B3·20, 25.11.2026). Only that one path
    leaves Postgres, never the blob."""
    if not ids:
        return {}
    ended = Incident.map_workspace_json["reportMeta"]["endedAt"].astext
    found = (await db.execute(select(Incident.id, ended).where(Incident.id.in_(ids), ended.is_not(None)))).all()
    return {inc_id: at for inc_id, at in found if at}


async def _atemschutz_due(db: AsyncSession, ids: list[uuid.UUID]) -> dict[uuid.UUID, list[AtemschutzDue]]:
    """The Trupps at the alarm tier per RUNNING Einsatz (FLOW.1, 13.11.2026) — the push sweep's own
    computation (push · due_trupps), so the switcher's mark, the alarm row raised from an Übung and
    the killed-app push can never disagree. Only the two slices it reads leave Postgres, never the
    blob; a closed Einsatz alarms nothing (useAbschluss · azMonitoring), and neither does the demo,
    whose stored clocks are rebased in the visitor's browser (push · check_and_push)."""
    if not ids or await is_demo_deployment(db):
        return {}
    ws = Incident.map_workspace_json
    slices = (await db.execute(select(Incident.id, ws["trupps"], ws["settings"]).where(Incident.id.in_(ids)))).all()
    if not any(trupps for _, trupps, _ in slices):
        return {}
    doctrine = (await read_config(db)).doctrine.model_dump()
    now_ms = datetime.now(UTC).timestamp() * 1000
    out: dict[uuid.UUID, list[AtemschutzDue]] = {}
    for inc_id, trupps, settings in slices:
        found = [
            AtemschutzDue(id=str(t["id"]), name=str(t["name"]), reason=t["reason"])
            for t in due_trupps({"trupps": trupps, "settings": settings}, doctrine, now_ms)
            if t.get("id")
        ]
        if found:
            out[inc_id] = found
    return out


def _reviewed_ids(header: str | None) -> set[uuid.UUID]:
    """`X-Create-Reviewed`: the ids the operator compared, comma-separated. Malformed → 422."""
    try:
        return {uuid.UUID(part.strip()) for part in (header or "").split(",") if part.strip()}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="X-Create-Reviewed muss eine Liste von Einsatz-IDs sein") from exc


async def _hold_possible_duplicate(
    db: AsyncSession, body: IncidentCreate, started_at: datetime, reviewed: set[uuid.UUID]
) -> list[str]:
    """Refuse an offline Einsatz while a running one may be the same event (app/incident_duplicates).

    Returns the matches the operator reviewed, for the create event. The 409 names EVERY current
    match: a consent covers only the Einsätze it lists, so a match that appeared after the
    comparison is asked again. The lock holds from this read to the commit of the create.
    """
    await lock_offline_publications(db)
    matches = await open_matches(
        db,
        own_id=body.id,
        is_exercise=body.is_exercise,
        started_at=started_at,
        address=body.address,
        lat=body.lat,
        lng=body.lng,
    )
    if any(m.id not in reviewed for m in matches):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": POSSIBLE_DUPLICATE_CODE,
                "message": "Möglicherweise derselbe Einsatz – Zuordnung prüfen",
                "matches": match_views(matches),
            },
        )
    return [str(m.id) for m in matches]


@router.post("", response_model=IncidentFull, status_code=status.HTTP_201_CREATED)
async def create_incident(
    body: IncidentCreate,
    user: CurrentEditor,
    db: AsyncSession = Depends(get_db),
    x_create_owner: uuid.UUID | None = Header(default=None),
    x_create_offline: bool = Header(
        default=False,
        description="The Einsatz was opened offline: hold it while a running Einsatz may be the same event.",
    ),
    x_create_reviewed: str | None = Header(
        default=None,
        description="Comma-separated ids of the matches the operator compared before publishing separately.",
    ),
) -> Incident:
    # Other tabs share the session cookie. A queued create belongs to the original editor.
    if x_create_owner is not None and x_create_owner != user.id:
        raise HTTPException(status_code=403, detail="Eine andere Person ist angemeldet.")
    # …its own id is what makes a retry safe, and its alarm time what the match below compares (the upload
    # may come hours later): an offline create without any of them is refused, not guessed.
    if x_create_offline and (x_create_owner is None or body.id is None or body.started_at is None):
        raise HTTPException(
            status_code=422,
            detail="Ein offline eröffneter Einsatz braucht seine ID, die Alarmierungszeit und X-Create-Owner",
        )
    reviewed = _reviewed_ids(x_create_reviewed)
    # The public demo is a single living incident everyone edits — block spawning new ones
    # server-side (the UI already hides the action). Editing the existing incident stays open.
    if await is_demo_deployment(db):
        raise HTTPException(status_code=403, detail="In der Demo können keine neuen Einsätze erstellt werden.")
    if (body.lat is None) != (body.lng is None):
        raise HTTPException(status_code=422, detail="lat und lng müssen beide oder keine gesetzt sein")
    # The immutable receipt survives later edits and server-side geocoding.
    receipt: dict[str, object] = {}
    if body.id is not None:
        encoded = json.dumps(body.model_dump(mode="json"), sort_keys=True, separators=(",", ":"))
        receipt["request_hash"] = hashlib.sha256(encoded.encode()).hexdigest()
        await lock_alarm_identity(db, "manual-create", str(body.id))
        existing = await db.get(Incident, body.id)
        if existing is not None:
            original = await db.scalar(
                select(IncidentEvent.payload_json).where(
                    IncidentEvent.incident_id == body.id,
                    IncidentEvent.seq == 1,
                )
            )
            if existing.created_by == user.id and original and original.get("request_hash") == receipt["request_hash"]:
                return existing
            raise HTTPException(status_code=409, detail="Einsatz-ID bereits vergeben.")
        # Filed as a Beilage of another Einsatz (api/offline_attachment): never its own Einsatz too.
        # Under the create lock of this id, which that route takes as well.
        if (filed := await filed_original(db, body.id)) is not None:
            raise already_filed(filed)
    # Geocode the address via swisstopo when coords are missing (map-click is the fallback).
    if body.lat is None and body.address:
        coords = await geocode(body.address)
        if coords:
            body.lat, body.lng = coords
    # An Einsatz opened offline never saw the server's list. After the retry answer above (a
    # receipt the server already holds is never asked again) and after the geocoder (no network
    # call under the lock). The online create is not asked: its operator saw the list.
    if x_create_offline and body.started_at:
        acknowledged = await _hold_possible_duplicate(db, body, body.started_at, reviewed)
        if acknowledged:
            receipt["reviewed_duplicates"] = acknowledged
    inc = Incident(
        id=body.id,
        title=body.title,
        type=body.type,
        priority=body.priority,
        text=body.text,
        address=body.address,
        lat=body.lat,
        lng=body.lng,
        details_json=body.details_json,
        source="manual",
        status="offen",
        is_exercise=body.is_exercise,
        # the one stamp that lets an editor delete without the Verwaltung (models · Incident)
        exercise_since_creation=body.is_exercise,
        created_by=user.id,
    )
    if body.started_at:
        # The wizard sends the Alarmierungszeit field on every manual create (prefilled with
        # «now», backdated when an analog Einsatz is nachgetragen) — either way a human saw
        # and accepted it, which is what makes it an alarm time rather than an insert time.
        inc.started_at = body.started_at
        inc.started_at_source = "manual"
    db.add(inc)
    await db.flush()
    await audit.append_event(
        db,
        incident_id=inc.id,
        op_type="incident.create",
        source="status",
        user_id=user.id,
        payload={"title": inc.title, "source": inc.source, **receipt},
    )
    from ..webhooks import notify_incident_created

    await notify_incident_created(db, inc)
    await kp_rueck_send.enqueue(db, inc)
    await db.refresh(inc)
    return inc


@router.get("/{incident_id}", response_model=IncidentFull)
async def get_incident(
    incident_id: uuid.UUID,
    user: CurrentUser,
    db: AsyncSession = Depends(get_db),
    workspace: bool = Query(default=True, description="false: without the workspace blob"),
) -> Incident | IncidentFull:
    """The Einsatz. `?workspace=false` leaves the blob out (hunt 24.11.2026, performance F4): the
    link boot only needs the metadata – WorkspaceSync reads the workspace itself right after, and
    a responder's phone downloaded it twice before the Einsatz opened."""
    inc = await get_incident_or_404(db, incident_id)
    update: dict[str, object] = {}
    if is_link_session(user):  # who opened it is an account UUID — not for a page off the station
        update["created_by"] = None
    if not workspace:
        update["map_workspace_json"] = None
    elif is_view_link(user):
        update["map_workspace_json"] = for_reader(inc.map_workspace_json)
    return IncidentFull.model_validate(inc).model_copy(update=update) if update else inc


async def _latch_editor_opened(db: AsyncSession, incident_id: uuid.UUID) -> None:
    """Cross-visibility latch: stamp the FIRST authenticated-editor workspace read/write —
    the QR capture view shows it as «KP-Tablet aktiv». Deliberately once-only semantics
    (conditional UPDATE, no rows matched after the first hit): «the KP has opened this
    incident at all», never a last-active tracker. updated_at is pinned to itself so the
    latch doesn't count as a content change («geändert nach Abschluss» derives from it)."""
    await db.execute(
        update(Incident)
        .where(Incident.id == incident_id, Incident.editor_opened_at.is_(None))
        .values(editor_opened_at=func.now(), updated_at=Incident.updated_at)
    )


class _LiveState(NamedTuple):
    rev: int
    lifecycle: IncidentLifecycle


async def _live_state(db: AsyncSession, incident_id: uuid.UUID, *, lock: bool = False) -> _LiveState:
    """The revision AND the lifecycle — still four cheap columns, no JSONB. What the live-follow
    poll decides on and answers with (see `_lifecycle_headers`). `lock` takes the row FOR UPDATE:
    the full save holds it from this read to its UPDATE, so a close cannot commit in between."""
    stmt = select(Incident.workspace_rev, Incident.is_archived, Incident.status, Incident.closed_at).where(
        Incident.id == incident_id
    )
    if lock:
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail=INCIDENT_NOT_FOUND)
    lc = await resolved_lifecycle(db, incident_id, IncidentLifecycle(bool(row.is_archived), row.status, row.closed_at))
    return _LiveState(row.workspace_rev, lc)


#: Headers every workspace read answers with — the 304 included, because on a quiet Einsatz the
#: 304 is the ONLY answer a follower ever gets. Closing an Einsatz does not touch the workspace
#: revision, so without them a device learnt of a close only by reloading (N3, 25.09.2026): the
#: other phone and the tablet ran the Tafel for minutes afterwards. `patch_incident` wakes the
#: parked followers on a lifecycle change, and the client (api/workspace · pollWorkspaceSince)
#: reads these on every round.
INCIDENT_OPEN_HEADER = "X-Incident-Open"
INCIDENT_CLOSED_AT_HEADER = "X-Incident-Closed-At"
#: Which device saved — sent with every workspace save, as the follower read's `writer=` (see
#: `live_wait · only_own_writes`). And on a 304 that answers «only your own saves since then»:
#: the revision the server is at, so the follower parks there next (api/workspace · pollWorkspaceSince).
WORKSPACE_WRITER_HEADER = "X-Workspace-Writer"
WORKSPACE_REV_HEADER = "X-Workspace-Rev"


def _lifecycle_headers(lc: IncidentLifecycle) -> dict[str, str]:
    headers = {INCIDENT_OPEN_HEADER: "1" if lc.is_open else "0"}
    if not lc.is_open and lc.closed_at is not None:
        headers[INCIDENT_CLOSED_AT_HEADER] = lc.closed_at.isoformat()
    return headers


#: The Präsentationsmodus marker on every workspace read, the 304 included: the running
#: presentation's id, or «none». It is how a device learns that one runs WITHOUT a loop of its
#: own – the presentation follow (api/presentation) runs only while this says one does, so an
#: Einsatz nobody presents costs no request (perf journey `idle`, 06.11.2026). A start or an end
#: wakes the parked workspace polls (app/presentation · `_wake`), so a follower hears it at once.
PRESENTATION_HEADER = "X-Presentation"


async def _presentation_marker(db: AsyncSession, incident_id: uuid.UUID, is_open: bool) -> str:
    """The marker – after the lazy watchdog, so a presenter gone quiet reads as «none» (and its
    «beendet» row is written) even while nobody runs the presentation follow."""
    from .. import presentation

    p = await presentation.expire(db, incident_id, is_open=is_open)
    return p.id if p is not None else "none"


@router.get("/{incident_id}/workspace", response_model=WorkspaceRead, response_model_exclude_unset=True)
async def get_workspace(
    incident_id: uuid.UUID,
    user: CurrentUser,
    response: Response,
    since: int | None = None,
    after: int | None = None,
    have: int | None = None,
    wait: bool = False,
    open_: bool | None = Query(default=None, alias="open"),
    writer: str | None = None,
    presentation: str | None = Query(default=None, max_length=32),
    db: AsyncSession = Depends(get_db),
):
    """The workspace blob, or a 304 when the caller's `since` revision is still current.

    `writer` is the asking device's id, the one its saves carry (`X-Workspace-Writer`). When every
    revision after `since` is a save of that device, it already holds them: the answer is the 304
    with `X-Workspace-Rev` instead of the blob it just sent (18.10.2026 — every save woke the
    saving device's own long poll and cost it the whole blob). Any revision this process cannot
    vouch for — another device's, an unrecorded writer's — is the blob, as before.

    `open` is what the CALLER believes about the lifecycle. When the Einsatz is no longer in that
    state the poll is answered at once instead of parking — a close or a reopen that committed
    between the device's last answer and this request would otherwise wait out the whole timeout
    (the wake fires only for followers already parked). Absent (an older client) → parks as
    before.

    `presentation` is the Präsentationsmodus marker the caller holds (`PRESENTATION_HEADER`), the
    same way: a poll whose marker is no longer true is answered at once. A device that knows
    none sends «none», the common case, so it parks as usual.

    `wait=1` (only meaningful together with `since`) makes that 304 a LONG POLL: instead of
    answering «unchanged» right away and being asked again two seconds later, the request parks
    until another device's save bumps the revision — or ~20 s pass, and the answer is the same
    304 it would have been. The follower gets a cross-device edit in the time it takes to commit,
    and a quiet incident costs one request per 20 s instead of one every 2–15 s.

    `after` is the revision a device built a save on that got no answer. The blob then comes
    with `next_save`: the id of the save that made revision `after + 1`, or null. The device
    compares it with the ids of its own saves (`WorkspacePut.save`) and knows whether one of them
    landed (24.12.2026 — before, it compared the values of the blob, which do not say whose save
    wrote them). Absent → no `next_save` in the answer.

    `have` is the revision of the copy the caller holds (-1: none). When what every revision since
    then changed is on record here, the answer is those `changes` and the `check` of the whole blob
    instead of the blob – ~38 KB per follower and save on the busiest Einsatz on record
    (app/workspace_changes). ⚠️ The check is of the blob THIS read loaded, never of
    what the record says: a record that is wrong, or of a revision number that was given twice (the
    demo reset), leads the caller to another blob, and it asks again without `have`. Absent (an
    older client) → the blob. Also the blob, always, for a Rapport view link: its blob is cut
    (`link_people`), and the changes and the check are of the whole one.
    """
    # Editors latch on read too (opening an incident GETs the workspace before any edit);
    # viewers (EL-Ansicht) don't — a read-only follower is not "the KP has it".
    latch = user.role == "editor"
    # Light live-follow: on a since= poll, read ONLY the revision (a cheap int column) to decide
    # 304 — don't drag the whole workspace JSONB out of Postgres just to return a bodyless
    # response. The full blob is loaded only on first open or when the caller is behind.
    if since is not None:
        # Subscribe BEFORE the read: a save committing between the two would otherwise go unheard
        # and this follower would sit out the whole timeout with the new blob already in the DB.
        async with live_wait.subscribe(live_wait.workspace_topic(incident_id)) as changes:
            state = await _live_state(db, incident_id)
            marker = await _presentation_marker(db, incident_id, state.lifecycle.is_open)
            if latch:
                await _latch_editor_opened(db, incident_id)
            # ⚠️ A follower of a CLOSED Einsatz parks too. Answering it at once would spin every
            # device showing the closed Einsatz in a tight loop (the client goes straight into the
            # next round after an answer); the ones parked at the moment of the close are woken by
            # `patch_incident`, and a later poll hears it on its first answer.
            believed = (open_ is None or open_ == state.lifecycle.is_open) and presentation in (None, marker)
            if since == state.rev and wait and believed:
                # Commit BEFORE parking. It persists the latch above and — the load-bearing half —
                # hands the pooled DB connection back: a dozen followers asleep on a checked-out
                # connection would drain the pool and stall every write in the station.
                await db.commit()
                if await changes.wait():
                    state = await _live_state(db, incident_id)
                    marker = await _presentation_marker(db, incident_id, state.lifecycle.is_open)
        unchanged = {**_lifecycle_headers(state.lifecycle), PRESENTATION_HEADER: marker}
        if since == state.rev:
            return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=unchanged)
        if live_wait.only_own_writes(incident_id, live_wait.writer_id(writer), since, state.rev):
            return Response(
                status_code=status.HTTP_304_NOT_MODIFIED, headers={**unchanged, WORKSPACE_REV_HEADER: str(state.rev)}
            )
    inc = await get_incident_or_404(db, incident_id)
    if latch and since is None:
        await _latch_editor_opened(db, incident_id)
    lifecycle = await resolved_lifecycle(db, incident_id, IncidentLifecycle(inc.is_archived, inc.status, inc.closed_at))
    response.headers.update(_lifecycle_headers(lifecycle))
    response.headers[PRESENTATION_HEADER] = await _presentation_marker(db, incident_id, lifecycle.is_open)
    since_then = None
    reader = is_view_link(user)
    if have is not None and not reader and isinstance(inc.map_workspace_json, dict):
        since_then = workspace_changes.changes_between(incident_id, have, inc.workspace_rev)
    if since_then is not None:
        check = workspace_changes.check_of(workspace_changes.text_of(inc.map_workspace_json))
        answer = WorkspaceRead(workspace_rev=inc.workspace_rev, changes=since_then, check=check)
    else:
        workspace = for_reader(inc.map_workspace_json) if reader else inc.map_workspace_json
        answer = WorkspaceRead(workspace=workspace, workspace_rev=inc.workspace_rev)
        if have is not None:
            answer.changes = None  # set, so it is in the answer: this server knows the question
    behind = have if since is None else since
    if behind is not None and not reader:
        devices = live_wait.devices_between(incident_id, behind, inc.workspace_rev)
        if devices:
            answer.devices = devices
    if after is not None:
        answer.next_save = await save_that_made(db, incident_id, after + 1, inc.workspace_rev)
    return answer


@router.post("/{incident_id}/signature-check", response_model=SignatureCheckOut)
async def check_signature(
    incident_id: uuid.UUID, body: SignatureCheckIn, _user: CurrentUser, db: AsyncSession = Depends(get_db)
) -> SignatureCheckOut:
    """Does a signature hold for the Rapport this page shows? Reads only.

    For a Rapport view link, whose copy of the crew is cut (`link_people · reader_scope`). 409 when
    its copy is behind the record: the page reads the workspace again and asks again."""
    inc = await get_incident_or_404(db, incident_id)
    try:
        scope = reader_scope(
            body.signed_part, inc.map_workspace_json or {}, inc.is_open, await personnel_svc.active_roster(db)
        )
    except ReaderIsBehindError as exc:
        raise HTTPException(status_code=409, detail="Rapport hat sich geändert – wird neu geprüft") from exc
    except (ValueError, RecursionError) as exc:
        raise HTTPException(status_code=422, detail="Kein lesbarer Rapport") from exc
    return SignatureCheckOut(scope=scope)


@router.put("/{incident_id}/workspace", response_model=WorkspaceOut)
async def put_workspace(
    incident_id: uuid.UUID,
    body: WorkspacePut,
    user: CurrentEditor,
    slim: bool = False,
    writer: str | None = Header(default=None, alias=WORKSPACE_WRITER_HEADER),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceOut:
    state = await _current_for_save(db, incident_id, body.base_rev)
    saved = await _save_whole(db, incident_id, body, state, user_id=user.id, writer=writer)
    # `slim=1`: only the revision goes back — the caller sent the blob and reads nothing but
    # the rev (workspaceSync · pushCurrent), and echoing it doubled the wire cost of every
    # save. Opt-in per request so an older cached PWA build keeps the full echo it was built
    # against; drop the flag once no fielded client predates 11.09.2026.
    return WorkspaceOut(workspace=None, workspace_rev=saved.workspace_rev) if slim else saved


#: A save as changes that does not lead to the blob the device means. Nothing is stored; the device
#: sends the whole blob (api/workspace · putWorkspace).
WORKSPACE_CHANGES_CODE = "workspace_changes_mismatch"


@router.put("/{incident_id}/workspace/changes", response_model=WorkspaceOut)
async def put_workspace_changes(
    incident_id: uuid.UUID,
    body: WorkspaceChangesPut,
    user: CurrentEditor,
    writer: str | None = Header(default=None, alias=WORKSPACE_WRITER_HEADER),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceOut:
    """The full save, sent as what it changes: one edit is a few hundred bytes of a blob of
    ~38 KB gzipped.

    ⚠️ Not another kind of save. The blob is rebuilt from the stored one at `base_rev`, under the
    row lock, and `check` proves that it IS the blob the device holds. From there it is the full
    PUT: the same function, with the same body. Any doubt is a 422 and nothing is stored; the
    device then sends the whole blob. So this route never has to say why a save is wrong.
    """
    state = await _current_for_save(db, incident_id, body.base_rev)
    inc = await get_incident_or_404(db, incident_id, lock=True)
    workspace = workspace_changes.rebuild(inc.map_workspace_json, body.changes, body.check)
    if workspace is None:
        logger.warning("save as changes on revision %s of %s did not fit: the device sends all", state.rev, incident_id)
        raise HTTPException(
            status_code=422,
            detail={"code": WORKSPACE_CHANGES_CODE, "message": "Änderungen passen nicht zum gespeicherten Stand"},
        )
    whole = WorkspacePut(
        workspace=workspace, base_rev=body.base_rev, edited_at=body.edited_at, save=body.save, device=body.device
    )
    saved = await _save_whole(db, incident_id, whole, state, user_id=user.id, writer=writer, inc=inc)
    return WorkspaceOut(workspace=None, workspace_rev=saved.workspace_rev)


async def _current_for_save(db: AsyncSession, incident_id: uuid.UUID, base_rev: int) -> _LiveState:
    """What an editor's save starts with: the row lock, the latch, and the 409 of a stale save."""
    # Rev-only precheck: the 404 answer this route used to open with, off the cheap int column
    # instead of the full JSONB row — and the doomed save (several tablets saving at once) is
    # refused HERE, before the full-blob SELECT and validation it would throw away. Purely an
    # optimization: the authoritative check stays the conditional UPDATE in apply_workspace_put,
    # and the success path skips no validation (the alarm-validation note above apply_workspace_put).
    # ⚠️ Under the row lock (review of #235): read open, then a close commits, then this save's
    # UPDATE — which checks the revision, not the lifecycle — would land in the closed record.
    state = await _live_state(db, incident_id, lock=True)
    await _latch_editor_opened(db, incident_id)
    if state.rev != base_rev:
        raise workspace_revision_conflict(state.rev, base_rev)
    return state


async def _save_whole(
    db: AsyncSession,
    incident_id: uuid.UUID,
    body: WorkspacePut,
    state: _LiveState,
    *,
    user_id: uuid.UUID,
    writer: str | None,
    inc: Incident | None = None,
) -> WorkspaceOut:
    """Store an editor's whole blob: what a closed Einsatz refuses, then the shared save path. The
    one body of the full save, however the blob travelled. `inc`: the row, when it is loaded."""
    if not state.lifecycle.is_open:
        # A closed Einsatz takes the record and nothing else (see `incident_closed`). The revision
        # check stays FIRST: a device a save behind merges and comes back, and only a write that
        # still changes the Tafel, the Karte or the Pläne after that is refused — a late Rapport
        # correction merged onto the current blob goes through — and so does a save whose edits
        # were all MADE before the close. Under the row lock, like the journal/audit appenders.
        inc = inc or await get_incident_or_404(db, incident_id, lock=True)
        stored = inc.map_workspace_json if isinstance(inc.map_workspace_json, dict) else {}
        closed_at = state.lifecycle.closed_at
        # compare what the save would actually STORE: the server's own parts put back first —
        # the vehicles' gps, and the board objects a build older than their kind left out
        # (review of #338: an old build's save on a closed Einsatz otherwise read as «pages
        # deleted» and was refused before the guard that keeps them ever ran)
        keep_server_gps(body.workspace, stored)
        keep_newer_board_kinds(body.workspace, stored)
        if operational_keys_changed(stored, body.workspace) and happened_after_close(body.edited_at, closed_at):
            raise incident_closed(closed_at)
    # a full blob has carried its stamp since v1: none at all is the oldest build there is
    version = schema_version_of(body.workspace.get("schemaVersion"), 1)
    return await apply_workspace_put(
        db, incident_id, body, user_id=user_id, inc=inc, writer=writer, version=version, save=body.save
    )


@router.put("/{incident_id}/workspace/trupps", response_model=WorkspaceOut)
async def put_workspace_trupps(
    incident_id: uuid.UUID,
    body: TruppsPut,
    user: CurrentAtemschutzWriter,
    writer: str | None = Header(default=None, alias=WORKSPACE_WRITER_HEADER),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceOut:
    """Save ONLY the Atemschutz roster — the one write shape an Atemschutz link is given.

    It exists because the whole-document PUT would hand a link holder the entire Einsatz: the
    Karte, the Pläne, the Einstellungen, all of it replaceable in one request by a phone that
    never renders any of it. Here the server's own blob is the base and exactly one key is
    replaced, so what a link can damage is bounded by what it can see.

    Not a weaker save: `base_rev` goes through the same conditional UPDATE as the full PUT, so
    a concurrent save on the FU tablet makes this the identical 409 (client 3-way-merges and
    retries) rather than a silent overwrite. Editors may use it too — same route, same rules —
    and only they latch `editor_opened_at`; a link session is not «the KP has this incident».
    """
    inc = await get_incident_or_404(db, incident_id, lock=True)
    # The Tafel ends with the Einsatz: no Kontakt, Druck or Austritt made AFTER the close lands in
    # the closed record (N3, 25.09.2026). An Atemschutz-LINK never gets here then — its session
    # dies with the Einsatz (auth/incident_link) — so this is the editor on the slice route.
    if not inc.is_open:
        closed_at = await current_close(db, incident_id, inc.closed_at)
        if happened_after_close(body.edited_at, closed_at):
            raise incident_closed(closed_at)
    link = is_atemschutz_link(user)
    if not link:
        await _latch_editor_opened(db, incident_id)
    new_ws = {**(inc.map_workspace_json or {}), "trupps": body.trupps}
    # The rows are validated in apply_workspace_put against the stored blob, so a new or changed
    # Trupp must pass while an unchanged legacy row (or an old malformed reminder) still rides.
    scoped = WorkspacePut.model_construct(workspace=new_ws, base_rev=body.base_rev)
    saved = await apply_workspace_put(
        db,
        incident_id,
        scoped,
        user_id=None if link else user.id,
        source=atemschutz_link_source(user) if link else "client",
        inc=inc,
        writer=writer,
        version=schema_version_of(body.schemaVersion, UNVERSIONED_SLICE_VERSION),
        save=body.save,
    )
    # Only the revision goes back: the caller sent a slice and reads nothing but the rev
    # (workspaceSync · push), and a phone on one bar has no use for the whole blob per tap.
    return WorkspaceOut(workspace=None, workspace_rev=saved.workspace_rev)


# The workspace keys the Einsatzleiter function (role ``el``, 07.09.2026) may write: the
# operational RECORD — who is here (attendance + the Zeitplan pair shifts/bands, one surface),
# what was used (mittel), what was checked (checklists), and the Rapport (reportMeta +
# Beilagen). Everything else — entities, drawings, board, building, planScale, trupps,
# cameraViews, settings — is the tactical picture and stays with the editors. Same doctrine as
# capture.py · CAPTURE_WORKSPACE_KEYS: widening this set is a deliberate decision with a doc
# change attached (docs/API.md · roles). The list lives in app/data/record_slice_keys.json, the
# file the client's RECORD_SLICE_KEYS is tested against (src/lib/api/recordSliceKeys.test.ts).
RECORD_WORKSPACE_KEYS: frozenset[str] = frozenset(
    json.loads((Path(__file__).parent.parent / "data" / "record_slice_keys.json").read_text(encoding="utf-8"))["keys"]
)

#: The crew filing's markers on the record slice (RBAC audit S4, 22.10.2026) — mirrored by
#: src/lib/api/workspaceSync.ts · CREW_FILED_SLICE_KEY. ``trupps[].crewFiled`` says whom the
#: ANWESENHEIT was told about (lib/crewFiling): a record fact the ``el`` files, kept on the Trupps
#: it may not write. The slice sends ``{trupp_id: [key, …]}``; they are UNIONED onto the stored
#: Trupps and nothing else of a Trupp is read — never stored as a key of its own. Without it an
#: el phone beside an Atemschutz-Link (no FU tablet) filed the crew again on every reload, and a
#: member the el took off the Anwesenheit came back.
RECORD_CREW_FILED_KEY = "truppCrewFiled"
_CREW_FILED_MAX = 64  # keys per Trupp: one per crew member — a bad-client guard, not a limit


def _fold_crew_filed(trupps: object, marks: object) -> object:
    """``trupps`` with ``marks`` unioned onto their ``crewFiled`` (sorted, grow-only — the shape
    every client writes). Malformed marks are ignored; so is a stored Trupp the alarm validation
    would refuse once changed (an unchanged legacy row is only kept because it is unchanged)."""
    if not isinstance(trupps, list) or not isinstance(marks, dict):
        return trupps
    out = []
    for t in trupps:
        add = marks.get(t.get("id")) if isinstance(t, dict) and isinstance(t.get("id"), str) else None
        if isinstance(add, list):
            have = t.get("crewFiled") if isinstance(t.get("crewFiled"), list) else []
            keys = sorted({k for k in [*have, *add] if isinstance(k, str) and 0 < len(k) <= 200})
            if len(keys) <= _CREW_FILED_MAX and keys != have:
                try:
                    validate_trupp(t)
                except ValueError:
                    pass
                else:
                    t = {**t, "crewFiled": keys}
        out.append(t)
    return out


@router.put("/{incident_id}/workspace/record", response_model=WorkspaceOut)
async def put_workspace_record(
    incident_id: uuid.UUID,
    body: WorkspacePut,
    user: CurrentRecordWriter,
    writer: str | None = Header(default=None, alias=WORKSPACE_WRITER_HEADER),
    db: AsyncSession = Depends(get_db),
) -> WorkspaceOut:
    """Save ONLY the record domains — the one write shape the ``el`` role has.

    Mirrors the capture endpoint's key merge: the server's own blob is the base and only
    RECORD_WORKSPACE_KEYS present in the submitted workspace are replaced, so what an ``el``
    session can change is bounded whatever its client sends — the full PUT stays editor-only
    (docs/roles-and-access.md). Same ``base_rev`` conditional UPDATE as every other save, so a
    concurrent editor makes this the identical 409, never a silent overwrite. Editors may use
    the route too, and only they latch ``editor_opened_at`` — an EL following along is not
    «the KP has this incident»."""
    inc = await get_incident_or_404(db, incident_id)
    if user.role == "editor":
        await _latch_editor_opened(db, incident_id)
    stored = inc.map_workspace_json if isinstance(inc.map_workspace_json, dict) else {}
    new_ws = {**stored, **{k: body.workspace[k] for k in RECORD_WORKSPACE_KEYS if k in body.workspace}}
    if RECORD_CREW_FILED_KEY in body.workspace and "trupps" in stored:
        new_ws["trupps"] = _fold_crew_filed(stored["trupps"], body.workspace[RECORD_CREW_FILED_KEY])
    version = schema_version_of(body.workspace.get("schemaVersion"), UNVERSIONED_SLICE_VERSION)
    # the first signature on an Einsatz an older build saved last: that build must not delete it
    if (stamp := record_slice_stamp(body.workspace, stored)) is not None:
        new_ws["schemaVersion"] = stamp
    # The incoming WorkspacePut is validated already; carrying over the editors' own keys must
    # not re-reject unchanged legacy fields (same reasoning as the trupps slice above).
    scoped = WorkspacePut.model_construct(workspace=new_ws, base_rev=body.base_rev)
    saved = await apply_workspace_put(
        db,
        incident_id,
        scoped,
        user_id=user.id,
        source="el" if user.role == "el" else "client",
        inc=inc,
        writer=writer,
        version=version,
        save=body.save,
    )
    # Only the revision goes back — the caller sent a slice and reads nothing but the rev.
    return WorkspaceOut(workspace=None, workspace_rev=saved.workspace_rev)


# The IncidentPatch fields the ``el`` role may correct — exactly the ones the «Einsatzdaten
# bearbeiten» panel sends (components/panels/EinsatzWizard · submit): the dispatch facts on the
# head of the record. Keeping the record and being unable to fix a wrong Stichwort or a wrong
# Einsatzort in it was the same half-role as a Rapport nobody may sign.
#
# The Abschluss is the EL's too (owner, 10.11.2026, EL phone sweep A2: the Einsatzleiter writes
# the Rapport, so they close the Einsatz and reopen it): `is_archived` and the `report_done_at`
# stamp the close sends with it. What stays editor-only is `status` – and creating and deleting
# an Einsatz, which are other routes. ⚠️ Keep in step with what that panel PATCHes: a field it
# sends and this set omits is a 403 on the whole save, not a partly-applied correction.
EL_META_FIELDS = frozenset(
    {"title", "type", "priority", "text", "address", "lat", "lng", "address_pin", "started_at", "is_exercise"}
)
EL_LIFECYCLE_FIELDS = frozenset({"is_archived", "report_done_at"})


@router.patch("/{incident_id}", response_model=IncidentFull)
async def patch_incident(
    incident_id: uuid.UUID, body: IncidentPatch, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> Incident:
    data = body.model_dump(exclude_unset=True)
    # Serialize the before/after decision with another close, reopen or pending alarm correction.
    inc = await get_incident_or_404(db, incident_id, lock=True)
    # An ``el`` session corrects the Einsatzdaten and closes or reopens the Einsatz, nothing else
    # (the two sets above); every other field answers with the plain editor refusal, so probing
    # this route tells an el session no more than it tells a viewer.
    if user.role != "editor" and not set(data) <= EL_META_FIELDS | EL_LIFECYCLE_FIELDS:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Bearbeiter-Berechtigung erforderlich")
    # The coordinate PAIR as it would stand after this patch — the schema checked each value, only
    # the row knows the one the body left out. Half a position is no position: the same rule as
    # create, and clearing both (the panel's ✕) stays a valid patch. Only when the body touches
    # a coordinate: a legacy half pair must not block an unrelated correction.
    if ("lat" in data or "lng" in data) and (data.get("lat", inc.lat) is None) != (data.get("lng", inc.lng) is None):
        raise HTTPException(status_code=422, detail="lat und lng müssen beide oder keine gesetzt sein")
    # Does this patch close or reopen the Einsatz? Decided here, once, and carried out by
    # `Incident.close` / `Incident.reopen`. The STATUS counts like the button, both ways: a closing
    # one used to leave a closed Einsatz with no Einsatzende, no Verlauf row and no copy in the
    # Ablage, which every place that asks for `is_archived` alone still took for running
    # (22.12.2026). A reopen reopens whatever had closed it (hunt 24.11.2026, data-consistency F4).
    archive = data.pop("is_archived", None)
    was_active = inc.status in INCIDENT_ACTIVE_STATUSES
    now_active = (data.get("status") or inc.status) in INCIDENT_ACTIVE_STATUSES
    closes = not inc.is_archived and (archive is True or (was_active and not now_active))
    reopens = not inc.is_open and (archive is False or (archive is None and now_active and not was_active))
    repeated = inc.is_archived and (archive is True or ("status" in data and not now_active))
    if repeated and inc.report_done_at and data.get("report_done_at"):
        # A repeated combined close (lost response or two tablets) acknowledges the first stamp.
        # A deliberate standalone Rapport correction retains its normal journal semantics.
        del data["report_done_at"]
    # The public demo has exactly one prepared running incident and one prepared archive.
    # Visitors may edit their contents, but changing either lifecycle leaves the next magazine
    # reader with no promised entry point (or two running incidents) until the reset. The client
    # already blocks its own Abschluss paths; this is the server-side boundary for direct API
    # calls and older clients.
    if await is_demo_deployment(db):
        lifecycle_change = (
            closes
            or reopens
            or ("report_done_at" in data and data["report_done_at"] != inc.report_done_at)
            or ("is_exercise" in data and data["is_exercise"] != inc.is_exercise)
        )
        if lifecycle_change:
            raise HTTPException(status_code=403, detail="In der Demo kann der Einsatz nicht abgeschlossen werden.")
    if reopens:
        data.pop("report_done_at", None)  # the reopen clears it, below
    open_before = inc.is_open
    status_before = inc.status
    archived_before = inc.is_archived
    exercise_before = inc.is_exercise
    report_done_before = inc.report_done_at
    # ⚠️ Snapshot BEFORE the setattr loop. Correcting the Einsatzdaten used to leave no trace at
    # all — only the Übung toggle wrote an event — so the address on a signed rapport could differ
    # from the address the crew drove to and nothing recorded that. These are the facts a
    # reconstruction needs, and the frontend already documents `meta.change` as covering «a person
    # changing the record» (lib/replay.ts); until now only one field made that true.
    before = {k: getattr(inc, k) for k in _TRACKED_META}
    guessed = data.pop("address_pin", None) == "guess"
    for k, v in data.items():
        setattr(inc, k, v)
    if guessed and inc.lat is not None and alarm_update.no_fit_for(inc, inc.address):
        # the form's geocode of an address the alerting system said no hit fits: no pin then
        inc.lat = inc.lng = None
        inc.address_pin = "no_fit"
    elif guessed and inc.lat is not None:
        inc.address_pin = "guess"  # a later «no_fit» for this address takes it back
    elif ("lat" in data or "lng" in data) and inc.address_pin == "guess":
        inc.address_pin = None  # a person's pin now – «no_fit» must not take it back
    changed = {
        k: {"from": _json_safe(before[k]), "to": _json_safe(getattr(inc, k))}
        for k in _TRACKED_META
        # ⚠️ Compared through `_numeric`, not raw: a coordinate leaves the database as `Decimal`
        # and comes back from the client as `float`, so an untouched lat/lng compared unequal to
        # itself and every save re-recorded a correction that never happened. Datetimes stay
        # datetimes — the same instant written in another UTC offset must still compare equal.
        if k in data and _numeric(getattr(inc, k)) != _numeric(before[k])
    }
    if changed:
        # what the save took from a pending «Alarm aktualisiert» is the alarm's value, not a hand
        # edit – recorded under that module's source, so its next follow-up is taken normally
        taken = alarm_update.taken_in_form(inc, changed)
        for source, fields in (
            ("einsatzdaten", {k: v for k, v in changed.items() if k not in taken}),
            (alarm_update.SOURCE, {k: v for k, v in changed.items() if k in taken}),
        ):
            if fields:
                await audit.append_event(
                    db,
                    incident_id=inc.id,
                    op_type="meta.change",
                    source=source,
                    user_id=user.id,
                    payload={"fields": fields},
                )
        # a pending «Alarm aktualisiert» is re-diffed against the corrected Einsatz (app/alarm_update)
        await alarm_update.after_edit(db, inc)
    if data.get("started_at") is not None:
        # A correction in the Einsatzdaten panel is a human asserting the Alarmierungszeit —
        # it overrides whatever the alerting system said, and it upgrades an unknown
        # (server-default) time to a known one.
        inc.started_at_source = "manual"
    if data.get("is_exercise") is False:
        # Marked real once, never cheaply deletable again — even if it is flipped back to Übung
        # (models · Incident.exercise_since_creation).
        inc.exercise_since_creation = False
    if "is_exercise" in data and data["is_exercise"] != exercise_before:
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="meta.change",
            source="status",
            user_id=user.id,
            payload={"exercise": data["is_exercise"]},
        )
        await kp_rueck_send.enqueue(db, inc)
        await kp_rueck_link.no_link_here(db, inc.id, inc.is_exercise)
    if "report_done_at" in data and data["report_done_at"] != report_done_before:
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="status.change",
            source="status",
            user_id=user.id,
            payload={"report_done": data["report_done_at"] is not None},
        )
        if data["report_done_at"] is not None:
            from .journal import append_system_row

            # A re-completion after late corrections self-documents: the journal shows when
            # each Rapport version was declared complete.
            # (a reopen clears report_done_at, so an earlier close is what says «again» – not
            # `closed_at`, which FireHub's reported end stamps on a running Einsatz)
            # ⚠️ «ersetzt frühere Version» only when a NEW paper exists (owner pick UX journeys
            # B3·18, 25.11.2026): a walker re-closed over the PDF of before the Nachtrag, and this
            # row claimed a version that was never made.
            again = report_done_before is not None or inc.last_closed_at is not None
            text = (
                "Rapport abgeschlossen"
                if not again
                else "Rapport erneut abgeschlossen (ersetzt frühere Version)"
                if _paper_since(inc, inc.last_closed_at or report_done_before)
                else "Rapport erneut abgeschlossen"
            )
            await append_system_row(db, inc.id, icon="check", text=text)
    # Only now: the Rapport row above asks for the close BEFORE this one, and written after the
    # Einsatzende it would print as a Nachtrag.
    if closes:
        inc.close(datetime.now(UTC))
    elif reopens:
        inc.reopen()
    if inc.status != status_before:
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="status.change",
            source="status",
            user_id=user.id,
            payload={"from": status_before, "to": inc.status},
        )
    if inc.is_archived != archived_before:
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="status.change",
            source="status",
            user_id=user.id,
            payload={"archived": inc.is_archived},
        )
    # Both transitions self-document in the journal, so a record read weeks later explains its own
    # gap; the devices read the reopen row to restart the Atemschutz clocks (lib/reopenClocks).
    if closes or reopens:
        from .journal import append_system_row

        if closes:
            await append_system_row(db, inc.id, icon="flag", text="Einsatz abgeschlossen", lifecycle="closed")
        else:
            if report_done_before is not None:
                await audit.append_event(
                    db,
                    incident_id=inc.id,
                    op_type="status.change",
                    source="status",
                    user_id=user.id,
                    payload={"report_done": False, "reopened": True},
                )
            await append_system_row(
                db, inc.id, icon="undo", text="Einsatz wiedereröffnet (Nachtrag)", lifecycle="reopened"
            )
    # Self-reported crew positions live exactly as long as the Einsatz does — the promise
    # made on the phone when someone opted in. The link session that fed them is already
    # dead at this point (`_incident_still_open`), so the rows would only sit there going
    # stale; drop them the moment the Einsatz stops being open, by any of the three routes
    # that end it. Reopening a closed Einsatz does NOT resurrect them: the phones start
    # reporting again on their own, and inventing positions nobody currently vouches for
    # would be worse than an empty layer.
    # The Einsatz-Ablage (docs/incident-archive.md): a close – or an Übung marked real once it is
    # closed – owes the station's SharePoint a copy. One outbox row in THIS transaction, never a
    # Graph call: the close is as fast as before and works the same with SharePoint down.
    if incident_archive.is_filed(inc) and (not archived_before or exercise_before):
        await incident_archive.enqueue(db, inc.id)
    if not inc.is_open:
        from ..models import PersonPosition

        await execute_dml(db, delete(PersonPosition).where(PersonPosition.incident_id == inc.id))
    # A close (or a reopen) does not move the workspace revision, so wake the devices parked on
    # it: their poll answers with the lifecycle (`_lifecycle_headers`), and that is how the OTHER
    # phone and the tablet learn within a second that this Einsatz is over (N3, 25.09.2026).
    if inc.is_open != open_before:
        live_wait.notify_after_commit(db, live_wait.workspace_topic(inc.id))
    await db.flush()
    await db.refresh(inc)
    return inc


# --- «Alarm aktualisiert» (app/alarm_update) -----------------------------------------------
# The crew's three answers to a pending Divera update, and «Zeigen» after a hide. The record writers, like the Einsatzdaten
# panel the update belongs to (EL_META_FIELDS). Each writes its own Verlauf row server-side, so
# every device and the Rapport show the one decision. Online only: the row's buttons say so.

NO_ALARM_UPDATE = "Keine Alarm-Aktualisierung offen"


async def _alarm_update_target(db: AsyncSession, incident_id: uuid.UUID) -> Incident:
    # locked: two devices answering at once must not both take, or take and hide
    inc = await get_incident_or_404(db, incident_id, lock=True)
    if inc.is_archived:
        raise HTTPException(status_code=409, detail="Einsatz ist archiviert")
    return inc


@router.post("/{incident_id}/alarm-update/accept", response_model=IncidentFull)
async def accept_alarm_update(
    incident_id: uuid.UUID,
    user: CurrentRecordWriter,
    body: AlarmUpdateAccept | None = None,
    db: AsyncSession = Depends(get_db),
) -> Incident:
    """Take the pending update: every changed field nobody edited by hand, or `fields`."""
    inc = await _alarm_update_target(db, incident_id)
    if not await alarm_update.accept(db, inc, body.fields if body else None, user.id):
        raise HTTPException(status_code=409, detail=NO_ALARM_UPDATE)
    await db.flush()
    await db.refresh(inc)
    return inc


@router.post("/{incident_id}/alarm-update/dismiss", response_model=IncidentFull)
async def dismiss_alarm_update(
    incident_id: uuid.UUID, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> Incident:
    """✕ on the row: hidden for every device of this Einsatz, not just the one that tapped."""
    inc = await _alarm_update_target(db, incident_id)
    if not await alarm_update.dismiss(db, inc, user.id):
        raise HTTPException(status_code=409, detail=NO_ALARM_UPDATE)
    await db.flush()
    await db.refresh(inc)
    return inc


@router.post("/{incident_id}/alarm-update/show", response_model=IncidentFull)
async def show_alarm_update(
    incident_id: uuid.UUID, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> Incident:
    """«Zeigen» on the strip a ✕ left: the update pending again, for every device."""
    inc = await _alarm_update_target(db, incident_id)
    if not await alarm_update.show(db, inc, user.id):
        raise HTTPException(status_code=409, detail=NO_ALARM_UPDATE)
    await db.flush()
    await db.refresh(inc)
    return inc


@router.post("/{incident_id}/alarm-update/undo", response_model=IncidentFull)
async def undo_alarm_update(
    incident_id: uuid.UUID, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> Incident:
    """«Rückgängig» after a take: the overwritten values back, the update pending again."""
    inc = await _alarm_update_target(db, incident_id)
    if not await alarm_update.undo(db, inc, user.id):
        raise HTTPException(status_code=409, detail=NO_ALARM_UPDATE)
    await db.flush()
    await db.refresh(inc)
    return inc


# --- The live link to KP Rück (app/kp_rueck_link) --------------------------------------------


@router.post("/{incident_id}/kp-rueck-link", status_code=status.HTTP_204_NO_CONTENT)
async def decide_kp_rueck_link(
    incident_id: uuid.UUID, body: KpRueckLinkDecision, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> None:
    """«Verbindung lösen» and «Wieder verbinden», for every device. KP Rück hears it on the next tick."""
    await get_incident_or_404(db, incident_id)
    if not kp_rueck_link.enabled() or not await kp_rueck_link.decide(db, incident_id, released=body.released):
        raise HTTPException(status_code=409, detail="Nicht mit KP Rück verbunden")


@router.put("/{incident_id}/kp-rueck-link/derived", status_code=status.HTTP_204_NO_CONTENT)
async def note_kp_rueck_derived(
    incident_id: uuid.UUID, body: KpRueckLinkDerived, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> None:
    """What a device derives for KP Rück: the Rapport's missing details and the Einsatzleiter on the Lage."""
    await get_incident_or_404(db, incident_id)
    if kp_rueck_link.enabled():
        await kp_rueck_link.note_derived(db, incident_id, report_open=body.report_open, leader=body.leader)


@router.get("/{incident_id}/kp-rueck-link", response_model=KpRueckDetails | None)
async def read_kp_rueck_details(
    incident_id: uuid.UUID, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> KpRueckDetails | None:
    """What KP Rück says about the Einsatz. Names and a number: only for who writes the record."""
    return await kp_rueck_link_fields.details(db, await get_incident_or_404(db, incident_id))


@router.post("/{incident_id}/kp-rueck-link/answer", status_code=status.HTTP_204_NO_CONTENT)
async def answer_kp_rueck(
    incident_id: uuid.UUID, body: KpRueckAnswer, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> None:
    """One tap on KP Rück's address or contact; 409 when the question is another one by now, or was answered."""
    inc = await get_incident_or_404(db, incident_id, lock=True)
    source = "el" if user.role == "el" else "client"
    if not await kp_rueck_link_fields.answer(
        db, inc, body.field, rev=body.rev, take=body.take, user_id=user.id, source=source
    ):
        raise HTTPException(status_code=409, detail="Das wurde inzwischen geändert – bitte neu prüfen")


@router.post("/{incident_id}/kp-rueck-link/photos/{photo_id}", status_code=status.HTTP_204_NO_CONTENT)
async def take_kp_rueck_photo(
    incident_id: uuid.UUID, photo_id: uuid.UUID, user: CurrentRecordWriter, db: AsyncSession = Depends(get_db)
) -> None:
    """Put a photo of KP Rück into the Verlauf; 409 when KP Rück took it back. Tapped twice, it is one row."""
    if not await kp_rueck_link_fields.take_photo(db, await get_incident_or_404(db, incident_id, lock=True), photo_id):
        raise HTTPException(status_code=409, detail="Das Foto ist in KP Rück nicht mehr da")


# The one accepted maintenance exception is whole-incident hard deletion through `/admin`:
# `DELETE /api/incidents/{id}` is deployment-admin-only, and a real Einsatz must already be
# archived (an Übung may be deleted in any state). It deliberately removes the full record and
# its audit chain, so do not widen this to editors, individual production rows, or a mutable
# history shortcut. Revisit external deletion evidence/retention policy before offering managed
# hosting; the current trust boundary is one station operating its own deployment.
async def _release_attached_alarms(db: AsyncSession, inc: Incident) -> None:
    """A deleted Übung hands the alarms ATTACHED to it back to the pool (Astra hunt kp-front-3,
    12.12.2026): a real alarm attached to the drill by mistake reappears as a new alarm instead of
    staying taken by nothing (the foreign key only goes NULL). An alarm that has its own Einsatz
    already (opened and then attached by a race, Sol r3 S1) points back to that Einsatz instead –
    in the pool, its «Öffnen» would hit that Einsatz's source reference. The alarm the drill was
    opened FROM goes with it – that alarm was the drill."""
    from ..models import DiveraEmergency

    ref = inc.source_ref or ""
    own = int(ref) if inc.source == "divera" and ref.isdigit() else inc.divera_id
    q = select(DiveraEmergency).where(DiveraEmergency.taken_incident_id == inc.id)
    if own is not None:
        q = q.where(DiveraEmergency.divera_id != own)
    for em in (await db.execute(q)).scalars():
        opened = await find_by_source_ref(db, "divera", str(em.divera_id))
        em.taken_incident_id = opened.id if opened is not None else None
        em.is_taken = opened is not None


@router.delete("/{incident_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_incident(
    incident_id: uuid.UUID,
    _actor: EditorOrAdmin,
    db: AsyncSession = Depends(get_db),
    admin_session: str | None = Cookie(default=None),
) -> None:
    """Hard delete. Child rows (journal, audit chain, people, media, snapshots) go via FK CASCADE;
    their storage blobs are removed best-effort after the database commit.

    TWO doors, because they answer different questions:

    · **Übungen** — any editor, any time. An exercise is not an operational record; it exists to
      be thrown away, and needing an admin for it would make the tidy-up cost more than the
      exercise. That is the whole point of the flag, and a Wehr that cannot clear its own
      practice runs stops marking them as practice runs. A viewer still cannot (403).
      «Übung» here means CREATED as one and never marked real since
      (``exercise_since_creation``) — a real Einsatz someone marked Übung later is a real
      Einsatz for this door.

    ⚠️ The door is ``EditorOrAdmin``, not ``CurrentEditor``: the Verwaltung's own incident list
      offers this button, and /admin is reached with an ADMIN cookie that need not be
      accompanied by an editor login. Requiring both made that control fail for exactly the
      person the Verwaltung exists for.

    · **Real Einsätze** — an ADMIN session, and only once the Einsatz is ARCHIVED. Deleting one
      destroys an Einsatzakte: the Verlauf, the hash-chained audit trail, the Anwesenheit, every
      photo and voice memo. That is a legal record, so it takes the same key as the Verwaltung
      and it cannot happen to something still running — the archive step is the operator saying
      the Einsatz is over, and it is the only moment at which «löschen» is a decision rather than
      an accident. (Was a flat 403 before, which left a real Einsatz — a mistaken duplicate, a
      test alarm taken in earnest — undeletable by anybody.)

    ⚠️ The deletion is logged at WARNING before it happens, because the audit chain that would
    otherwise record it is one of the things being deleted.
    """
    # locked: an attach landing while this delete runs waits, and then finds no Einsatz – the
    # release below cannot miss its alarm (Sol r1 S1)
    inc = await get_incident_or_404(db, incident_id, lock=True)
    if await is_demo_deployment(db):
        raise HTTPException(status_code=403, detail="In der Demo können Einsätze nicht gelöscht werden.")
    # ⚠️ `exercise_since_creation`, not `is_exercise`: the flag is an Einsatzdaten field, so
    # «flip to Übung, then delete» used to hard-delete a real Einsatz without the key (RBAC audit
    # S1, 22.10.2026). A real Einsatz marked Übung later takes the admin door like any other.
    if not (inc.is_exercise and inc.exercise_since_creation):
        if not await _admin_session_valid(admin_session):
            raise HTTPException(
                status_code=403,
                detail="Nur als Übung angelegte Einsätze können gelöscht werden — ein echter Einsatz braucht die Verwaltung",
            )
        if not inc.is_archived:
            raise HTTPException(
                status_code=409, detail="Einsatz zuerst abschliessen — ein laufender Einsatz kann nicht gelöscht werden"
            )
        logger.warning(
            "ADMIN DELETE of a real incident %s (%r, started %s, archived=%s) — Verlauf, Prüfkette, "
            "Anwesenheit und Medien gehen mit.",
            inc.id,
            inc.title,
            inc.started_at,
            inc.is_archived,
        )
    from ..models import IncidentArchiveReport, Media, WorkspaceSnapshot

    keys = (
        list((await db.execute(select(Media.storage_key).where(Media.incident_id == incident_id))).scalars())
        + list(
            (
                await db.execute(
                    select(WorkspaceSnapshot.storage_key).where(WorkspaceSnapshot.incident_id == incident_id)
                )
            ).scalars()
        )
        # the Einsatz-Ablage's kept Rapport-PDF (its SharePoint copy stays: nothing remote is deleted)
        + list(
            (
                await db.execute(
                    select(IncidentArchiveReport.storage_key).where(IncidentArchiveReport.incident_id == incident_id)
                )
            ).scalars()
        )
    )
    for key in keys:
        storage.delete_after_commit(db, key)
        # Cached waveform peaks ride next to the blob. It is harmless to queue the key for
        # photos/snapshots too: delete is deliberately idempotent for absent files.
        storage.delete_after_commit(db, key + ".peaks.json")
        # …and the list/marker thumbnail (api/media · _thumb_key). Same reasoning: delete is
        # idempotent for absent files, so queueing it for audio and snapshots costs nothing.
        storage.delete_after_commit(db, key + ".thumb.jpg")
        # …and a photo's Tafel page rendition (api/media · page_key), by the same reasoning.
        storage.delete_after_commit(db, key + ".page.jpg")
    # any Übung, the admin's door included (Sol r1 S4): an alarm attached to a drill is not the drill
    if inc.is_exercise:
        await _release_attached_alarms(db, inc)
    await kp_rueck_link.no_link_here(db, inc.id)
    await db.delete(inc)
    await db.flush()
