"""``/api/crew`` – alarms, answers and availability (docs/crew.md). The callers are those of crew/api."""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, status
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..credentials import load as load_credentials
from ..database import get_db
from . import alarms, availability, devices, dispatch
from .auth import AnswersReader, CurrentMember, Operator, Sender
from .schemas import (
    AbsenceIn,
    AlarmOut,
    AnswerIn,
    AnswersOut,
    DeviceId,
    DispatchIn,
    DispatchOut,
    PhoneTestOut,
    ReceiptIn,
    ReceiptsOut,
    SenderAlarmIn,
    StatusIn,
    StatusOut,
)

router = APIRouter(prefix="/crew", tags=["crew"])

Db = Annotated[AsyncSession, Depends(get_db)]
AlarmId = Annotated[str, Path(max_length=100)]


# --- the phone --------------------------------------------------------------------------------


@router.get("/alarms", response_model=list[AlarmOut])
async def my_alarms(member: CurrentMember, db: Db) -> list[AlarmOut]:
    return await alarms.of_member(db, member)


@router.get("/alarms/{alarm_id}", response_model=AlarmOut)
async def my_alarm(alarm_id: AlarmId, member: CurrentMember, db: Db) -> AlarmOut:
    return await alarms.one_of_member(db, member, alarm_id)


@router.put("/alarms/{alarm_id}/answer", response_model=AlarmOut)
async def put_answer(alarm_id: AlarmId, body: AnswerIn, member: CurrentMember, db: Db) -> AlarmOut:
    """The answer of a phone, also late. 404 can mean «not yet»: the push may arrive before the
    server knows the alarm, so the phone keeps its answer and tries again."""
    await alarms.answer(db, member, alarm_id, body)
    return await alarms.one_of_member(db, member, alarm_id)


@router.post("/receipts", response_model=ReceiptsOut)
async def post_receipts(
    body: Annotated[list[ReceiptIn], Field(max_length=200)], member: CurrentMember, db: Db
) -> ReceiptsOut:
    return await alarms.receive(db, member, body)


@router.post("/devices/{device_id}/test", response_model=PhoneTestOut, status_code=status.HTTP_202_ACCEPTED)
async def test_device(device_id: DeviceId, member: CurrentMember, db: Db) -> PhoneTestOut:
    """Ring this phone in some seconds, also when its owner is not on the station's list."""
    device = await devices.own(db, member, device_id)
    if not device.push_token:
        raise HTTPException(status.HTTP_409_CONFLICT, "Dieses Handy kann noch keine Alarme empfangen")
    await load_credentials(db)
    dispatch.require_configured()
    if wait := dispatch.test_limiter.check(str(member.person.id)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Bitte kurz warten", headers={"Retry-After": str(wait)})
    dispatch.ring_test(device.id)
    return PhoneTestOut(in_seconds=dispatch.TEST_DELAY_S)


@router.put("/status", response_model=StatusOut)
async def put_status(body: StatusIn, member: CurrentMember, db: Db) -> StatusOut:
    await availability.put(db, member, body)
    return await availability.of_member(db, member)


@router.post("/absences", response_model=StatusOut, status_code=status.HTTP_201_CREATED)
async def post_absence(body: AbsenceIn, member: CurrentMember, db: Db) -> StatusOut:
    await availability.add_absence(db, member, body)
    return await availability.of_member(db, member)


@router.delete("/absences/{absence_id}", response_model=StatusOut)
async def delete_absence(absence_id: uuid.UUID, member: CurrentMember, db: Db) -> StatusOut:
    await availability.drop_absence(db, member, absence_id)
    return await availability.of_member(db, member)


# --- the station ------------------------------------------------------------------------------


@router.get("/alarms/{alarm_id}/answers", response_model=AnswersOut)
async def operator_answers(alarm_id: AlarmId, _op: Operator, db: Db) -> AnswersOut:
    return await alarms.answers(db, alarm_id)


@router.post("/dispatch", response_model=DispatchOut)
async def dispatch_by_hand(body: DispatchIn, _op: Operator, db: Db) -> DispatchOut:
    """Ring groups or people by hand. It opens no Einsatz. Safe to repeat with the same ``external_ref``."""
    await load_credentials(db)
    dispatch.require_configured()
    return await dispatch.send({**body.model_dump(mode="json"), "kind": "alarm"})


# --- the machines -----------------------------------------------------------------------------


@router.put("/sender/alarms/{alarm_id}", status_code=status.HTTP_204_NO_CONTENT)
async def put_alarm(alarm_id: AlarmId, body: SenderAlarmIn, _sender: Sender, db: Db) -> None:
    await alarms.put(db, alarm_id, body)


@router.get("/sender/alarms/{alarm_id}/answers", response_model=AnswersOut)
async def machine_answers(alarm_id: AlarmId, _key: AnswersReader, db: Db) -> AnswersOut:
    return await alarms.answers(db, alarm_id)
