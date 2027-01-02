"""«Ausgerückt» / «zurück» go to the Einsatz the vehicle really drove to.

The alerting system reports a departure for the newest alarm it knows. It does not know an
Einsatz somebody opened by hand, and with several alarms open its guess can be the wrong one.
The GPS sweep (app/vehicle_presence) sees where the vehicle stands: when that is another open
Einsatz, the two times move there.

* Moved: the automatic times of a vehicle that was never on scene at the Einsatz that holds them.
  A row typed by hand (`manual`) keeps its times, on both sides; at the new Einsatz it gets
  only the ones it lacks.
* Both Einsätze need a coordinate: without one nobody can say the vehicle was not there.
* The old Einsatz keeps `gps.movedTo` on the vehicle's row: a milestone that still comes in for it
  (the later «zurück», a repeated delivery) goes to the new Einsatz (api/alarms · milestones).
  `gps.movedLeft` is the departure that moved: a later one is a new trip and ends that.
  An arrival at the old Einsatz after all rewrites the `gps` block and ends that.
* The Verlauf is append-only: the old Einsatz gets a row that corrects, the new one the times.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from . import vehicle_presence as vp
from .geo_util import haversine_m

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from .traccar import VehiclePosition

#: An Einsatz opened while the vehicle is beside it starts as «on scene» with one reading. That
#: long it has to hold before it counts here: a vehicle that only drove past is «away» by then.
BASELINE_HOLD = timedelta(seconds=2 * vp.SETTLE_S)

MOVED_FIELDS = (("ausgerueckt", "ausgerückt"), ("zurueck", "zurück"))


def _row(ws: Any, vehicle_id: str) -> dict:
    meta = ws.get("reportMeta") if isinstance(ws, dict) else None
    rows = meta.get("fahrzeuge") if isinstance(meta, dict) else None
    return next((r for r in rows or [] if isinstance(r, dict) and r.get("id") == vehicle_id), {})


def _with_row(ws: dict | None, row: dict) -> dict:
    """The blob with this vehicle's row put in place of the one it had (or added)."""
    base = dict(ws or {})
    meta = dict(base.get("reportMeta") or {})
    rows = list(meta.get("fahrzeuge") or [])
    at = next((i for i, r in enumerate(rows) if isinstance(r, dict) and r.get("id") == row["id"]), len(rows))
    rows[at : at + 1] = [row]
    meta["fahrzeuge"] = rows
    base["reportMeta"] = meta
    return base


def moved_to(ws: Any, vehicle_id: str) -> uuid.UUID | None:
    """The Einsatz this vehicle's times moved to, when they left this one."""
    gps = _row(ws, vehicle_id).get("gps")
    try:
        return uuid.UUID(gps["movedTo"]) if isinstance(gps, dict) else None
    except (KeyError, TypeError, ValueError):
        return None


def belongs_elsewhere(old: dict, new: dict, on_scene_since: datetime) -> datetime | None:
    """The departure on the row `old` that led to the stay at the Einsatz of the row `new`, or None:
    the vehicle was at the old Einsatz, its trip there ended before this stay, or the new Einsatz
    has a departure of its own."""
    left, back = vp.parse_time(old.get("ausgerueckt")), vp.parse_time(old.get("zurueck"))
    gps = old.get("gps")
    was_there = old.get("vorOrt") or (isinstance(gps, dict) and gps.get("fahrten"))
    if left is None or old.get("manual") or was_there or left > on_scene_since:
        return None
    if back is not None and back < on_scene_since:
        return None
    return None if new.get("ausgerueckt") and not new.get("manual") else left


