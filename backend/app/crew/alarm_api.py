"""``/api/crew`` – alarms, answers and availability (docs/crew.md). The callers are those of crew/api."""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Response, status
from pydantic import Field
from sqlalchemy.ext.asyncio import AsyncSession

from ..credentials import load as load_credentials
from ..database import get_db
from ..deployment_config import read_config
from ..reference_encoding import etag_matches
from . import alarms, availability, devices, dispatch, people
from .auth import AnswersReader, CurrentMember, Operator, Sender
from .schemas import (
    AbsenceIn,
    AlarmOut,
    AnswerIn,
    AnswersOut,
    AvailabilityOut,
    DeviceId,
    DispatchIn,
    DispatchOut,
    ExpectedMode,
    HomeAreaOut,
    PhoneTestOut,
    ReceiptIn,
    ReceiptsOut,
    SenderAlarmIn,
    StationAlarmsOut,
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
async def test_device(device_id: DeviceId, body: ExpectedMode, member: CurrentMember, db: Db) -> PhoneTestOut:
    """Ring this phone in some seconds, also when its owner is not on the station's list."""
    device = await devices.own(db, member, device_id)
    if not device.push_token:
        raise HTTPException(status.HTTP_409_CONFLICT, "Dieses Handy kann noch keine Alarme empfangen")
    if device.muted:
        raise HTTPException(status.HTTP_409_CONFLICT, "Die Alarme sind auf diesem Telefon ausgeschaltet")
    await load_credentials(db)
    dispatch.require_configured()
    await dispatch.require_mode(db, body.expected_mode)
    if wait := dispatch.test_limiter.check(str(member.person.id)):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Bitte kurz warten", headers={"Retry-After": str(wait)})
    dispatch.ring_test(device.id, member.person.id, body.expected_mode)
    return PhoneTestOut(in_seconds=dispatch.TEST_DELAY_S)


@router.get("/availability", response_model=AvailabilityOut)
async def who_is_there(member: CurrentMember, db: Db) -> AvailabilityOut:
    """Numbers per alarm group. An officer also gets the names."""
    return await availability.overview(db, member)


@router.get("/home-area", response_model=HomeAreaOut, responses={304: {"description": "Not modified"}})
async def home_area(
    _member: CurrentMember, response: Response, db: Db, if_none_match: Annotated[str | None, Header()] = None
) -> Any:
    """Where «at home» is, as the station set it. 404 = the station has none. The member's own area
    stays on their phone."""
    area = (await read_config(db)).crew.homeArea
    version = availability.home_area_version(area)
    if area is None or version is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Die Station hat kein Gebiet hinterlegt")
    if etag_matches(if_none_match, f'"{version}"'):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers={"ETag": f'"{version}"'})
    response.headers["ETag"] = f'"{version}"'
    return HomeAreaOut(version=version, area=area)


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


@router.get("/station/alarms", response_model=StationAlarmsOut)
async def station_alarms(_op: Operator, db: Db, days: Annotated[int, Query(ge=1, le=400)] = 14) -> StationAlarmsOut:
    """The alarms of the last days and the sender's mode, so that nobody rings by hand in a trial by mistake."""
    return StationAlarmsOut(sender=await dispatch.sender_seen(db), alarms=await alarms.of_station(db, days))


@router.get("/alarms/{alarm_id}/answers", response_model=AnswersOut)
async def operator_answers(alarm_id: AlarmId, _op: Operator, db: Db) -> AnswersOut:
    return await alarms.answers(db, alarm_id, names=True)


@router.post("/dispatch", response_model=DispatchOut)
async def dispatch_by_hand(body: DispatchIn, _op: Operator, db: Db) -> DispatchOut:
    """Ring groups or people by hand. It opens no Einsatz. Safe to repeat with the same ``external_ref``;
    other groups or people need a new one."""
    await load_credentials(db)
    dispatch.require_configured()
    await dispatch.claim(db, body)
    left_out = await people.not_on_list(db, body.group_keys, body.person_ids)
    sent = await dispatch.send({**body.model_dump(mode="json"), "kind": "alarm"})
    # The sender may still ring by an older list than ours: whoever it left out stays counted.
    return sent.model_copy(update={"not_on_list": max(left_out, sent.not_on_list)})


# --- the machines -----------------------------------------------------------------------------


@router.put("/sender/alarms/{alarm_id}", status_code=status.HTTP_204_NO_CONTENT)
async def put_alarm(alarm_id: AlarmId, body: SenderAlarmIn, _sender: Sender, db: Db) -> None:
    await alarms.put(db, alarm_id, body)


@router.get("/sender/alarms/{alarm_id}/answers", response_model=AnswersOut)
async def machine_answers(alarm_id: AlarmId, names: AnswersReader, db: Db) -> AnswersOut:
    """Who comes, for a program with its own key. The sender counts the phones that confirmed; it gets no names."""
    return await alarms.answers(db, alarm_id, names=names)
