"""Messages to the crew, with or without a question.

Officers write them on their phone, programs with their key. ⚠️ A member reads a message that went to
them or that they wrote; anything else answers 404. A program reads the answers of its own only.
"""

import contextlib
import uuid
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import delete, insert, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.capture_limiter import CaptureLimiter
from ..database import dialect_insert, execute_dml
from ..models import Personnel, PersonnelExternalIdentity
from ..transaction_hooks import after_commit
from . import dispatch, people, snapshots
from .auth import Member, Program
from .models import CrewMessage, CrewMessagePerson, CrewSnapshot
from .schemas import ChosenPerson, MessageAnswersOut, MessageIn, MessageOut, MessageSentOut

KEEP = timedelta(days=400)
LIST_LIMIT = 50
#: Per officer: ten at once, then one a minute.
write_limiter = CaptureLimiter(lambda: (10.0, 1 / 60))

_not_found = HTTPException(status.HTTP_404_NOT_FOUND, "Mitteilung nicht gefunden")


async def _recipients(db: AsyncSession, body: MessageIn) -> tuple[set[uuid.UUID], list[str]]:
    """The people of the groups and ids, and the ids nobody on the roster has.

    While the station changes its publisher, two of them can use one id for different people. Then nobody
    is asked, rather than the wrong person."""
    groups = {g.key: g for g in await people.groups(db)}
    if missing := sorted(set(body.group_keys) - set(groups)):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"Unbekannte Gruppe: {', '.join(missing)}")
    who = {p for key in body.group_keys for p in groups[key].members}
    found: dict[str, uuid.UUID] = {}
    if body.person_external_ids:
        owners: dict[str, set[str]] = defaultdict(set)
        # The ids of the publisher of the station's files, as in those files.
        for provider in (await db.execute(select(CrewSnapshot.provider).distinct())).scalars().all():
            ids = await snapshots.roster_ids(db, provider)
            for e in body.person_external_ids:
                if e in ids:
                    owners[e].add(ids[e])
        if several := sorted(e for e, of in owners.items() if len(of) > 1):
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, f"Kennung passt auf mehrere Personen: {', '.join(several)}"
            )
        found = await snapshots.on_roster(db, {e: person_id for e, (person_id,) in owners.items()})
    unknown = [e for e in body.person_external_ids if e not in found]
    return who | {found[e] for e in body.person_external_ids if e in found}, unknown


async def write(db: AsyncSession, author: Member | Program, body: MessageIn) -> MessageSentOut:
    """Store a message and, unless it is ``quiet``, ask the sender to tell the phones.
    A program's ``external_ref`` again gives the message it already made, also for two calls at once."""
    program = author if isinstance(author, Program) else None
    writer = author.person.id if isinstance(author, Member) else None
    if program is None and (body.external_ref or body.person_external_ids):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "external_ref und person_external_ids sind für Programme"
        )
    if program not in (None, Program.POLLS) and body.choices:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Dieser Schlüssel stellt keine Fragen")
    if program is not None:
        if not body.external_ref:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "external_ref fehlt")
        if done := await _by_ref(db, program, body.external_ref):
            return await _made_before(db, done)
    elif wait := write_limiter.check(str(writer)):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, "Zu viele Mitteilungen", headers={"Retry-After": str(wait)}
        )
    who, unknown = await _recipients(db, body)
    if not who:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Niemand empfängt diese Mitteilung")
    message_id = uuid.uuid4()
    stmt = dialect_insert(db)(CrewMessage).values(
        id=message_id,
        program=program,
        external_ref=body.external_ref,
        author_id=writer,
        title=body.title,
        text=body.text,
        choices=body.choices,
        answer_until=body.answer_until,
        unknown=unknown,
    )
    made = await db.execute(stmt.on_conflict_do_nothing().returning(CrewMessage.id))
    if made.scalar_one_or_none() is None:
        # A call with the same reference was faster. The insert waited for its end.
        done = await _by_ref(db, program, body.external_ref)
        assert done is not None  # noqa: S101 – nothing else can conflict
        return await _made_before(db, done)
    await db.execute(insert(CrewMessagePerson), [{"message_id": message_id, "person_id": p} for p in sorted(who)])
    tell = who - {writer}
    if not body.quiet and tell and dispatch.configured():
        order = {
            "external_ref": f"message:{message_id}",
            "kind": "message",
            "title": body.title,
            "text": body.text,
            "person_ids": sorted(map(str, tell)),
        }
        after_commit(db, lambda: dispatch.in_background(order, delays=dispatch.MESSAGE_DELAYS_S))
    return MessageSentOut(id=message_id, recipients=len(who), unknown=unknown)


