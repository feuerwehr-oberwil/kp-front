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
from ..database import execute_dml, get_db
from ..deployment_config import read_config
from ..models import Personnel, User
from . import people
from .models import CrewDevice, CrewInvite, CrewSession

CREW_COOKIE = "crew_session"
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


async def require_enabled(db: AsyncSession = Depends(get_db)) -> None:
    if not (await read_config(db)).crew.enabled:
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
        member.session.last_seen_at = now
    return member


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
) -> None:
    """A program that shows who comes: with its own key, or the sender with the sender's."""
    await load_credentials(db)
    key = bearer(authorization)
    if (sender := credential("crew_sender_key")) and secret_matches(key, sender):
        return
    _ANSWERS.check(credential("crew_answers_key") or None, key)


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
        key, notices = bearer(authorization), credential("crew_notices_key")
        if notices and secret_matches(key, notices):
            return Program.NOTICES
        _MESSAGES.check(credential("crew_messages_key") or None, key)
        return Program.POLLS
    member = await get_member(crew_session, db)
    if not any(g.officers and member.person.id in g.members for g in await people.groups(db)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Nur Offiziere schreiben Mitteilungen")
    return member


async def get_message_reader(
    author: Annotated[Member | Program, Depends(get_message_author)],
) -> Member | Program:
    if author is Program.NOTICES:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Dieser Schlüssel schreibt nur Meldungen")
    return author


CurrentMember = Annotated[Member, Depends(get_member)]
Operator = Annotated[User | None, Depends(get_operator)]
Admin = Annotated[None, Depends(get_admin)]
Sender = Annotated[None, Depends(require_sender)]
MessageAuthor = Annotated[Member | Program, Depends(get_message_author)]
MessageReader = Annotated[Member | Program, Depends(get_message_reader)]
AnswersReader = Annotated[None, Depends(require_answers_reader)]


# --- the invitation and the session it opens --------------------------------------------------


class Invitation(NamedTuple):
    id: uuid.UUID
    #: None = the link was used
    secret: str | None
    expires_at: datetime
    state: Literal["new", "open", "used"]


def _invite_secret(invite_id: uuid.UUID) -> str:
    """Made from the server's own key, so that a link that is still open can be shown again. The table
    has only its hash."""
    digest = hmac.new(settings.secret_key.encode(), f"crew-invite:{invite_id}".encode(), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


async def mint_invite(db: AsyncSession, person_id: uuid.UUID, operation_id: uuid.UUID | None = None) -> Invitation:
    """A new link for this person. An older one that nobody used stops working."""
    now = datetime.now(UTC)
    await execute_dml(
        db,
        update(CrewInvite)
        .where(CrewInvite.person_id == person_id, CrewInvite.used_at.is_(None), CrewInvite.expires_at > now)
        .values(expires_at=now)
        .execution_options(synchronize_session=False),
    )
    invite_id = uuid.uuid4()
    secret, expires_at = _invite_secret(invite_id), now + INVITE_TTL
    db.add(
        CrewInvite(
            id=invite_id,
            person_id=person_id,
            token_hash=hash_secret(secret),
            expires_at=expires_at,
            operation_id=operation_id,
        )
    )
    await db.flush()
    return Invitation(invite_id, secret, expires_at, "new")


async def invite(
    db: AsyncSession, person_id: uuid.UUID, operation_id: uuid.UUID, replaces: uuid.UUID | None
) -> Invitation:
    """The person's open link, or a new one if they have none.

    ``operation_id`` = one click: sent again it gives the link it gave before. ``replaces`` names the
    open link that a new one shall end; if that is no longer the open one, the open one stays.
    """
    # Two operators take turns, so the second finds the link of the first.
    await db.execute(select(Personnel.id).where(Personnel.id == person_id).with_for_update())
    rows = (await db.execute(select(CrewInvite).where(CrewInvite.person_id == person_id))).scalars().all()
    same = next((r for r in rows if r.operation_id == operation_id), None)
    if same is not None and same.used_at is not None:
        return Invitation(same.id, None, same.expires_at, "used")
    for row in rows:
        secret = _invite_secret(row.id)
        # A link made under another server key cannot be shown any more.
        shown = row.used_at is None and row.expires_at > datetime.now(UTC) and row.token_hash == hash_secret(secret)
        if shown and row.id != replaces:
            return Invitation(row.id, secret, row.expires_at, "new" if row is same else "open")
    return await mint_invite(db, person_id, operation_id)


def _set_cookie(response: Response, secret: str) -> None:
    _set_session_cookie(response, CREW_COOKIE, secret, int(SESSION_TTL.total_seconds()))


async def redeem(db: AsyncSession, request: Request, response: Response, invite: str, old_cookie: str | None) -> None:
    """Turn one invitation into one session. The UPDATE decides: of two calls at the same moment,
    one finds the link unused."""
    if wait := invite_limiter.check(client_ip(request)):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Zu viele Versuche – bitte kurz warten",
            headers={"Retry-After": str(wait)},
        )
    now = datetime.now(UTC)
    person_id = (
        await db.execute(
            update(CrewInvite)
            .where(
                CrewInvite.token_hash == hash_secret(invite),
                CrewInvite.used_at.is_(None),
                CrewInvite.expires_at > now,
                CrewInvite.person_id.in_(select(Personnel.id).where(Personnel.is_active.is_(True))),
            )
            .values(used_at=now)
            .returning(CrewInvite.person_id)
            .execution_options(synchronize_session=False)
        )
    ).scalar_one_or_none()
    # Locked against the write that takes them off the roster: it must find this session.
    on_roster = select(Personnel.id).where(Personnel.id == person_id, Personnel.is_active.is_(True))
    if (await db.execute(on_roster.with_for_update(read=True))).scalar_one_or_none() is None:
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


def touch(member: Member, response: Response, cookie: str | None) -> None:
    """Start the session's lifetime again, at most once a day."""
    now = datetime.now(UTC)
    if cookie and member.session.expires_at - now < SESSION_TTL - timedelta(days=1):
        member.session.expires_at = now + SESSION_TTL
        _set_cookie(response, cookie)
