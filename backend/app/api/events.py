"""Audit events: client tactical-event ingest, chronological read, chain verification.

Capture substrate (sub-phase A). The reconstruction/scrubber UI consumes these once
sub-phase B ships; the read + verify endpoints exist now so the chain is inspectable.
"""

import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import audit, vehicle_presence
from ..auth.dependencies import (
    CurrentAppendWriter,
    CurrentUser,
    atemschutz_link_source,
    is_atemschutz_link,
    is_link_session,
    is_view_link,
)
from ..auth.incident_link import _Denied
from ..database import get_db
from ..incident_service import INCIDENT_NOT_FOUND, happened_after_close, incident_closed, incident_lifecycle
from ..link_people import for_reader
from ..models import Incident, IncidentEvent, WorkspaceSnapshot
from ..schemas import EventBatchIn, EventOut, SnapshotOut, VehicleSampleOut
from ..storable_body import StorableRoute

router = APIRouter(prefix="/incidents", tags=["events"], route_class=StorableRoute)

# Same batch bound as the journal twin (api/journal · MAX_BATCH): the chain is appended row
# by row inside one transaction, so an unbounded batch holds the incident lock for its whole
# length. The per-row payload cap lives in the schema (EventIn), like the journal's.
MAX_BATCH = 500


async def _ensure(db: AsyncSession, incident_id: uuid.UUID) -> None:
    exists = (await db.execute(select(Incident.id).where(Incident.id == incident_id))).scalar_one_or_none()
    if exists is None:
        raise HTTPException(status_code=404, detail=INCIDENT_NOT_FOUND)


@router.get("/{incident_id}/events", response_model=list[EventOut])
async def list_events(
    incident_id: uuid.UUID,
    user: CurrentUser,
    from_: datetime | None = None,
    to: datetime | None = None,
    db: AsyncSession = Depends(get_db),
):
    await _ensure(db, incident_id)
    q = select(IncidentEvent).where(IncidentEvent.incident_id == incident_id)
    if from_ is not None:
        q = q.where(IncidentEvent.occurred_at >= from_)
    if to is not None:
        q = q.where(IncidentEvent.occurred_at <= to)
    q = q.order_by(IncidentEvent.seq.asc())
    events = [EventOut.model_validate(e) for e in (await db.execute(q)).scalars()]
    if is_link_session(user):  # no account UUIDs off the station; nothing in the app reads them
        events = [e.model_copy(update={"user_id": None}) for e in events]
    return events


# The event vocabulary the ``el`` role may append — the record domains its workspace slice
# writes (incidents.py · RECORD_WORKSPACE_KEYS) plus what record-keeping emits alongside: the
# journal echo, Wiedervorlagen, and the weather stamp the Rapport prints. Prefix-matched so
# new ops inside a domain need no list edit; a new DOMAIN is the same deliberate decision as
# widening the workspace allowlist. ⚠️ Keep in step with what the frontend's canWriteRecord
# surfaces emit — one refused op_type 403s the whole batch and wedges the outbox behind it.
# The frontend MIRRORS this tuple (src/lib/eventScope.ts · EL_EVENT_PREFIXES, 24.09.2026) so
# it never queues what an `el` cannot write; eventScope.test.ts fails if the two drift.
EL_EVENT_PREFIXES = (
    "attendance.",
    "checklist.",
    "mittel.",
    "report.",
    "journal.",
    "reminder.",
    "weather.",
    # the Zeitplan — ``shifts``/``bands`` are record keys, so an ``el`` plans shifts, and
    # since 18.09.2026 the Zeitplan is on the one undo timeline: its ``shift.undo`` would
    # otherwise 403 the whole batch the first time an Einsatzleiter pressed ↶.
    "shift.",
)


#: Events only the SERVER emits (24.09.2026): the weather at an active Einsatz is observed by the
#: scheduler every 10 min (app/observations, id `wx:<incident>:<observed_at>`). A device still
#: running the previous build emits its own `weather.observe` per reading — up to five copies of
#: one reading in the Übung of 23.09.2026. Acknowledged and dropped here, so a mixed-version day
#: carries one reading per observation: the server's. Similarly only a committed workspace
#: write can record a revision and invalidate the poster's attendance undo.
SERVER_OBSERVED_OPS = frozenset({"weather.observe", "workspace.save"})


def _el_event_ok(op_type: str) -> bool:
    return op_type.startswith(EL_EVENT_PREFIXES)


