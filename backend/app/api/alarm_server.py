"""KP Alarm for the pages of this app: its state and groups, and an alarm by hand (docs/alarm-server.md).

The browser never talks to that server and never sees its key. Who comes is read where the Divera answers
are (`GET /api/divera/responses/{incident_id}`)."""

import logging
import uuid
from collections.abc import Awaitable
from typing import Literal, get_args

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, FiniteFloat, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import alarm_orders, alarm_server, audit
from ..alarms import is_demo_deployment
from ..auth.dependencies import CurrentEditor, EditorOrAdmin
from ..config import is_staging
from ..credentials import load as load_credentials
from ..database import get_db
from ..incident_service import get_incident_or_404
from ..models import IncidentEvent
from .journal import append_system_row

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/alarm-server", tags=["alarm-server"])


#: read the answers, see the names, ring
Right = Literal["read", "names", "dispatch"]


class AlarmServerState(BaseModel):
    configured: bool
    #: None = not known (``problem`` says why). ``shadow`` and ``off``: no phone rings
    mode: alarm_server.Mode | None = None
    problem: alarm_server.Problem | None = None
    #: What this app needs and the key may not do. None = not known
    missing_rights: list[Right] | None = None
    #: The groups an alarm can go to
    groups: list[alarm_server.Group] = Field(default_factory=list)


class AlarmOrder(BaseModel):
    #: The Einsatz it belongs to; None = an alarm without one
    incident_id: uuid.UUID | None = None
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
    await db.commit()  # nothing is pending; no connection is held while another server is asked
    try:
        now = await alarm_server.state()
        missing = None if now.rights is None else [r for r in get_args(Right) if r not in now.rights]
        return AlarmServerState(
            configured=True, mode=now.mode, missing_rights=missing, groups=await alarm_server.groups()
        )
    except alarm_server.AlarmServerError as e:
        return AlarmServerState(configured=True, problem=e.problem)


#: Our own words for a refusal of the server. Its words go neither to the browser nor into a log.
_SAYS = {
    "crew_sender_mode": "Der Alarmversand läuft anders als angezeigt",
    "crew_other_target": "Dieser Alarm ging schon an andere Empfänger. Ändere den Text, dann ist es ein neuer Alarm",
    "unknown_target": "Der Alarmserver kennt eine der Gruppen nicht mehr",
    "nobody": "Der Alarmserver kennt keine dieser Personen",
    "invalid": "Der Alarmserver kann diesen Alarm nicht lesen",
    "not_sent": "Der Alarmserver kann im Moment nicht senden",
    "sending_off": "Der Alarmversand ist ausgeschaltet",
}


def _perhaps_sent(mode: alarm_server.Mode | None = None) -> HTTPException:
    message = "Der Alarmserver hat nicht geantwortet"
    return HTTPException(502, {"code": "alarm_no_answer", "message": message, "mode": mode})


def _refusal(e: alarm_server.AlarmServerError) -> HTTPException:
    """⚠️ Everything but ``alarm_no_answer`` promises that nothing went out."""

    def says(code: str, message: str, **more: str | None) -> HTTPException:
        return HTTPException(409, {"code": code, "message": message, **more})

    if e.maybe_sent:
        return _perhaps_sent()
    if e.problem == "unreachable":
        return says("alarm_not_reached", "Der Alarmserver ist nicht erreichbar")
    if e.problem == "insecure":
        return says("alarm_insecure", "Die Adresse des Alarmservers muss mit https:// beginnen")
    if e.problem == "key":
        return says("alarm_key", "Der Alarmserver nimmt von KP Front keine Alarme an (Schlüssel)")
    message = _SAYS.get(e.code or "", "Der Alarmserver hat den Alarm abgelehnt")
    if e.code == "crew_sender_mode":
        return says("alarm_mode", message, mode=e.mode)
    return says("alarm_refused", message)


