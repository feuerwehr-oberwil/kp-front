"""Alarms, answers and receipts.

The sender writes an alarm, the people in it read and answer it. ⚠️ A member's query always joins
their own ``crew_alarm_people`` row and ``mode = live``: an alarm of others, a shadow alarm and an
alarm that does not exist all answer 404.
"""

from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING

from fastapi import HTTPException, status
from sqlalchemy import Select, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import dialect_insert, execute_dml
from ..deployment_config import read_config
from ..models import Personnel
from . import availability, devices, people, press
from .auth import Member
from .models import CrewAlarm, CrewAlarmPerson, CrewDispatch, CrewReceipt
from .next_group import next_group
from .schemas import (
    AlarmCounts,
    AlarmGroupOut,
    AlarmOut,
    AnsweredPerson,
    AnswerIn,
    AnswersOut,
    ReceiptIn,
    ReceiptsOut,
    SenderAlarmIn,
    StationAlarm,
)

if TYPE_CHECKING:
    import uuid

#: How long an alarm that nobody closed asks for an answer on the phone's page.
OPEN_FOR = {"alarm": timedelta(hours=6), "test": timedelta(minutes=10)}
#: Alarms with their answers and receipts are deleted after this.
KEEP = timedelta(days=400)
#: what one phone's list shows
LIST_LIMIT = 50
#: what an operator's list shows
STATION_LIMIT = 200

_not_found = HTTPException(status.HTTP_404_NOT_FOUND, "Alarm nicht gefunden")


async def put(db: AsyncSession, alarm_id: str, body: SenderAlarmIn) -> None:
    """Store the alarm at this revision.

    A live alarm takes nothing from a shadow copy, and an older revision changes nothing. A live
    copy at the same or a later revision than a shadow one starts over: whoever the test run named did
    not get this alarm.
    """
    values = body.model_dump(exclude={"person_ids"})
    stmt = dialect_insert(db)(CrewAlarm).values(id=alarm_id, revs=[body.rev], **values)
    await db.execute(stmt.on_conflict_do_nothing())
    alarm = await db.get_one(CrewAlarm, alarm_id, with_for_update=True, populate_existing=True)
    if alarm.mode == "live" and body.mode == "shadow":
        return
    goes_live = alarm.mode == "shadow" and body.mode == "live" and body.rev >= alarm.rev
    if goes_live:
        for table in (CrewAlarmPerson, CrewReceipt):
            await execute_dml(
                db, delete(table).where(table.alarm_id == alarm_id).execution_options(synchronize_session=False)
            )
        alarm.revs = []
    if alarm.mode == body.mode or body.rev > alarm.rev or goes_live:
        alarm.revs = sorted({*alarm.revs, body.rev})
    if body.rev > alarm.rev or goes_live:
        for name, value in values.items():
            setattr(alarm, name, value)
    await db.flush()
    if body.rev < alarm.rev or body.mode != alarm.mode:
        return
    known = (await db.execute(select(Personnel.id).where(Personnel.id.in_(body.person_ids)))).scalars().all()
    if known:
        await db.execute(
            dialect_insert(db)(CrewAlarmPerson)
            .values([{"alarm_id": alarm_id, "person_id": p} for p in known])
            .on_conflict_do_nothing()
        )


def _own(member: Member) -> Select[tuple[CrewAlarm]]:
    return (
        select(CrewAlarm)
        .join(CrewAlarmPerson, CrewAlarmPerson.alarm_id == CrewAlarm.id)
        .where(CrewAlarmPerson.person_id == member.person.id, CrewAlarm.mode == "live")
    )


async def _people(db: AsyncSession, alarm_ids: Iterable[str]) -> dict[str, list[tuple[CrewAlarmPerson, str]]]:
    rows = await db.execute(
        select(CrewAlarmPerson, Personnel.display_name)
        .join(Personnel, Personnel.id == CrewAlarmPerson.person_id)
        .where(CrewAlarmPerson.alarm_id.in_(list(alarm_ids)))
        .order_by(Personnel.display_name)
        .execution_options(populate_existing=True)
    )
    out: dict[str, list[tuple[CrewAlarmPerson, str]]] = defaultdict(list)
    for row, name in rows.tuples():
        out[row.alarm_id].append((row, name))
    return out


def _counts(rows: Sequence[tuple[CrewAlarmPerson, str]]) -> AlarmCounts:
    answers = [row.answer for row, _name in rows]
    return AlarmCounts(coming=answers.count("coming"), not_coming=answers.count("not_coming"), open=answers.count(None))


def _running(alarm: CrewAlarm, now: datetime) -> bool:
    return alarm.closed_at is None and alarm.dispatched_at > now - OPEN_FOR[alarm.kind]