@router.post("/{incident_id}/events", response_model=list[EventOut], status_code=201)
async def ingest_events(
    incident_id: uuid.UUID, body: EventBatchIn, user: CurrentAppendWriter, db: AsyncSession = Depends(get_db)
):
    """Flush a batch of client tactical events (entity.*, draw.*, layer.toggle, undo, redo).

    Server assigns seq + recorded_at + chain hash; client supplies occurred_at (scene
    wall-clock, possibly buffered offline).

    Editors write the whole vocabulary. An ATEMSCHUTZ-link session writes `atemschutz.*` and
    nothing else, and its rows carry `source="atemschutz-link"` rather than "client" — the
    chain has to record that this came from a phone at the Eingang, not from the FU tablet.
    An ``el`` session (07.09.2026) writes the RECORD vocabulary only — the audit chain feeds
    the replay's tactical reconstruction, so a fake `entity.edit` from a role that cannot
    write entities must never enter it. Any other op_type is the generic refusal, not a 422
    (no probing).
    """
    if len(body.events) > MAX_BATCH:
        raise HTTPException(status_code=422, detail=f"Batch zu gross (max. {MAX_BATCH})")
    await _ensure(db, incident_id)
    link = is_atemschutz_link(user)
    if link and any(not e.op_type.startswith("atemschutz.") for e in body.events):
        raise _Denied()
    if not link and user.role == "el" and any(not _el_event_ok(e.op_type) for e in body.events):
        raise _Denied()
    # Check permissions on the whole request, then ignore server-only events for both
    # lifecycle validation and append. They cannot block a correction after the close.
    events = [e for e in body.events if e.op_type not in SERVER_OBSERVED_OPS]
    # A CLOSED Einsatz takes the record vocabulary and nothing else — the same line as the `el`
    # role's (N3, 25.09.2026; see incident_service · `incident_closed`): no `atemschutz.contact`, no
    # `atemschutz.alarm`, no Karte edit lands in it after the Abschluss. Checked under the row
    # lock the chain append takes next, and only for a batch that holds such an op.
    # An event that HAPPENED before the close is recorded, and one the chain already holds (a
    # retry) is the idempotent answer it always was; only a new one from after the close is not.
    live = [e for e in events if not _el_event_ok(e.op_type)]
    if live:
        lifecycle = await incident_lifecycle(db, incident_id, lock=True)
        if not lifecycle.is_open:
            ids = [e.client_id for e in live if e.client_id]
            stored = (
                set(
                    (
                        await db.execute(
                            select(IncidentEvent.client_id).where(
                                IncidentEvent.incident_id == incident_id, IncidentEvent.client_id.in_(ids)
                            )
                        )
                    ).scalars()
                )
                if ids
                else set()
            )
            if any(
                not (e.client_id and e.client_id in stored) and happened_after_close(e.occurred_at, lifecycle.closed_at)
                for e in live
            ):
                raise incident_closed(lifecycle.closed_at)
    # A batch is one transaction, and `audit.append_event` takes the incident row before it
    # computes a seq — so this flush landing at the same moment as another appender (a second
    # device flushing, a status webhook) waits for it instead of colliding on
    # uq_incident_events_seq, which is what a 500 on somebody's phone mid-Einsatz used to be.
    out = []
    for e in events:
        try:
            ev = await audit.append_event(
                db,
                incident_id=incident_id,
                op_type=e.op_type,
                source=atemschutz_link_source(user) if link else "el" if user.role == "el" else "client",
                payload=e.payload,
                user_id=None if link else user.id,
                occurred_at=e.occurred_at,
                client_id=e.client_id,
            )
        except audit.EventIdentityConflictError as exc:
            raise HTTPException(
                status_code=409, detail="Ereignis-ID bereits für einen anderen Eintrag verwendet"
            ) from exc
        out.append(ev)
    return out


@router.get("/{incident_id}/snapshot", response_model=SnapshotOut)
async def snapshot_at(
    incident_id: uuid.UUID,
    user: CurrentUser,
    at: datetime,
    db: AsyncSession = Depends(get_db),
) -> SnapshotOut:
    """Nearest workspace snapshot with occurred_at <= `at` — the replay fold anchor.

    Read-only; any authenticated user. Returns found=false (no workspace) when every
    snapshot is in the future, so the client folds from an empty earliest state.
    """
    await _ensure(db, incident_id)
    snap, blob = await audit.load_snapshot_at(db, incident_id, at)
    # the anchor's interval ends where the next snapshot begins (hunt 24.11.2026, performance F2)
    later = select(func.min(WorkspaceSnapshot.occurred_at)).where(
        WorkspaceSnapshot.incident_id == incident_id,
        WorkspaceSnapshot.occurred_at > (snap.occurred_at if snap is not None else at),
    )
    next_at = (await db.execute(later)).scalar_one_or_none()
    if snap is None:
        return SnapshotOut(found=False, next_at=next_at)
    if is_view_link(user):
        blob = for_reader(blob)
    return SnapshotOut(found=True, occurred_at=snap.occurred_at, seq_at=snap.seq_at, workspace=blob, next_at=next_at)


@router.get("/{incident_id}/samples", response_model=list[VehicleSampleOut])
async def samples(
    incident_id: uuid.UUID,
    _user: CurrentUser,
    from_: datetime | None = None,
    to: datetime | None = None,
    db: AsyncSession = Depends(get_db),
) -> list[VehicleSampleOut]:
    """Vehicle GPS samples in the window (for the vehicle replay), each with the name its
    tracker had on the live feed (`vehicle_presence · names_seen`) – the rows themselves carry
    only the device id."""
    await _ensure(db, incident_id)
    rows = await audit.samples_in_window(db, incident_id, from_, to)
    names = await vehicle_presence.names_seen(db, incident_id) if rows else {}
    return [VehicleSampleOut.model_validate(r).model_copy(update={"device_name": names.get(r.device_id)}) for r in rows]


@router.get("/{incident_id}/state")
async def state_at(
    incident_id: uuid.UUID,
    _user: CurrentUser,
    at: datetime,
    db: AsyncSession = Depends(get_db),
) -> dict:
    """Server-side convenience reconstruction at `at`: nearest snapshot + events since.

    The scrubber folds locally per-frame (fetching snapshot+events once); this single
    round-trip is for non-interactive consumers (export, debugging). Read-only.
    """
    await _ensure(db, incident_id)
    return await audit.reconstruct_state(db, incident_id, at)


@router.get("/{incident_id}/verify")
async def verify(incident_id: uuid.UUID, _user: CurrentUser, db: AsyncSession = Depends(get_db)) -> dict:
    await _ensure(db, incident_id)
    return await audit.verify_chain(db, incident_id)
