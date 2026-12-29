"""KP Alarm for the pages of this app: its state and groups, and an alarm by hand (docs/alarm-server.md).

The browser never talks to that server and never sees its key. Who comes is read where the Divera answers
are (`GET /api/divera/responses/{incident_id}`)."""

import logging
import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, FiniteFloat, model_validator
from sqlalchemy.ext.asyncio import AsyncSession

from .. import alarm_server, audit
from ..alarms import is_demo_deployment
from ..auth.dependencies import CurrentEditor, EditorOrAdmin
from ..config import is_staging
from ..credentials import load as load_credentials
from ..database import get_db
from ..incident_service import get_incident_or_404
from .journal import append_system_row

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/alarm-server", tags=["alarm-server"])


class AlarmServerState(BaseModel):
    configured: bool
    #: None = not known (``problem`` says why). ``shadow`` and ``off``: no phone rings
    mode: alarm_server.Mode | None = None
    problem: Literal["unreachable", "key", "wrong_server", "refused"] | None = None
    #: The groups an alarm can go to
    groups: list[alarm_server.Group] = Field(default_factory=list)


class AlarmOrder(BaseModel):
    #: The Einsatz it belongs to; None = an alarm without one
    incident_id: uuid.UUID | None = None
    #: Made by the page, one per order: the same one again rings nobody twice
    external_ref: str = Field(min_length=8, max_length=200)
    #: What the page showed when the person confirmed
    expected_mode: alarm_server.Mode
    title: str = Field(min_length=1, max_length=200)
    address: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=4000)
    lat: FiniteFloat | None = None
    lng: FiniteFloat | None = None
    group_keys: list[str] = Field(default_factory=list, max_length=500)
    #: people of our own Mannschaft
    personnel_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5000)

    @model_validator(mode="after")
    def _somebody(self) -> "AlarmOrder":
        if not (self.group_keys or self.personnel_ids):
            raise ValueError("give group_keys or personnel_ids")
        return self


class AlarmOrdered(BaseModel):
    alarm_id: str
    mode: alarm_server.Mode
    phones: int
    without_phone: int
    not_on_list: int
    #: people of ours whom the alarm server does not know: it alarmed nobody for them
    unlinked: int
    repeated: bool
    outcome: Literal["all", "partial", "none"]


class AlarmAnswersPerson(BaseModel):
    person_id: str
    name: str
    answer: str | None
    received: bool
    rang: bool


class AlarmAnswers(BaseModel):
    counts: alarm_server.Counts
    #: None = the key may not see names
    people: list[AlarmAnswersPerson] | None


@router.get("", response_model=AlarmServerState)
async def state(_user: EditorOrAdmin, db: AsyncSession = Depends(get_db)) -> AlarmServerState:
    """How the alarm server runs now, and the groups it can ring. Asked live: it is also the check of the
    address and the key."""
    await load_credentials(db)
    if not alarm_server.configured():
        return AlarmServerState(configured=False)
    try:
        return AlarmServerState(configured=True, mode=await alarm_server.mode(), groups=await alarm_server.groups())
    except alarm_server.AlarmServerError as e:
        return AlarmServerState(configured=True, problem=e.problem)


def _refusal(e: alarm_server.AlarmServerError) -> HTTPException:
    """Nothing went out, except after ``unreachable``: there nobody knows."""
    if e.problem == "unreachable":
        return HTTPException(502, {"code": "alarm_no_answer", "message": "Der Alarmserver hat nicht geantwortet"})
    if e.problem == "key":
        return HTTPException(
            409, {"code": "alarm_key", "message": "Der Alarmserver nimmt von KP Front keine Alarme an (Schlüssel)"}
        )
    if e.problem == "wrong_server":
        return HTTPException(
            409, {"code": "alarm_wrong_server", "message": "Unter der Adresse antwortet kein Alarmserver"}
        )
    detail = e.body.get("detail") if isinstance(e.body, dict) else None
    if isinstance(detail, dict) and detail.get("code") == "crew_sender_mode":
        return HTTPException(
            409,
            {
                "code": "alarm_mode",
                "message": "Der Alarmversand läuft anders als angezeigt",
                "mode": detail.get("mode"),
            },
        )
    said = detail.get("message") if isinstance(detail, dict) else detail
    return HTTPException(
        409,
        {
            "code": "alarm_refused",
            "message": said if isinstance(said, str) else "Der Alarmserver hat den Alarm abgelehnt",
        },
    )