async def _call_out(db: AsyncSession, alarms: Iterable[CrewAlarm]) -> dict[str, tuple[list[AlarmGroupOut], str | None]]:
    """⚠️ For an officer only: per running alarm, who could still be called and whom the station would
    call next."""
    now = datetime.now(UTC)
    running = [a for a in alarms if a.kind == "alarm" and _running(a, now)]
    if not running:
        return {}
    groups = [g for g in await people.groups(db) if g.kind == "alarm"]
    _status, word = await availability.words(db, list({p for g in groups for p in g.members}))
    available = {g.key: sum(word[p] is True for p in g.members) for g in groups}
    rule = (await read_config(db)).crew.nextGroup
    return {
        a.id: (
            [
                AlarmGroupOut(
                    key=g.key,
                    name=g.name,
                    short=g.short,
                    available=available[g.key],
                    total=len(g.members),
                    alarmed=g.key in a.group_keys,
                )
                for g in groups
            ],
            next_group(rule, available, a.group_keys, now),
        )
        for a in running
    }


async def _out(db: AsyncSession, member: Member, alarms: Sequence[CrewAlarm]) -> list[AlarmOut]:
    if not alarms:
        return []
    rows = await _people(db, [a.id for a in alarms])
    groups = await people.groups(db)
    names = {g.key: g.name for g in groups}
    officer = any(g.officers and member.person.id in g.members for g in groups)
    call_out = await _call_out(db, alarms) if officer else {}
    nothing: tuple[None, None] = (None, None)
    return [
        AlarmOut(
            id=a.id,
            rev=a.rev,
            kind=a.kind,  # type: ignore[arg-type]  # only written from SenderAlarmIn
            title=a.title,
            address=a.address,
            text=a.text,
            lat=a.lat,
            lng=a.lng,
            groups=[names[k] for k in a.group_keys if k in names],
            dispatched_at=a.dispatched_at,
            closed_at=a.closed_at,
            my_answer=next(r.answer for r, _name in rows[a.id] if r.person_id == member.person.id),  # type: ignore[misc]
            counts=_counts(rows[a.id]),
            coming=[name for r, name in rows[a.id] if r.answer == "coming"] if officer else None,
            alarm_groups=call_out.get(a.id, nothing)[0],
            next_group=call_out.get(a.id, nothing)[1],
        )
        for a in alarms
    ]


async def of_member(db: AsyncSession, member: Member) -> list[AlarmOut]:
    stmt = _own(member).order_by(CrewAlarm.dispatched_at.desc()).limit(LIST_LIMIT)
    return await _out(db, member, (await db.execute(stmt)).scalars().all())


async def open_of_member(db: AsyncSession, member: Member) -> list[AlarmOut]:
    """The alarms that wait for an answer or can still be changed, newest first."""
    now = datetime.now(UTC)
    stmt = (
        _own(member)
        .where(
            CrewAlarm.closed_at.is_(None),
            or_(*((CrewAlarm.kind == k) & (CrewAlarm.dispatched_at > now - age) for k, age in OPEN_FOR.items())),
        )
        .order_by(CrewAlarm.dispatched_at.desc())
    )
    return await _out(db, member, (await db.execute(stmt)).scalars().all())


async def one_of_member(db: AsyncSession, member: Member, alarm_id: str) -> AlarmOut:
    alarm = (await db.execute(_own(member).where(CrewAlarm.id == alarm_id))).scalar_one_or_none()
    if alarm is None:
        raise _not_found
    return (await _out(db, member, [alarm]))[0]


