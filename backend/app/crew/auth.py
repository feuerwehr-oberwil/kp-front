"""Who may call a crew route: a member's phone, an operator, or the sender with its key.

⚠️ A crew session is none of the app's other sessions. It has its own cookie, and the cookie holds a
random secret whose hash is a row in ``crew_sessions`` – not a token this app signs. So no other
dependency can read it as a login, and deleting the row ends it with the next request.

A session is good while its person is on the roster. The check runs on every request.
"""

import base64
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import Annotated, Literal, NamedTuple

from fastapi import Cookie, Depends, Header, HTTPException, Request, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth.capture_limiter import CaptureLimiter
from ..auth.client_ip import client_ip
from ..auth.cookies import _set_session_cookie
from ..auth.dependencies import get_current_admin, get_editor_or_admin
from ..auth.secret_token import SecretGate, secret_matches
from ..config import settings
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import dialect_insert, execute_dml, get_db
from ..deployment_config import read_config
from ..models import Personnel, User
from . import people
from .models import CrewDevice, CrewInvite, CrewInviteClick, CrewSession

CREW_COOKIE = "crew_session"
#: No route outside reads the cookie, so the browser sends it nowhere else.
CREW_COOKIE_PATH = "/api/crew"
#: The longest a browser keeps a cookie. Each day of use starts it again (``touch``).
SESSION_TTL = timedelta(days=400)
INVITE_TTL = timedelta(days=14)
#: ``last_seen_at`` moves at most this often, so reading does not write each time
SEEN_EVERY = timedelta(minutes=10)

#: Wide on purpose: on an introduction evening the whole brigade signs in behind one address. The
#: secrets are 256 random bits; this only keeps a script from keeping the database busy.
invite_limiter = CaptureLimiter(lambda: (100.0, 2.0))

_not_signed_in = HTTPException(status.HTTP_401_UNAUTHORIZED, "Nicht angemeldet")
_bad_invite = HTTPException(
    status.HTTP_401_UNAUTHORIZED,
    "Dieser Anmelde-Link ist abgelaufen oder schon benutzt. Bitte einen neuen verlangen.",
)


def hash_secret(secret: str) -> str:
    # 256 random bits: nothing to stretch, unlike a PIN
    return hashlib.sha256(secret.encode()).hexdigest()


#: What the last look at ``crew.enabled`` said, True before the first. While it is False the minute job
#: (app/scheduler.py) does not even ask the database: each crew request looks again.
maybe_on = True


async def is_on(db: AsyncSession) -> bool:
    global maybe_on
    maybe_on = (await read_config(db)).crew.enabled
    return maybe_on


async def require_enabled(db: AsyncSession = Depends(get_db)) -> None:
    if not await is_on(db):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Der Mannschafts-Zugang ist nicht eingeschaltet")


@dataclass(frozen=True)
class Member:
    """The caller of a member's route."""

    person: Personnel
    session: CrewSession


async def _live_session(db: AsyncSession, cookie: str | None) -> Member | None:
    if not cookie:
        return None
    row = (
        await db.execute(
            select(CrewSession, Personnel)
            .join(Personnel, Personnel.id == CrewSession.person_id)
            .where(
                CrewSession.token_hash == hash_secret(cookie),
                CrewSession.expires_at > datetime.now(UTC),
                Personnel.is_active.is_(True),
            )
            .execution_options(populate_existing=True)
        )
    ).one_or_none()
    return Member(person=row[1], session=row[0]) if row else None


async def get_member(
    crew_session: Annotated[str | None, Cookie()] = None,
    db: AsyncSession = Depends(get_db),
    _on: None = Depends(require_enabled),
) -> Member:
    member = await _live_session(db, crew_session)
    if member is None:
        raise _not_signed_in
    now = datetime.now(UTC)
    if now - member.session.last_seen_at > SEEN_EVERY:
        await _update_session(db, member, last_seen_at=now)
        # Done before the request's own work: that locks the person first (people.lock).
        await db.commit()
    return member


async def _update_session(db: AsyncSession, member: Member, **values: datetime) -> None:
    """Nothing happens when the session ended meanwhile."""
    stmt = update(CrewSession).where(CrewSession.id == member.session.id).values(**values)
    await execute_dml(db, stmt.execution_options(synchronize_session=False))


async def hold(db: AsyncSession, member: Member, *others: uuid.UUID) -> None:
    """Before a member's request gives or takes access: lock the people it touches, and check that
    this session was not ended since the request came in."""
    on_roster = await people.lock(db, {member.person.id, *others})
    alive = select(CrewSession.id).where(CrewSession.id == member.session.id)
    if member.person.id not in on_roster or (await db.execute(alive)).first() is None:
        raise _not_signed_in


# ``require_enabled`` stands first in these two: FastAPI asks in this order, and while the module is
# off everybody gets the 404, signed in or not.
async def get_operator(
    _on: Annotated[None, Depends(require_enabled)], user: Annotated[User | None, Depends(get_editor_or_admin)]
) -> User | None:
    """An editor or the deployment admin."""
    return user


