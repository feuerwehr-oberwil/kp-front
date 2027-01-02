"""Generic alarm intake: `POST /api/alarms` for non-Divera alerting systems.

Any upstream (canton dispatch, pager gateway, a curl script) POSTs an alarm and gets an
auto-opened incident back. That is now what every intake path does — the Divera poll and
webhook opened theirs behind a config flag and a human take until 2026-08-02, and this
endpoint's unconditional behaviour is the one the others were moved to, not the exception.
Idempotent on (source, source_id): a retried webhook returns the existing incident.
Fail-closed like the Divera webhook: no ALARM_WEBHOOK_SECRET → 403.
"""

import hashlib
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response, status
from fastapi.responses import FileResponse
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from .. import (
    alarm_update,
    audit,
    kp_rueck_link,
    kp_rueck_link_fields,
    kp_rueck_send,
    live_link,
    storage,
    workspace_changes,
)
from ..alarms import (
    HANDOVER_ROW_PREFIX,
    create_incident_from_alarm,
    find_by_source_ref,
    free_pool_row_or_holder,
    incident_for_divera_alarm,
    is_demo_deployment,
    lock_alarm_identity,
    lock_alarm_opening,
)
from ..auth.secret_token import SecretGate
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import dialect_insert, execute_dml, get_db
from ..deployment_config import read_config
from ..live_wait import notify_after_commit, workspace_topic
from ..models import DiveraEmergency, Incident, JournalEntry
from ..push import notify_new_alarm
from ..schemas import MAX_DIVERA_ID, RESERVED_ALARM_SOURCES, AlarmIn, AlarmOut, MilestonesIn, MilestonesOut
from ..vehicle_presence import parse_time

router = APIRouter(prefix="/alarms", tags=["alarms"])


#: The gate every non-Divera intake shares — FireHub (api/firehub.py) imports this very
#: constant, because it is the same secret and therefore has to be the same two answers.
#: Fail-closed: with no secret configured anyone could open incidents remotely, so setting
#: ALARM_WEBHOOK_SECRET is the deployment's opt-in to generic intake.
ALARM_INTAKE = SecretGate(
    query_param="secret",
    disabled_detail="Alarm-Intake deaktiviert (ALARM_WEBHOOK_SECRET nicht gesetzt)",
    invalid_detail="Ungültiges Webhook-Secret",
)

#: The live link's own gate: the alarm secret makes alarms and never changes an Einsatz.
LINK_GATE = SecretGate(disabled_detail="Verbindung zu KP Rück deaktiviert", invalid_detail="Ungültiges Secret")


def _check_secret(request: Request, header_token: str | None) -> None:
    """⚠️ Preceded by ``await load_credentials(db)`` at every call site — the secret is now
    settable from /admin and must be live on the next request, not the next restart."""
    ALARM_INTAKE.check_request(credential("alarm_webhook_secret"), request, header_token)


