"""``/api/crew`` – Termine, their calendar, and messages (docs/crew.md)."""

import uuid
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Path, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import get_db
from . import agenda, calendar, messages, people, snapshots
from .auth import CurrentMember, MessageAuthor, MessageReader, Operator, hold, require_enabled
from .schemas import (
    CalendarOut,
    ChoiceIn,
    EventOut,
    MessageAnswersOut,
    MessageIn,
    MessageOut,
    MessageSentOut,
    TargetGroup,
)

router = APIRouter(prefix="/crew", tags=["crew"])

Db = Annotated[AsyncSession, Depends(get_db)]


# --- Termine ----------------------------------------------------------------------------------


@router.get("/events", response_model=list[EventOut])
async def my_events(member: CurrentMember, db: Db) -> list[EventOut]:
    return await agenda.of_person(db, member.person.id)


@router.get("/events/{uid}/attachments/{name:path}", response_class=Response)
async def my_attachment(uid: str, name: str, member: CurrentMember, db: Db) -> Response:
    raw = await agenda.attachment(db, member.person.id, uid, name)
    # Only a real PDF opens in the browser. Anything else is a download, so that no file of the
    # station's folder runs as a page of this app.
    pdf = raw.startswith(b"%PDF-")
    return Response(
        raw,
        media_type="application/pdf" if pdf else "application/octet-stream",
        headers={
            "Content-Disposition": f"{'inline' if pdf else 'attachment'}; filename*=UTF-8''{quote(name, safe='')}",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store",
        },
    )


@router.post("/calendar-token", response_model=CalendarOut)
async def new_calendar(member: CurrentMember, db: Db) -> CalendarOut:
    """A new address for this member's calendar. The one before stops working."""
    await hold(db, member)
    secret = await calendar.new_secret(db, member.person.id)
    return CalendarOut(url=f"{settings.public_url.strip().rstrip('/')}/api/crew/calendar/{secret}.ics")


@router.delete("/calendar-token", status_code=status.HTTP_204_NO_CONTENT)
async def no_calendar(member: CurrentMember, db: Db) -> None:
    """Switch this member's calendar address off. There is no new one."""
    await hold(db, member)
    await calendar.switch_off(db, member.person.id)


@router.get("/calendar/{token}.ics", response_class=Response, dependencies=[Depends(require_enabled)])
async def calendar_file(token: Annotated[str, Path(max_length=200)], request: Request, db: Db) -> Response:
    person_id = await calendar.owner(db, request, token)
    file = await snapshots.stored(db, "agenda")
    events = await agenda.for_calendar(db, person_id)
    body = calendar.render(events, file.generated_at) if file else calendar.render([], snapshots.EPOCH)
    return Response(body, media_type="text/calendar; charset=utf-8", headers={"Cache-Control": "private, no-store"})


# --- messages ---------------------------------------------------------------------------------


def _targets(groups: list[people.CrewGroup]) -> list[TargetGroup]:
    return [TargetGroup(key=g.key, name=g.name, short=g.short, kind=g.kind, people=len(g.members)) for g in groups]


@router.get("/messages", response_model=list[MessageOut])
async def my_messages(member: CurrentMember, db: Db) -> list[MessageOut]:
    return await messages.of_member(db, member)


@router.post("/messages", response_model=MessageSentOut, status_code=status.HTTP_201_CREATED)
async def write_message(body: MessageIn, author: MessageAuthor, db: Db) -> MessageSentOut:
    return await messages.write(db, author, body)


@router.get("/messages/groups", response_model=list[TargetGroup])
async def message_groups(_reader: MessageReader, db: Db) -> list[TargetGroup]:
    """The groups a message can go to."""
    return _targets(await people.groups(db))


@router.get("/dispatch/groups", response_model=list[TargetGroup])
async def dispatch_groups(_op: Operator, db: Db) -> list[TargetGroup]:
    """The groups an alarm by hand can go to."""
    return _targets(await people.groups(db))


@router.get("/messages/{message_id}/answers", response_model=MessageAnswersOut)
async def message_answers(
    message_id: Annotated[str, Path(max_length=200)], reader: MessageReader, db: Db
) -> MessageAnswersOut:
    """An officer gives the message's id, a program its own ``external_ref``."""
    return await messages.answers(db, reader, message_id)


@router.put("/messages/{message_id}/answer", status_code=status.HTTP_204_NO_CONTENT)
async def put_choice(message_id: uuid.UUID, body: ChoiceIn, member: CurrentMember, db: Db) -> None:
    await messages.choose(db, member, message_id, body.choice)


@router.put("/messages/{message_id}/read", status_code=status.HTTP_204_NO_CONTENT)
async def put_read(message_id: uuid.UUID, member: CurrentMember, db: Db) -> None:
    await messages.mark_read(db, member, message_id)