async def get_admin(
    _on: Annotated[None, Depends(require_enabled)], _admin: Annotated[None, Depends(get_current_admin)]
) -> None:
    return None


def bearer(authorization: str | None) -> str | None:
    return authorization[7:].strip() if authorization and authorization[:7].lower() == "bearer " else None


_SENDER = SecretGate(
    disabled_detail="Der Alarmversand ist nicht eingerichtet (kein Schlüssel gesetzt)",
    invalid_detail="Alarmversand-Schlüssel fehlt oder ist falsch",
)


async def require_sender(
    authorization: Annotated[str | None, Header()] = None,
    db: AsyncSession = Depends(get_db),
    _on: None = Depends(require_enabled),
) -> None:
    await load_credentials(db)
    _SENDER.check(credential("crew_sender_key") or None, bearer(authorization))


_ANSWERS = SecretGate(
    disabled_detail="Die Antworten sind nicht freigegeben (kein Schlüssel gesetzt)",
    invalid_detail="Schlüssel für die Antworten fehlt oder ist falsch",
)


async def require_answers_reader(
    authorization: Annotated[str | None, Header()] = None,
    db: AsyncSession = Depends(get_db),
    _on: None = Depends(require_enabled),
) -> bool:
    """A program that shows who comes: with its own key, or the sender with the sender's. True = it may
    read names, the sender may not."""
    await load_credentials(db)
    key = bearer(authorization)
    if (sender := credential("crew_sender_key")) and secret_matches(key, sender):
        return False
    _ANSWERS.check(credential("crew_answers_key") or None, key)
    return True


_MESSAGES = SecretGate(
    disabled_detail="Mitteilungen von Programmen sind nicht freigegeben (kein Schlüssel gesetzt)",
    invalid_detail="Schlüssel für Mitteilungen fehlt oder ist falsch",
)


class Program(StrEnum):
    """A program that writes messages, by its key."""

    #: may ask questions, and reads the answers to its own
    POLLS = "polls"
    #: only writes notices
    NOTICES = "notices"
    #: the alarm sender, with its own key; only writes notices too
    SENDER = "sender"