@router.post("/dispatch", response_model=AlarmOrdered)
async def dispatch(order: AlarmOrder, user: CurrentEditor, db: AsyncSession = Depends(get_db)) -> AlarmOrdered:
    """Ring groups or people by hand. ⚠️ It rings real phones; a staging copy and the demo refuse."""
    await load_credentials(db)
    if is_staging() or await is_demo_deployment(db):
        raise HTTPException(403, "Auf diesem System wird niemand alarmiert")
    # ⚠️ Before any refusal: what stops this try says nothing about an earlier one of the same order.
    ref = await alarm_orders.reference(
        db,
        alarm_orders.fingerprint(
            incident=str(order.incident_id or ""),
            title=order.title,
            address=order.address,
            text=order.text,
            groups=order.group_keys,
            people=[str(p) for p in order.personnel_ids],
        ),
    )
    try:
        if not alarm_server.configured():
            raise HTTPException(409, {"code": "alarm_not_set_up", "message": "Kein Alarmserver verbunden"})
        incident = await get_incident_or_404(db, order.incident_id) if order.incident_id else None
        ids = await alarm_server.identities_of(db, order.personnel_ids)
        if not order.group_keys and not any(ids.values()):
            raise HTTPException(409, {"code": "alarm_unlinked", "message": _SAYS["nobody"]})
        await db.commit()  # nothing is pending; no connection is held while another server is asked
        sent = await alarm_server.dispatch(
            order.model_dump(include={"expected_mode", "title", "address", "text", "lat", "lng", "group_keys"})
            | {"external_ref": ref, "identities": [i.model_dump() for i in ids.values() if i]}
        )
    except HTTPException:
        if await _note(db, alarm_orders.not_sent(db, ref)) is not False:
            raise _perhaps_sent() from None
        raise
    except alarm_server.AlarmServerError as e:
        if e.code == "crew_other_target":  # the server has this reference: it went out
            await _note(db, alarm_orders.rang(db, ref))
        elif not e.maybe_sent and await _note(db, alarm_orders.not_sent(db, ref)) is not False:
            # ⚠️ This try sent nothing, but an earlier one has no answer yet: only a confirmed order clears that.
            raise _perhaps_sent(e.mode) from None
        raise _refusal(e) from None

    rings = sent.mode == "live" and bool(sent.phones)
    await _note(db, alarm_orders.rang(db, ref) if rings else alarm_orders.forget(db, ref))
    if incident is not None:
        await _note(db, _remember(db, incident.id, user.id, order, ref, sent))
    nobody = {(i.provider, i.external_id) for i in sent.unknown}
    unlinked = sum(i is None or (i.provider, i.external_id) in nobody for i in ids.values())
    missed = sent.without_phone or sent.not_on_list or unlinked
    return AlarmOrdered(
        **sent.model_dump(exclude={"unknown"}),
        unlinked=unlinked,
        outcome="none" if not rings else "partial" if missed else "all",
    )


async def _note[T](db: AsyncSession, write: Awaitable[T]) -> T | None:
    """Write down how an order went. Never raises: an error here would only make somebody ring the phones again.
    None = it could not be written."""
    try:
        out = await write
        await db.commit()
        return out
    except Exception:
        await db.rollback()
        logger.exception("How an alarm by hand went could not be written down")
        return None


async def _remember(
    db: AsyncSession,
    incident_id: uuid.UUID,
    user_id: uuid.UUID,
    order: AlarmOrder,
    ref: str,
    sent: alarm_server.Dispatched,
) -> None:
    """The audit event ties the alarm to its Einsatz (alarm_server · ``numbers_of``); the Verlauf gets a row
    when phones rang. Once per order, however often and by whom it is repeated."""
    client_id = f"dispatch-{uuid.uuid5(uuid.NAMESPACE_OID, ref)}"
    if await db.scalar(
        select(IncidentEvent.id).where(IncidentEvent.incident_id == incident_id, IncidentEvent.client_id == client_id)
    ):
        return
    await audit.append_event(
        db,
        incident_id=incident_id,
        op_type=alarm_server.DISPATCH_OP,
        source="status",
        user_id=user_id,
        payload={"alarm_id": sent.alarm_id, "mode": sent.mode, "title": order.title, "groups": order.group_keys},
        client_id=client_id,
    )
    if sent.mode == "live" and sent.phones:
        phones = "1 Telefon" if sent.phones == 1 else f"{sent.phones} Telefone"
        await append_system_row(
            db,
            incident_id,
            icon="bell",
            text=f"Von Hand alarmiert: {order.title} ({phones})",
            row_id=f"sysal{uuid.uuid5(uuid.NAMESPACE_OID, ref).hex}",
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
