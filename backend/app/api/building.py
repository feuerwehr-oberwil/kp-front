"""``GET /api/incidents/{id}/building`` — the Gebäude card of an Einsatz (KP Front card F5).

Five parts, each optional and each failing on its own (docs/building-card.md):

1. GWR facts about the building at the Einsatzort,
2. the BFE plants registered on it (PV),
3. the Einsatzobjekt's Sofortmassnahmen (station data, `ObjectSite.measures`),
4. that object's last completed Objektbesuch — date and Mängel,
5. the latest earlier Einsatz here (app/earlier_incident) – only for an editor or el login.

1–2 are the federal registers (app/building_facts) and are asked only inside Switzerland and
unless the station switched them off (``map.buildingRegister: false``). 3–5 are the station's own
and come either way. The device caches the whole answer per Einsatz for offline.
"""

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.dependencies import CurrentUser, is_link_session
from ..building_facts import in_switzerland, registers_cached
from ..database import get_db
from ..deployment_config import read_config
from ..earlier_incident import earlier_incident
from ..incident_service import get_incident_or_404
from ..models import Incident, ObjectSite, ObjectVisit
from ..object_visits import ov_config
from ..schemas import (
    BuildingGwrOut,
    BuildingObjectOut,
    BuildingOut,
    BuildingPlantOut,
    BuildingVisitOut,
)
from .objects import object_match, ranked_objects_near

router = APIRouter(prefix="/incidents", tags=["objects"])

_LANGS = {"de", "fr", "it", "en"}


async def _register_switch(db: AsyncSession) -> bool | None:
    """``map.buildingRegister`` from the stored config; None (= auto) when unset or unreadable."""
    return (await read_config(db)).map.buildingRegister


async def fill_registers(
    db: AsyncSession, out: BuildingOut, lat: float | None, lng: float | None, address: str | None, lang: str
) -> None:
    """Halves 1+2 of the card for one point: the station's switch, the CH box, then the cached
    register answer. Shared by the Einsatz card and the station viewer (api/station_reference),
    so «Register-Hinweis» means the same lookup on both."""
    switch = await _register_switch(db)
    if switch is False:
        out.registers = "off"
    elif lat is None or lng is None:
        out.registers = "no_location"
    elif not in_switzerland(lat, lng):
        out.registers = "outside_ch"
    else:
        ans = await registers_cached(lat, lng, address)
        out.registers_fetched_at = ans.fetched_at
        out.egid, out.address = ans.egid, ans.address
        if not ans.gwr_ok:
            out.gwr_status = "error"
        elif ans.gwr is None:
            out.gwr_status = "none"
        else:
            out.gwr_status = "ok"
            out.gwr = BuildingGwrOut(**{k: v for k, v in ans.gwr.items() if k != "egid"})
        if ans.pv_asked:
            out.pv_status = "ok" if ans.pv_ok else "error"
            out.plants = [BuildingPlantOut(**p) for p in ans.plants(lang)]


async def _object_for(
    db: AsyncSession, inc: Incident, object_id: uuid.UUID | None
) -> tuple[ObjectSite, float | None, bool] | None:
    """The object the card speaks for: the operator's pick when given, else the plan rail's first."""
    if object_id is not None:
        o = (await db.execute(select(ObjectSite).where(ObjectSite.id == object_id))).scalar_one_or_none()
        if o is not None:
            dist, matched = object_match(inc, o)
            return o, dist, matched
    ranked = await ranked_objects_near(db, inc)
    return ranked[0] if ranked else None


async def last_visit(db: AsyncSession, object_id: uuid.UUID) -> ObjectVisit | None:
    return (
        await db.execute(
            select(ObjectVisit)
            .where(
                ObjectVisit.object_id == object_id,
                ObjectVisit.lifecycle == "completed",
                ObjectVisit.visited_at.is_not(None),
            )
            .order_by(ObjectVisit.visited_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()


@router.get("/{incident_id}/building", response_model=BuildingOut)
async def incident_building(
    incident_id: uuid.UUID,
    user: CurrentUser,
    object_id: uuid.UUID | None = Query(default=None, alias="object"),
    lang: str = "de",
    db: AsyncSession = Depends(get_db),
) -> BuildingOut:
    inc = await get_incident_or_404(db, incident_id)
    lang = lang if lang in _LANGS else "de"
    out = BuildingOut(registers="on")

    # --- 1+2: the federal registers -------------------------------------------------------
    await fill_registers(
        db,
        out,
        float(inc.lat) if inc.lat is not None else None,
        float(inc.lng) if inc.lng is not None else None,
        inc.address,
        lang,
    )

    # --- 3+4: the station's own object -----------------------------------------------------
    picked = await _object_for(db, inc, object_id)
    if picked is not None:
        o, dist, matched = picked
        out.object = BuildingObjectOut(
            id=o.id,
            name=o.name,
            address_match=matched,
            distance_m=dist,
            measures=o.measures,
            remarks=o.remarks,
            measures_source=o.measures_source,
            updated_at=o.updated_at,
        )
        # The Objektbesuche are the module's own business: only where the station runs it, and
        # never for a link session (api/object_visits refuses those every visit).
        is_link = bool(getattr(user, "link_kind", None)) or bool(getattr(user, "link_scoped", False))
        if not is_link and (await ov_config(db)).enabled and (v := await last_visit(db, o.id)) is not None:
            out.visit = BuildingVisitOut(id=v.id, visited_at=v.visited_at, findings=v.findings or 0)

    # --- 5: an earlier Einsatz here --------------------------------------------------------
    # The Kurzbericht of another Einsatz: a viewer reads only its own window of Einsätze
    # (auth/viewer_scope) and a link only its one Einsatz, so neither gets it.
    # Nor does a pick whose object is gone: the card shows another one then.
    shown = object_id is None or (picked is not None and picked[0].id == object_id)
    if shown and user.role in ("editor", "el") and not is_link_session(user):
        out.earlier = await earlier_incident(db, inc, object_id)
    return out