@router.post("/dispatch", response_model=AlarmOrdered)
async def dispatch(order: AlarmOrder, user: CurrentEditor, db: AsyncSession = Depends(get_db)) -> AlarmOrdered:
    """Ring groups or people by hand. ⚠️ It rings real phones; a staging copy and the demo refuse."""
    await load_credentials(db)
    if not alarm_server.configured():
        raise HTTPException(409, {"code": "alarm_not_set_up", "message": "Kein Alarmserver verbunden"})
    if is_staging() or await is_demo_deployment(db):
        raise HTTPException(403, "Auf diesem System wird niemand alarmiert")
    incident = await get_incident_or_404(db, order.incident_id) if order.incident_id else None
    ids = await alarm_server.identities_of(db, order.personnel_ids)
    unlinked = sum(not of for of in ids.values())
    if not order.group_keys and unlinked == len(ids):
        raise HTTPException(409, {"code": "alarm_unlinked", "message": "Der Alarmserver kennt keine dieser Personen"})
    await db.commit()  # nothing is pending; no connection is held while another server is asked
    try:
        sent = await alarm_server.dispatch(
            order.model_dump(
                include={"external_ref", "expected_mode", "title", "address", "text", "lat", "lng", "group_keys"}
            )
            | {"identities": [i.model_dump() for of in ids.values() for i in of]}
        )
    except alarm_server.AlarmServerError as e:
        raise _refusal(e) from None

    if incident is not None:
        try:
            await _remember(db, incident.id, user.id, order, sent)
            await db.commit()
        except Exception:  # the phones ring: an error here would only make somebody ring them again
            await db.rollback()
            logger.exception("The alarm went out, but the Einsatz does not know it")
    # one of somebody's ids is enough for the server to find them
    nobody = {(i.provider, i.external_id) for i in sent.unknown}
    unlinked = sum(all((i.provider, i.external_id) in nobody for i in of) for of in ids.values())
    missed = sent.without_phone or sent.not_on_list or unlinked
    return AlarmOrdered(
        **sent.model_dump(exclude={"unknown"}),
        unlinked=unlinked,
        outcome="none" if sent.mode != "live" or not sent.phones else "partial" if missed else "all",
    )


async def _remember(
    db: AsyncSession, incident_id: uuid.UUID, user_id: uuid.UUID, order: AlarmOrder, sent: alarm_server.Dispatched
) -> None:
    """The audit event ties the alarm to its Einsatz (alarm_server · ``numbers_of``); the Verlauf gets a row
    when phones rang. Once per order, however often it is repeated."""
    await audit.append_event(
        db,
        incident_id=incident_id,
        op_type=alarm_server.DISPATCH_OP,
        source="status",
        user_id=user_id,
        payload={"alarm_id": sent.alarm_id, "mode": sent.mode, "title": order.title, "groups": order.group_keys},
        client_id=f"dispatch-{uuid.uuid5(uuid.NAMESPACE_OID, order.external_ref)}",
    )
    if sent.mode == "live" and sent.phones:
        phones = "1 Telefon" if sent.phones == 1 else f"{sent.phones} Telefone"
        await append_system_row(
            db,
            incident_id,
            icon="bell",
            text=f"Von Hand alarmiert: {order.title} ({phones})",
            row_id=f"sysal{uuid.uuid5(uuid.NAMESPACE_OID, order.external_ref).hex}",
        )


@router.get("/alarms/{alarm_id}/answers", response_model=AlarmAnswers)
async def answers(alarm_id: str, _user: CurrentEditor, db: AsyncSession = Depends(get_db)) -> AlarmAnswers:
    """Who comes to one alarm, for the page that has just sent it."""
    await load_credentials(db)
    if not alarm_server.configured():
        raise HTTPException(404, "Kein Alarmserver verbunden")
    await db.commit()
    try:
        found = await alarm_server.answers(alarm_id)
    except alarm_server.AlarmServerError as e:
        raise _refusal(e) from None
    if found is None:
        raise HTTPException(404, "Alarm nicht gefunden")
    people = found.people
    return AlarmAnswers(
        counts=found.counts,
        people=None if people is None else [AlarmAnswersPerson(**p.model_dump(exclude={"identities"})) for p in people],
    )