async def answer(db: AsyncSession, member: Member, alarm_id: str, body: AnswerIn) -> None:
    """Store this person's answer if it is the newest press (crew/press.py)."""
    visible = select(CrewAlarm.id).where(CrewAlarm.id == alarm_id, CrewAlarm.mode == "live")
    row = (
        await db.execute(
            select(CrewAlarmPerson)
            .where(CrewAlarmPerson.alarm_id.in_(visible), CrewAlarmPerson.person_id == member.person.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        raise _not_found
    at, row.early = press.moment(row.early, body.answer, body.at, datetime.now(UTC))
    if press.wins(at, body.answer == "coming", row.answered_at, row.answer == "coming"):
        row.answer, row.answered_at = body.answer, at
    await db.flush()


async def receive(db: AsyncSession, member: Member, receipts: Sequence[ReceiptIn]) -> ReceiptsOut:
    """Store what this person's own phones report about revisions the sender told of. A receipt that
    came before its alarm or revision is handed back in ``unknown``.

    One row per phone and revision, with the time of the first word. That the phone rang is final: it
    replaces an earlier «did not ring», never the other way round."""
    phones = {d.id for d in await devices.of_person(db, member)}
    known = {a.id: a.revs for a in (await db.execute(_own(member))).scalars()}
    stored, unknown, refused = 0, set(), set()
    # one order for all calls, so two of them never wait for each other
    for r in sorted(receipts, key=lambda r: (r.alarm_id, r.device_id, r.rev)):
        if r.device_id not in phones:
            refused.add(r.device_id)
        elif r.rev not in known.get(r.alarm_id, ()):
            unknown.add(r.alarm_id)
        else:
            stmt = dialect_insert(db)(CrewReceipt).values(
                **r.model_dump(exclude={"received_at"}),
                person_id=member.person.id,
                received_at=min(r.received_at, datetime.now(UTC)),
            )
            await db.execute(
                stmt.on_conflict_do_update(
                    index_elements=[CrewReceipt.alarm_id, CrewReceipt.device_id, CrewReceipt.rev],
                    set_={"rang": True},
                    where=stmt.excluded.rang & (CrewReceipt.person_id == stmt.excluded.person_id),
                )
            )
            stored += 1
    return ReceiptsOut(stored=stored, unknown=sorted(unknown), refused=sorted(refused))


async def answers(db: AsyncSession, alarm_id: str, *, names: bool) -> AnswersOut:
    """For the station and its machines: every person of the alarm."""
    alarm = await db.get(CrewAlarm, alarm_id)
    if alarm is None:
        raise _not_found
    receipts: dict[uuid.UUID, list[CrewReceipt]] = defaultdict(list)
    for receipt in (await db.execute(select(CrewReceipt).where(CrewReceipt.alarm_id == alarm_id))).scalars():
        receipts[receipt.person_id].append(receipt)
    rows = (await _people(db, [alarm_id]))[alarm_id]
    return AnswersOut(
        alarm_id=alarm.id,
        kind=alarm.kind,  # type: ignore[arg-type]  # only written from SenderAlarmIn
        mode=alarm.mode,  # type: ignore[arg-type]
        counts=_counts(rows),
        people=[
            AnsweredPerson(
                person_id=row.person_id,
                name=name if names else None,
                answer=row.answer,  # type: ignore[arg-type]  # only written from AnswerIn
                answered_at=row.answered_at,
                received=bool(receipts[row.person_id]),
                rev=max((r.rev for r in receipts[row.person_id]), default=None),
                received_at=min((r.received_at for r in receipts[row.person_id]), default=None),
                rang=any(r.rang for r in receipts[row.person_id]),
                rang_rev=max((r.rev for r in receipts[row.person_id] if r.rang), default=None),
            )
            for row, name in rows
        ],
    )


async def of_station(db: AsyncSession, days: int) -> list[StationAlarm]:
    """Shadow alarms too, for an operator."""
    since = datetime.now(UTC) - timedelta(days=days)
    stmt = select(CrewAlarm).where(CrewAlarm.dispatched_at > since).order_by(CrewAlarm.dispatched_at.desc())
    rows = (await db.execute(stmt.limit(STATION_LIMIT))).scalars().all()
    said: dict[tuple[str, str | None], int] = {}
    counted = await db.execute(
        select(CrewAlarmPerson.alarm_id, CrewAlarmPerson.answer, func.count())
        .where(CrewAlarmPerson.alarm_id.in_([a.id for a in rows]))
        .group_by(CrewAlarmPerson.alarm_id, CrewAlarmPerson.answer)
    )
    for alarm_id, answer, number in counted.tuples():
        said[alarm_id, answer] = number
    return [
        StationAlarm(
            id=a.id,
            kind=a.kind,  # type: ignore[arg-type]  # only written from SenderAlarmIn
            mode=a.mode,  # type: ignore[arg-type]
            title=a.title,
            address=a.address,
            dispatched_at=a.dispatched_at,
            closed_at=a.closed_at,
            counts=AlarmCounts(
                coming=said.get((a.id, "coming"), 0),
                not_coming=said.get((a.id, "not_coming"), 0),
                open=said.get((a.id, None), 0),
            ),
        )
        for a in rows
    ]


async def prune(db: AsyncSession) -> None:
    """Delete alarms and orders by hand past ``KEEP``; answers and receipts go with them. The caller commits."""
    old = datetime.now(UTC) - KEEP
    for stmt in (
        delete(CrewAlarm).where(CrewAlarm.dispatched_at < old),
        delete(CrewDispatch).where(CrewDispatch.created_at < old),
    ):
        await execute_dml(db, stmt.execution_options(synchronize_session=False))