@router.post("", response_model=AlarmOut, status_code=201)
async def intake(
    payload: AlarmIn,
    request: Request,
    response: Response,
    x_webhook_secret: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Receive an alarm. Secret via ?secret= or X-Webhook-Secret (same convention as the
    Divera webhook). Returns 201 with the new incident id, or 200 with the existing one
    when the same (source, source_id) was already delivered."""
    await load_credentials(db)
    _check_secret(request, x_webhook_secret)
    if payload.source in RESERVED_ALARM_SOURCES:
        raise HTTPException(
            status_code=422,
            detail=f"source '{payload.source}' ist reserviert (Divera nutzt die eigene Integration)",
        )

    own = (payload.source, payload.source_id) if payload.source_id is not None else None
    if own is not None:
        await lock_alarm_identity(db, *own)
    await lock_alarm_opening(db)
    # ⚠️ The upstream alarm's lock is NOT taken (Sol r2 S1): a Divera poll holds that alarm's lock
    # and the Einsatz it updates, and a hand-over holding it while it writes its row to that
    # Einsatz could deadlock with it. A hand-over that would OPEN an Einsatz claims the Divera
    # alarm's pool row instead (`_claim_divera_alarm`), and the pool's unique index decides.
    upstream = (
        (payload.upstream_source, payload.upstream_id)
        if payload.upstream_source is not None and payload.upstream_id is not None
        else None
    )

    # A retry of a hand-over lands where the first one did, whatever upstream pair it names now
    # (kp-rueck builder's Sol r2/r3 S8): its answer may have been lost, and the card's alarm
    # merged in or out meanwhile. Found by the first one's Verlauf row, under the sender's lock.
    if own is not None:
        earlier = await _incident_handed_over(db, payload)
        if earlier is not None:
            await _offer_address(db, earlier, payload)
            response.status_code = status.HTTP_200_OK
            return AlarmOut(incident_id=earlier.id, created=False)

    # ⚠️ A HAND-OVER of an alarm this app holds already (hunt 11.12.2026, kp-front-X1). Both apps
    # poll the same Divera account: KP Front opened its Einsatz for the alarm, and KP Rück's «An KP
    # Front übergeben» on the same card opened a second one – a second «Neuer Einsatz» push, the
    # vehicle times on the first, the FU possibly in the second. With the upstream identity the
    # hand-over lands on the Einsatz that holds it, and the Verlauf says it was handed over.
    # Checked BEFORE the sender's own identity (Sol r1 S1): a replay of a hand-over that opened a
    # duplicate before this fix lands on the Einsatz that holds the alarm, not on the duplicate.
    if upstream is not None:
        held = await _incident_for_upstream(db, *upstream)
        if held is not None:
            await _note_handover(db, held.id, payload)
            await _offer_address(db, held, payload)
            response.status_code = status.HTTP_200_OK
            return AlarmOut(incident_id=held.id, created=False)

    # Only dedupe when the sender gave us an id to dedupe ON. `source_id` is optional now
    # (KP Rück always allowed it to be), and matching on None would collapse every
    # id-less alarm from one source into the first one ever received.
    if own is not None:
        existing = await find_by_source_ref(db, *own)
        if existing is not None:
            # a repeat of a card entered by hand, without an upstream alarm (Sol r1 S1 on X6)
            await _offer_address(db, existing, payload)
            response.status_code = status.HTTP_200_OK
            return AlarmOut(incident_id=existing.id, created=False)

    # ⚠️ …and a hand-over that comes FIRST (Astra hunt wave 2, 12.12.2026 – the owner: alarms are
    # always joined): KP Rück hands over a Divera card before this app opened that alarm, or
    # while its poll is opening it. The hand-over takes the alarm's pool row, so the poll finds
    # it taken and opens no second Einsatz; its milestones follow the row here.
    divera_id = _divera_id(*upstream) if upstream is not None else None
    claim: DiveraEmergency | None = None
    if divera_id is not None:
        claim, held = await _claim_divera_alarm(db, divera_id, payload)
        if held is not None:
            await _note_handover(db, held.id, payload)
            await _offer_address(db, held, payload)
            response.status_code = status.HTTP_200_OK
            return AlarmOut(incident_id=held.id, created=False)

    inc = await create_incident_from_alarm(
        db,
        source=payload.source,
        source_ref=payload.source_id,
        source_number=payload.number,
        title=payload.title,
        text=payload.text,
        address=payload.address,
        lat=payload.lat,
        lng=payload.lng,
        type_=payload.type,
        priority=payload.priority,
        started_at=payload.started_at,
    )
    # A hand-over that opens its own Einsatz marks it too: a retry naming an alarm another
    # Einsatz holds by then still lands here, where the first one did (CodeRabbit on #986).
    if upstream is not None and own is not None:
        await _note_handover(db, inc.id, payload)
    if _is_handover(payload):
        await alarm_update.note_handover_opened(db, inc, _handover_row_id(payload), payload)
    if claim is not None:
        from ..webhooks import notify_alarm_attached  # lazy, as in api/divera · attach

        claim.is_taken = True
        claim.taken_incident_id = inc.id
        # the Divera alarm routes here now: a receiver holding its milestones learns it at once,
        # not on its next retry – the creation event names only the sender's card (Sol r1 S3)
        await notify_alarm_attached(db, inc, "divera", str(claim.divera_id))
        # …and the Divera alarm is this Einsatz's own: its later updates come as «Alarm
        # aktualisiert» (alarm_update · owns_alarm), unlike an attached Nachalarm (Sol r2 S1)
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="divera.update",
            source="divera",
            payload={"divera_id": claim.divera_id, "opened": True},
        )
    await notify_new_alarm(db, tag=f"alarm-{payload.source}-{payload.source_id}", target=None)
    return AlarmOut(incident_id=inc.id, created=True)


@router.post("/link", response_model=live_link.Answer)
async def follow_kp_rueck(
    envelope: live_link.Envelope,
    x_webhook_secret: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> live_link.Answer:
    """The live link (docs/LIVE-LINK.md): KP Rück says what one of its cards holds now. A repeat or a
    late envelope changes nothing. 404 while ``KP_RUECK_LINK`` is off, as from a version without the
    link, so KP Rück asks again much later. Its secret is the link's own, in the header only."""
    if envelope.sender != live_link.RUECK or not kp_rueck_link.enabled() or await is_demo_deployment(db):
        raise HTTPException(status_code=404, detail="Nicht verbunden")
    await load_credentials(db)
    LINK_GATE.check(kp_rueck_link_fields.key(), x_webhook_secret)
    return await kp_rueck_link.receive(db, envelope)


@router.get("/link/{incident_id}/photos/{photo_id}")
async def read_link_photo(
    incident_id: uuid.UUID,
    photo_id: uuid.UUID,
    request: Request,
    x_webhook_secret: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> FileResponse:
    """One photo a connected Einsatz names in its state, for KP Rück: upright, as a JPEG of the
    Tafel page's size. Any other one is a 404."""
    if not kp_rueck_link.enabled() or await is_demo_deployment(db):
        raise HTTPException(status_code=404, detail="Nicht verbunden")
    await load_credentials(db)
    LINK_GATE.check(kp_rueck_link_fields.key(), x_webhook_secret)
    photo = await kp_rueck_link_fields.photo_for_rueck(db, incident_id, photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="Nicht verbunden")
    from .media import ensure_page_rendition  # lazy: api.media imports half the app

    key = await ensure_page_rendition(db, photo)
    return FileResponse(storage.local_path(key), media_type="image/jpeg")


async def _incident_for_upstream(db: AsyncSession, source: str, ref: str) -> Incident | None:
    """The Einsatz that holds the upstream alarm `(source, ref)` – for Divera also one the alarm
    was attached to (alarms · incident_for_divera_alarm)."""
    divera_id = _divera_id(source, ref)
    if divera_id is not None:
        return await incident_for_divera_alarm(db, divera_id)
    if source == kp_rueck_send.SOURCE:
        # KP Rück hands back a card that came from here: its alarm id is our own Einsatz id.
        try:
            return await db.get(Incident, uuid.UUID(ref))
        except ValueError:
            return None
    return await find_by_source_ref(db, source, ref)


def _divera_id(source: str, ref: str) -> int | None:
    """The Divera alarm id an upstream pair names, or None. An id outside the column's range (a
    32-bit integer) is no alarm here; leading zeros are no other alarm (CodeRabbit on #986)."""
    if source == "divera" and ref.isascii() and ref.isdigit() and int(ref) <= MAX_DIVERA_ID:
        return int(ref)
    return None


async def _claim_divera_alarm(
    db: AsyncSession, divera_id: int, payload: AlarmIn
) -> tuple[DiveraEmergency | None, Incident | None]:
    """Take the Divera alarm's pool row for the Einsatz this hand-over is about to open:
    `(row, None)` – the caller points it at the new Einsatz. If another Einsatz holds the alarm
    by now (the poll opened it, an editor attached it), `(None, that Einsatz)` – join it.

    The row is inserted when the poll has not seen the alarm yet, from the hand-over's fields;
    the poll's next refresh mirrors Divera's own until the Einsatz is worked (divera ·
    upsert_emergency). The unique index on `divera_id` decides against the poll: an insert
    racing the poll's waits for its commit and then reads the Einsatz it opened. Against a
    take, an attach or an Einsatz-Link, the free row's lock does (alarms ·
    free_pool_row_or_holder). A pooled row (held back while another Einsatz ran, or hidden) or
    one whose Einsatz was deleted is claimed."""
    await db.execute(
        dialect_insert(db)(DiveraEmergency)
        .values(
            divera_id=divera_id,
            title=payload.title or "(ohne Titel)",
            text=payload.text,
            address=payload.address,
            lat=payload.lat,
            lng=payload.lng,
        )
        .on_conflict_do_nothing(index_elements=["divera_id"])
    )
    return await free_pool_row_or_holder(db, divera_id)


#: The apps that hand over an alarm, as the hand-over row names them; any other sender by its slug.
_SENDER_NAMES = {"kp-rueck": "KP Rück"}


def _sender_name(payload: AlarmIn) -> str:
    return _SENDER_NAMES.get(payload.source, payload.source)


def _is_handover(payload: AlarmIn) -> bool:
    """An alarm another app hands over: it names its upstream alarm, or comes from a hand-over app."""
    return payload.upstream_source is not None or payload.source in _SENDER_NAMES


async def _offer_address(db: AsyncSession, inc: Incident, payload: AlarmIn) -> None:
    """A hand-over that lands on an Einsatz already here, with another address – a repeat after
    a correction in KP Rück, or the Divera alarm's Einsatz (Astra hunt kp-front-X6): offered to
    the crew as «Alarm aktualisiert», never applied by itself. A closed Einsatz is left alone,
    as for a Divera update. Only from a hand-over (Sol r2 S2): another sender's repeat stays the
    idempotent answer it always was."""
    if not _is_handover(payload):
        return
    # under the Einsatz's lock, read fresh: a close that committed meanwhile wins (Sol r5 S2)
    await db.refresh(inc, with_for_update=True)
    if inc.is_open:
        await alarm_update.record_handover(db, inc, _sender_name(payload), _handover_row_id(payload), payload)


async def _incident_handed_over(db: AsyncSession, payload: AlarmIn) -> Incident | None:
    """The Einsatz an earlier hand-over with this `(source, source_id)` landed on – found by its
    Verlauf row. A retry after a lost answer may name another upstream alarm or none (KP Rück
    sends none once a second alarm is merged into the card); it must neither open a second
    Einsatz nor switch to another one. The sender's own lock serialises the two."""
    row_id = _handover_row_id(payload)
    incident_id = (
        await db.execute(select(JournalEntry.incident_id).where(JournalEntry.client_id == row_id).limit(1))
    ).scalar()
    return await db.get(Incident, incident_id) if incident_id is not None else None


def _handover_row_id(payload: AlarmIn) -> str:
    """The hand-over row's id: the sender's `(source, source_id)`, or without a `source_id` the
    upstream alarm's, a Divera id in its number form («036591264» is 36591264, Sol r3 S3)."""
    up_id = payload.upstream_id or ""
    if payload.upstream_source == "divera" and up_id.isascii() and up_id.isdigit():
        up_id = str(int(up_id))
    parts = (
        (payload.source, payload.source_id)
        if payload.source_id
        else (payload.source, "", payload.upstream_source or "", up_id)
    )
    # length-prefixed, like lock_alarm_identity: ("ab", "c") and ("a", "bc") stay apart
    key = "".join(f"{len(p)}:{p}" for p in parts)
    return HANDOVER_ROW_PREFIX + hashlib.sha256(key.encode()).hexdigest()[:24]


async def _note_handover(db: AsyncSession, incident_id: uuid.UUID, payload: AlarmIn) -> None:
    """One Verlauf row «Von KP Rück übergeben (Einsatz E-142)» on the Einsatz the hand-over found.

    Under an id derived from the hand-over's identity (`_handover_row_id`), so a retry writes it
    once (journal · append_rows skips an id it holds) and a retry without the upstream alarm
    finds its Einsatz (`_incident_handed_over`). In the server's `sys` namespace (Sol r1 S3): a
    client can neither retract nor edit it, and the Rapport files it as a system row."""
    from .journal import append_system_row

    text = f"Von {_sender_name(payload)} übergeben" + (f" (Einsatz {payload.number})" if payload.number else "")
    await append_system_row(
        db,
        incident_id,
        icon="arrow",
        text=text,
        row_id=_handover_row_id(payload),
        kp_rueck_number=payload.number if payload.source == "kp-rueck" else None,
    )


# --- Milestone enrichment --------------------------------------------------------------
# The alarm pipeline (e.g. fwo-divera's Traccar geofence state machine) pushes per-group
# alarm times and per-vehicle Ausrück/Vor-Ort/Zurück times as they happen. They land as
# structured reportMeta entries (the Zeiten grid + stats export read them) plus one
# journal row per NEW value, so the Verlauf shows «TLF ausgerückt 03:16 Uhr» for free. The row is
# dated by the milestone, not by its arrival (hunt 24.11.2026, records-rapport F7): a departure
# reported half an hour late still stands at its own minute in the Verlauf and on paper.


def _time_of_day(dt: datetime) -> str:
    """«03:16 Uhr», station time: a time of day ends on «Uhr», a duration never (owner pick UX
    journeys B2·43, 25.11.2026; docs/copy-and-wording.md) – the client's `lib/format · timeOfDay`."""
    return dt.astimezone(ZoneInfo("Europe/Zurich")).strftime("%H:%M Uhr")


def apply_milestones(
    ws: dict | None,
    payload: MilestonesIn,
    group_labels: dict[str, str],
    vehicle_labels: dict[str, str],
) -> tuple[dict, int, list[tuple[str, datetime]]]:
    """Pure upsert of milestone values into a workspace blob's reportMeta.

    Idempotent: replayed identical values change nothing. Operator edits win: an entry
    carrying `manual: True` is never touched. Unknown ids are stored verbatim (the form
    renders them as unmatched lines — never dropped). Returns (new_ws, changed_count,
    journal rows as (text, the milestone's own time)).

    ⚠️ FIRST WRITER WINS against the server's own GPS observation (24.09.2026, D2-b): a
    `vorOrt` the server already stamped from the tracker's time (`gps.owns`, written by
    app/vehicle_presence) is not overwritten here — and the server leaves alone a `vorOrt` this
    webhook stamped first. Two writers of one fact; whoever saw it first keeps it. `zurueck`
    («back at the depot») is this webhook's alone: the server never writes it (25.09.2026).

    A vehicle whose times moved to another Einsatz (`gps.movedTo`, app/vehicle_reassign) is
    skipped: the endpoint applies its milestones there. Its next departure counts here again."""
    base = dict(ws or {})
    rm = dict(base.get("reportMeta") or {})
    changed = 0
    journal: list[tuple[str, datetime]] = []

    gruppen = [dict(g) for g in (rm.get("gruppen") or []) if isinstance(g, dict)]
    by_id = {g.get("id"): g for g in gruppen}
    for g in payload.groups:
        iso = g.alarmedAt.isoformat()
        cur = by_id.get(g.id)
        if cur is None:
            entry = {"id": g.id, "alarmedAt": iso}
            gruppen.append(entry)
            by_id[g.id] = entry
            changed += 1
            journal.append((f"{group_labels.get(g.id, g.id)} alarmiert {_time_of_day(g.alarmedAt)}", g.alarmedAt))
        elif not cur.get("manual") and cur.get("alarmedAt") != iso:
            cur["alarmedAt"] = iso
            changed += 1

    fahrzeuge = [dict(v) for v in (rm.get("fahrzeuge") or []) if isinstance(v, dict)]
    vby_id = {v.get("id"): v for v in fahrzeuge}
    verbs = {"ausgerueckt": "ausgerückt", "vorOrt": "vor Ort", "zurueck": "zurück"}
    for v in payload.vehicles:
        cur = vby_id.get(v.id)
        if cur is None:
            cur = {"id": v.id}
            fahrzeuge.append(cur)
            vby_id[v.id] = cur
        gps = cur.get("gps")
        if isinstance(gps, dict) and gps.get("movedTo"):
            # Its trip went to another Einsatz (app/vehicle_reassign) and so do the times of that
            # trip. A later departure is a new trip, and that one is the alarm's again.
            left = parse_time(v.ausgerueckt.isoformat()) if v.ausgerueckt else None
            moved_left = parse_time(gps.get("movedLeft"))
            if left is None or moved_left is None or left <= moved_left:
                continue
            gps = cur["gps"] = {k: g for k, g in gps.items() if k not in ("movedTo", "movedLeft")}
            changed += 1
        if cur.get("manual"):
            continue
        server_owned = set(gps.get("owns") or []) if isinstance(gps, dict) else set()
        for field, verb in verbs.items():
            val = getattr(v, field)
            if val is None or field in server_owned:
                continue
            iso = val.isoformat()
            if cur.get(field) != iso:
                first = cur.get(field) is None
                cur[field] = iso
                changed += 1
                if first:
                    journal.append((f"{vehicle_labels.get(v.id, v.id.upper())} {verb} {_time_of_day(val)}", val))

    rm["gruppen"] = gruppen
    rm["fahrzeuge"] = fahrzeuge
    base["reportMeta"] = rm
    return base, changed, journal


# Two milestones routinely land milliseconds apart — one vehicle crossing the geofence and
# reaching the scene fires both in the same breath. A plain read-modify-write on the blob
# then loses one of them (2026-07-31: PIO «ausgerückt» and «vor Ort» arrived 5 ms apart, the
# Verlauf kept both rows but the Ausrückzeit was gone from the record). So the write is a
# compare-and-swap on workspace_rev, exactly like the client save path in incidents.py:
# bump only if nobody moved the rev underneath us, else re-read and re-apply on top.
_CAS_ATTEMPTS = 5


async def cas_workspace(
    db: AsyncSession,
    incident_id: uuid.UUID,
    mutate: Callable[[dict | None], tuple[dict, bool]],
) -> bool:
    """Compare-and-swap a SERVER write into the incident's workspace blob: `mutate(blob)` returns
    (new_blob, changed); the write lands only if nobody moved `workspace_rev` meanwhile, else the
    blob is re-read and `mutate` runs again on top. Returns whether anything was written. Shared
    by the milestone webhook and the server's GPS presence (app/vehicle_presence)."""
    for _ in range(_CAS_ATTEMPTS):
        # populate_existing: a losing round has to see the winner's blob, not the copy the
        # identity map still holds from before their UPDATE landed.
        inc = (
            await db.execute(
                select(Incident).where(Incident.id == incident_id).execution_options(populate_existing=True)
            )
        ).scalar_one()
        base_rev = inc.workspace_rev or 0
        stored = inc.map_workspace_json if isinstance(inc.map_workspace_json, dict) else None
        new_ws, changed = mutate(stored)
        if not changed:
            return False
        result = await execute_dml(
            db,
            update(Incident)
            .where(Incident.id == incident_id, Incident.workspace_rev == base_rev)
            .values(map_workspace_json=new_ws, workspace_rev=base_rev + 1),
        )
        if result.rowcount:
            # This path bumps workspace_rev itself instead of going through apply_workspace_put,
            # so it owes the wake-up too — otherwise a Meilenstein reaches the DB instantly and
            # the tablets still take a full long-poll timeout to show it (see app/live_wait).
            workspace_changes.record_after_commit(db, incident_id, base_rev + 1, stored or {}, new_ws)
            notify_after_commit(db, workspace_topic(incident_id))
            return True
    # Someone rewrote the blob under us five times running. The sender retries with backoff
    # and the upsert is idempotent, so a 503 costs a delay, never a milestone.
    raise HTTPException(status_code=503, detail="Workspace zu stark umkämpft — später erneut versuchen")


async def _apply_and_store(
    db: AsyncSession,
    incident_id: uuid.UUID,
    payload: MilestonesIn,
    group_labels: dict[str, str],
    vehicle_labels: dict[str, str],
) -> tuple[int, list[tuple[str, datetime]], dict[str, uuid.UUID]]:
    """Upsert the milestone values into the incident's workspace blob. Returns
    (changed_count, journal rows as (text, at), vehicles skipped because their trip went to another
    Einsatz → that Einsatz) — the first two empty when the values were already there."""
    from ..vehicle_reassign import moved_to

    out: tuple[int, list[tuple[str, datetime]], dict[str, uuid.UUID]] = (0, [], {})

    def mutate(ws: dict | None) -> tuple[dict, bool]:
        nonlocal out
        new_ws, changed, journal_texts = apply_milestones(ws, payload, group_labels, vehicle_labels)
        moved = {v.id: to for v in payload.vehicles if (to := moved_to(new_ws, v.id))}
        out = (changed, journal_texts, moved)
        return new_ws, bool(changed)

    await cas_workspace(db, incident_id, mutate)
    return out


async def _apply_where_moved(
    db: AsyncSession, moved: dict[str, uuid.UUID], payload: MilestonesIn, vehicle_labels: dict[str, str]
) -> int:
    """The milestones of the vehicles whose trip went to another Einsatz than the alarm's
    (`moved`, as _apply_and_store skipped them): applied and written there. Returns how many
    changed something.
    ⚠️ Commits before each of them: the alarm's Einsatz and then another one, locked in one
    transaction, could deadlock with an observer that walks them by id."""
    from .journal import append_system_row

    applied = 0
    for v in payload.vehicles:
        target = moved.get(v.id)
        if target is None or await db.get(Incident, target) is None:
            continue
        await db.commit()
        only = MilestonesIn(divera_id=payload.divera_id, vehicles=[v])
        changed, rows, _ = await _apply_and_store(db, target, only, {}, vehicle_labels)
        applied += changed
        for text, at in rows:
            await append_system_row(db, target, icon="truck", text=text, at=at)
    return applied


async def _opened_from(db: AsyncSession, inc: Incident, divera_id: int | None) -> bool:
    """The Einsatz was opened from the alarm that sent this milestone – by Divera, by a KP Rück
    hand-over that took it first (alarm_update · owns_alarm), or under the pre-provenance
    `divera_id` – not attached to it as a Nachalarm. A source+source_id sender is its own."""
    if divera_id is None:
        return True
    return inc.divera_id == divera_id or await alarm_update.owns_alarm(db, inc, divera_id)


def _after_review(ws: dict | None, last_removed: datetime | None) -> datetime:
    """When a guess is taken back: now, or just after the crew's «Einsatzdaten geprüft» stamp
    (workspace `intakeReviewedAt`, a tablet's clock) when that clock ran ahead of this server's –
    the removal must read as later than the review it undoes (lib/incidentAlerts ·
    pinTakenBackAfterReview) – and always after the previous removal, so an open map sees each
    one (incidentAlerts · withPinRemoval compares the stamps)."""
    now = datetime.now(UTC)
    floor = [now]
    if last_removed is not None and last_removed.tzinfo is not None:
        floor.append(last_removed + timedelta(milliseconds=1))
    try:
        stamp = datetime.fromisoformat(ws["intakeReviewedAt"]) if isinstance(ws, dict) else None
    except (KeyError, TypeError, ValueError):
        stamp = None
    if stamp is not None and stamp.tzinfo is not None:
        floor.append(stamp + timedelta(milliseconds=1))
    return max(floor)


async def _no_fitting_pin(db: AsyncSession, inc: Incident, address: str) -> None:
    """The alerting system found no geocoder hit that fits `address`: when that is still the
    Einsatz's address, take back the pin this app guessed on open (its first hit, often the other
    house) and mark the Einsatz, so «Einsatzdaten prüfen» names why there is no pin. A pin from
    the alarm or a person stays (models · Incident.address_pin). Another address – an older one
    the crew has since replaced, or an alarm update's not yet taken – is only remembered
    (`address_no_fit`, read by alarm_update · accept and undo). Recorded like the take's own geocode, as
    `divera.update`.

    ⚠️ Locks the row and re-reads it first: a person's pin saved after the lookup above, or a
    retry of this same webhook, must be seen before the guess is judged – not erased, not
    recorded twice."""
    await db.refresh(inc, with_for_update=True)
    alarm_update.remember_no_fit(inc, address)
    if not alarm_update.same_address(address, inc.address) or inc.address_pin == "no_fit":
        return
    if inc.address_pin == "guess":
        guessed = [float(inc.lat), float(inc.lng)] if inc.lat is not None and inc.lng is not None else None
        inc.lat = inc.lng = None
        inc.address_pin_removed_at = _after_review(inc.map_workspace_json, inc.address_pin_removed_at)
        await audit.append_event(
            db,
            incident_id=inc.id,
            op_type="divera.update",
            source="divera",
            payload={"address_pin": "no_fit", "removed_lat_lng": guessed},
        )
    inc.address_pin = "no_fit"


@router.post("/milestones", response_model=MilestonesOut)
async def milestones(
    payload: MilestonesIn,
    request: Request,
    x_webhook_secret: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Apply milestone times to an existing incident. 404 while no incident matches —
    the sender retries with backoff (dispatch precedes take/auto-open by minutes at most)."""
    await load_credentials(db)
    _check_secret(request, x_webhook_secret)

    inc: Incident | None = None
    if payload.divera_id is not None:
        inc = await incident_for_divera_alarm(db, payload.divera_id)
    elif payload.source and payload.source_id:
        inc = await find_by_source_ref(db, payload.source, payload.source_id)
    else:
        raise HTTPException(status_code=422, detail="divera_id oder source+source_id erforderlich")
    if inc is None:
        raise HTTPException(status_code=404, detail="Kein passender Einsatz (später erneut versuchen)")

    cfg = await read_config(db)
    group_labels = {g.id: g.label for g in cfg.alarms.groups}
    vehicle_labels = {v.id: v.label for v in cfg.fleet.vehicles}

    # Server-side blob write: bumps the rev so polling clients pick it up and merge.
    # A racing client PUT can win LWW on these keys; the next milestone heals it.
    changed, journal_texts, moved = await _apply_and_store(db, inc.id, payload, group_labels, vehicle_labels)

    # «No geocoder hit fits» is about the alarm's own address: an alarm attached to another
    # Einsatz brings its times there, never its address verdict. Before the origin below: the
    # row is re-read there, which would drop an assignment still pending.
    if payload.address_pin == "no_fit" and payload.address and await _opened_from(db, inc, payload.divera_id):
        await _no_fitting_pin(db, inc, payload.address)

    # Where the alarm came in from. WRITE-ONCE: stamped by whichever milestone carries it
    # first and never rewritten, for the same reason `editor_opened_at` is a latch —
    # provenance is not an editable field, and a late edit from an alerting system must not
    # be able to change where an alarm came from. It deliberately does NOT count towards
    # `applied` and writes no journal row: it is a property of the alarm, not a milestone
    # someone reached, and the Verlauf is for what happened during the Einsatz.
    #
    # ⚠ Must come AFTER _apply_and_store, not before: that function re-selects the incident
    # with populate_existing=True (so a losing CAS round sees the winner's blob), which
    # overwrites this object's attributes from the database and would silently discard a
    # pending assignment made above it.
    if payload.origin and inc.alarm_origin is None:
        inc.alarm_origin = payload.origin
    if changed:
        from .journal import append_system_row

        for text, at in journal_texts:
            await append_system_row(db, inc.id, icon="truck", text=text, at=at)
        await db.flush()
    elsewhere = await _apply_where_moved(db, moved, payload, vehicle_labels)
    return MilestonesOut(incident_id=inc.id, applied=changed + elsewhere)