async def _by_ref(db: AsyncSession, program: Program | None, external_ref: str | None) -> CrewMessage | None:
    mine = select(CrewMessage).where(CrewMessage.program == program, CrewMessage.external_ref == external_ref)
    return (await db.execute(mine)).scalar_one_or_none()


async def _made_before(db: AsyncSession, message: CrewMessage) -> MessageSentOut:
    return MessageSentOut(id=message.id, recipients=len((await _rows(db, message.id)).all()), unknown=message.unknown)


async def _rows(db: AsyncSession, message_id: uuid.UUID):
    return await db.execute(
        select(CrewMessagePerson, Personnel.display_name)
        .join(Personnel, Personnel.id == CrewMessagePerson.person_id)
        .where(CrewMessagePerson.message_id == message_id)
        .order_by(Personnel.display_name)
    )


async def of_member(db: AsyncSession, member: Member, limit: int = LIST_LIMIT) -> list[MessageOut]:
    """Newest first."""
    me = member.person.id
    rows = await db.execute(
        select(CrewMessage, CrewMessagePerson, Personnel.display_name)
        .outerjoin(
            CrewMessagePerson, (CrewMessagePerson.message_id == CrewMessage.id) & (CrewMessagePerson.person_id == me)
        )
        .outerjoin(Personnel, Personnel.id == CrewMessage.author_id)
        .where(or_(CrewMessagePerson.person_id.is_not(None), CrewMessage.author_id == me))
        .order_by(CrewMessage.created_at.desc())
        .limit(limit)
        .execution_options(populate_existing=True)
    )
    return [
        MessageOut(
            id=m.id,
            title=m.title,
            text=m.text,
            author=author,
            mine=m.author_id == me,
            created_at=m.created_at,
            choices=m.choices if mine else [],
            answer_until=m.answer_until,
            read=mine is None or m.author_id == me or mine.read_at is not None,
            my_choice=mine.choice if mine else None,
        )
        for m, mine, author in rows.tuples()
    ]


async def _addressed(db: AsyncSession, member: Member, message_id: uuid.UUID) -> CrewMessagePerson:
    row = await db.get(CrewMessagePerson, (message_id, member.person.id), with_for_update=True)
    if row is None:
        raise _not_found
    return row


async def mark_read(db: AsyncSession, member: Member, message_id: uuid.UUID) -> None:
    row = await _addressed(db, member, message_id)
    row.read_at = row.read_at or datetime.now(UTC)


async def choose(db: AsyncSession, member: Member, message_id: uuid.UUID, choice: str) -> None:
    """Answer the question; until its end the answer can change."""
    row = await _addressed(db, member, message_id)
    message = await db.get_one(CrewMessage, message_id)
    now = datetime.now(UTC)
    if choice not in message.choices:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Diese Antwort steht nicht zur Wahl")
    if message.answer_until and message.answer_until < now:
        raise HTTPException(status.HTTP_409_CONFLICT, "Die Antwortfrist ist vorbei")
    row.choice, row.answered_at = choice, now
    row.read_at = row.read_at or now


async def answers(db: AsyncSession, reader: Member | Program, ref: str) -> MessageAnswersOut:
    """Who chose what. A program names its ``external_ref``, an officer the id of a message an
    officer wrote."""
    message: CrewMessage | None = None
    if isinstance(reader, Program):
        message = await _by_ref(db, reader, ref)
    else:
        with contextlib.suppress(ValueError):
            message = await db.get(CrewMessage, uuid.UUID(ref))
        if message is not None and message.program is not None:
            message = None
    if message is None:
        raise _not_found
    ids: dict[uuid.UUID, str] = {}
    if isinstance(reader, Program):
        for provider in (await db.execute(select(CrewSnapshot.provider).distinct())).scalars().all():
            ids |= dict(
                (
                    await db.execute(
                        select(PersonnelExternalIdentity.personnel_id, PersonnelExternalIdentity.external_id).where(
                            PersonnelExternalIdentity.provider == provider
                        )
                    )
                )
                .tuples()
                .all()
            )
    return MessageAnswersOut(
        id=message.id,
        external_ref=message.external_ref,
        title=message.title,
        choices=message.choices,
        answer_until=message.answer_until,
        people=[
            ChosenPerson(
                person_id=row.person_id,
                external_id=ids.get(row.person_id),
                name=name,
                read=row.read_at is not None,
                choice=row.choice,
                answered_at=row.answered_at,
            )
            for row, name in (await _rows(db, message.id)).tuples()
        ],
    )


async def prune(db: AsyncSession) -> None:
    """Delete messages past ``KEEP`` with their answers. The caller commits."""
    await execute_dml(
        db,
        delete(CrewMessage)
        .where(CrewMessage.created_at < datetime.now(UTC) - KEEP)
        .execution_options(synchronize_session=False),
    )