async def _on_scene_since(db: AsyncSession, incident_id: str, device_id: int) -> datetime | None:
    """The tracker's time at the start of the stay the record ends with."""
    from .models import IncidentEvent

    at = (
        await db.execute(
            select(IncidentEvent.occurred_at)
            .where(
                IncidentEvent.incident_id == uuid.UUID(incident_id),
                IncidentEvent.op_type == vp.OP_TYPE,
                IncidentEvent.client_id.like(f"vp:{device_id}:%"),
            )
            .order_by(IncidentEvent.seq.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return vp._utc(at) if at else None


async def correct_by_arrival(db: AsyncSession, positions: list[VehiclePosition], now: datetime) -> int:
    """After a presence tick: move the times of every vehicle that stands at another open Einsatz
    than the one that holds them. Returns how many moved. Each move is its own transaction (it
    locks two Einsätze, in the one order all observers use), so call it with nothing pending."""
    from .deployment_config import read_config
    from .models import Incident

    active = await vp.active_incidents(db, now)
    if len(active) < 2:
        return 0
    standing = []
    for p in positions:
        # of Einsätze side by side only the closest one counts, also while the vehicle still settles there
        closest = min(active, key=lambda i: haversine_m(i.lat, i.lng, p.latitude, p.longitude))
        st = vp._state.get((str(closest.id), p.device_id))
        if st is not None and st.zone == "scene" and st.pending is None:
            standing.append((str(closest.id), p, st))
    if not standing:
        return 0
    fleet = (await read_config(db)).fleet.vehicles
    found = (
        await db.execute(
            select(Incident.id, Incident.map_workspace_json).where(Incident.id.in_([i.id for i in active]))
        )
    ).all()
    blobs = {str(iid): ws for iid, ws in found}
    moved = 0
    for here, p, st in standing:
        vehicle = vp.fleet_vehicle_for(p, fleet)
        if vehicle is None or not any(_row(ws, vehicle).get("ausgerueckt") for iid, ws in blobs.items() if iid != here):
            continue
        if _row(blobs[here], vehicle).get("manual") and any(
            str(moved_to(ws, vehicle)) == here for ws in blobs.values()
        ):
            continue  # its departure is found already; the typed row does not show it
        since = await _on_scene_since(db, here, p.device_id)
        if since is None or (st.n == 0 and now - since < BASELINE_HOLD):
            continue
        candidates = [
            (left, iid)
            for iid, ws in blobs.items()
            if iid != here and (left := belongs_elsewhere(_row(ws, vehicle), _row(blobs[here], vehicle), since))
        ]
        if candidates:
            _, old = max(candidates)
            label = vp._label(vehicle, p.device_name, fleet)
            moved += await _move(db, uuid.UUID(old), uuid.UUID(here), vehicle, label, since)
            await db.commit()
    return moved


async def _move(
    db: AsyncSession, old_id: uuid.UUID, new_id: uuid.UUID, vehicle: str, label: str, since: datetime
) -> bool:
    from .api.alarms import _time_of_day, cas_workspace
    from .api.journal import append_system_row
    from .models import Incident

    locked = await db.execute(
        select(Incident)
        .where(Incident.id.in_((old_id, new_id)))
        .order_by(Incident.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    both = {i.id: i for i in locked.scalars()}
    if len(both) < 2:
        return False
    title = both[new_id].title
    old, new = (_row(both[i].map_workspace_json, vehicle) for i in (old_id, new_id))
    if belongs_elsewhere(old, new, since) is None:  # somebody typed or cleared a time since the look above
        return False
    times = {f: old[f] for f, _ in MOVED_FIELDS if old.get(f)}
    kept = {k: v for k, v in old.items() if k not in times}
    kept["gps"] = {"zone": "away", "fahrten": 0, "movedTo": str(new_id), "movedLeft": old["ausgerueckt"]}
    await cas_workspace(db, old_id, lambda ws: (_with_row(ws, kept), True))
    said = [(verb, at) for field, verb in MOVED_FIELDS if (at := vp.parse_time(times.get(field)))]
    what = " und ".join(f"«{verb} {_time_of_day(at)}»" for verb, at in said)
    text = f"{label} nicht hier: {what} {'gehören' if len(said) > 1 else 'gehört'} zum Einsatz «{title}»"
    await append_system_row(db, old_id, icon="truck", text=text)
    lacking = {f: t for f, t in times.items() if not (new.get("manual") and new.get(f))}
    if lacking:
        await cas_workspace(db, new_id, lambda ws: (_with_row(ws, {"id": vehicle, **new, **lacking}), True))
    for field, verb in MOVED_FIELDS:
        if at := vp.parse_time(lacking.get(field)):
            await append_system_row(db, new_id, icon="truck", text=f"{label} {verb} {_time_of_day(at)}", at=at)
    return True