async def get_message_author(
    authorization: Annotated[str | None, Header()] = None,
    crew_session: Annotated[str | None, Cookie()] = None,
    db: AsyncSession = Depends(get_db),
    _on: None = Depends(require_enabled),
) -> Member | Program:
    """An officer on their phone, or a program with its key. A request that offers a key is judged by
    the key alone."""
    if authorization is not None:
        await load_credentials(db)
        key = bearer(authorization)
        for name, program in (("crew_notices_key", Program.NOTICES), ("crew_sender_key", Program.SENDER)):
            if (secret := credential(name)) and secret_matches(key, secret):
                return program
        _MESSAGES.check(credential("crew_messages_key") or None, key)
        return Program.POLLS
    member = await get_member(crew_session, db)
    if not any(g.officers and member.person.id in g.members for g in await people.groups(db)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Offiziere schreiben Mitteilungen")
    return member


async def get_message_reader(
    author: Annotated[Member | Program, Depends(get_message_author)],
) -> Member | Program:
    if isinstance(author, Program) and author is not Program.POLLS:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Dieser Schlüssel schreibt nur Meldungen")
    return author


CurrentMember = Annotated[Member, Depends(get_member)]
Operator = Annotated[User | None, Depends(get_operator)]
Admin = Annotated[None, Depends(get_admin)]
Sender = Annotated[None, Depends(require_sender)]
MessageAuthor = Annotated[Member | Program, Depends(get_message_author)]
MessageReader = Annotated[Member | Program, Depends(get_message_reader)]
AnswersReader = Annotated[bool, Depends(require_answers_reader)]


# --- the invitation and the session it opens --------------------------------------------------


class Invitation(NamedTuple):
    id: uuid.UUID
    #: None = the link works no more
    secret: str | None
    expires_at: datetime | None
    state: Literal["new", "open", "used", "ended"]


def _invite_secret(invite_id: uuid.UUID) -> str:
    """Made from the server's own key, so that a link that is still open can be shown again. The table
    has only its hash."""
    digest = hmac.new(settings.secret_key.encode(), f"crew-invite:{invite_id}".encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


async def mint_invite(db: AsyncSession, person_id: uuid.UUID) -> Invitation:
    """A new link for this person, whom the caller locked (``people.lock``). An older one that nobody
    used stops working."""
    await execute_dml(db, delete(CrewInvite).where(CrewInvite.person_id == person_id, CrewInvite.used_at.is_(None)))
    invite_id, expires_at = uuid.uuid4(), datetime.now(UTC) + INVITE_TTL
    secret = _invite_secret(invite_id)
    db.add(CrewInvite(id=invite_id, person_id=person_id, token_hash=hash_secret(secret), expires_at=expires_at))
    await db.flush()
    return Invitation(invite_id, secret, expires_at, "new")


def _still_open(row: CrewInvite) -> str | None:
    """The secret of a link that works. None too for one made under another server key: it cannot be
    shown any more."""
    secret = _invite_secret(row.id)
    works = row.used_at is None and row.expires_at > datetime.now(UTC) and row.token_hash == hash_secret(secret)
    return secret if works else None


async def invite(db: AsyncSession, person_id: uuid.UUID, replaces: uuid.UUID | None) -> Invitation:
    """The open link of this person, whom the caller locked, or a new one if they have none. ``replaces``
    names the open link that a new one shall end; if that is no longer the open one, the open one stays.
    """
    for row in (await db.execute(select(CrewInvite).where(CrewInvite.person_id == person_id))).scalars():
        if row.id != replaces and (secret := _still_open(row)):
            return Invitation(row.id, secret, row.expires_at, "open")
    return await mint_invite(db, person_id)


async def click(db: AsyncSession, operation_id: uuid.UUID, person_id: uuid.UUID | None) -> tuple[CrewInviteClick, bool]:
    """The record of one click on «Einladen», and whether this call is the first with its id. The same
    click twice at once: the second waits here for the first."""
    target = str(person_id) if person_id else "all"
    stmt = dialect_insert(db)(CrewInviteClick).values(id=operation_id, target=target, made={})
    first = (await db.execute(stmt.on_conflict_do_nothing().returning(CrewInviteClick.id))).first() is not None
    row = await db.get_one(CrewInviteClick, operation_id, populate_existing=True)
    if row.target != target:
        raise HTTPException(status.HTTP_409_CONFLICT, "Diese operation_id gehört zu einer anderen Einladung")
    return row, first


async def made_before(db: AsyncSession, row: CrewInviteClick) -> dict[uuid.UUID, Invitation]:
    """What this click made, as it is now. Nothing new: a link that is gone stays gone."""
    await people.lock(db, map(uuid.UUID, row.made))
    out = {}
    for person_id, (invite_id, state) in row.made.items():
        link = await db.get(CrewInvite, uuid.UUID(invite_id), populate_existing=True)
        secret = _still_open(link) if link else None
        if secret is None or link is None:
            state = "used" if link and link.used_at else "ended"
        out[uuid.UUID(person_id)] = Invitation(uuid.UUID(invite_id), secret, link.expires_at if link else None, state)
    return out


def _set_cookie(response: Response, secret: str) -> None:
    _set_session_cookie(response, CREW_COOKIE, secret, int(SESSION_TTL.total_seconds()), path=CREW_COOKIE_PATH)


async def redeem(db: AsyncSession, request: Request, response: Response, invite: str, old_cookie: str | None) -> None:
    """Turn one invitation into one session."""
    if wait := invite_limiter.check(client_ip(request)):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Zu viele Versuche – bitte kurz warten",
            headers={"Retry-After": str(wait)},
        )
    this = CrewInvite.token_hash == hash_secret(invite)
    person_id = (await db.execute(select(CrewInvite.person_id).where(this))).scalar_one_or_none()
    if person_id is None:
        raise _bad_invite
    old = await _live_session(db, old_cookie)
    on_roster = await people.lock(db, {person_id, *([old.person.id] if old else [])})
    now = datetime.now(UTC)
    used = await execute_dml(
        db,
        update(CrewInvite)
        .where(this, CrewInvite.used_at.is_(None), CrewInvite.expires_at > now)
        .values(used_at=now)
        .execution_options(synchronize_session=False),
    )
    if person_id not in on_roster or not used.rowcount:
        raise _bad_invite
    secret = secrets.token_urlsafe(32)
    session = CrewSession(person_id=person_id, token_hash=hash_secret(secret), expires_at=now + SESSION_TTL)
    db.add(session)
    await db.flush()
    if old := await _live_session(db, old_cookie):
        # The phone signs in again. For the same person it keeps ringing meanwhile; for another
        # person its device goes with the old session.
        if old.person.id == person_id:
            await execute_dml(
                db,
                update(CrewDevice)
                .where(CrewDevice.session_id == old.session.id)
                .values(session_id=session.id)
                .execution_options(synchronize_session=False),
            )
        await end_session(db, old.session.id)
    _set_cookie(response, secret)


async def end_session(db: AsyncSession, session_id: uuid.UUID) -> None:
    """Sign one phone out. Its devices go with it (foreign key), so it stops ringing."""
    await execute_dml(db, delete(CrewSession).where(CrewSession.id == session_id))


async def touch(db: AsyncSession, member: Member, response: Response, cookie: str | None) -> None:
    """Start the session's lifetime again, at most once a day."""
    now = datetime.now(UTC)
    if cookie and member.session.expires_at - now < SESSION_TTL - timedelta(days=1):
        await _update_session(db, member, expires_at=now + SESSION_TTL)
        _set_cookie(response, cookie)
