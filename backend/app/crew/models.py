"""The tables of the crew module (docs/crew.md). Registered through ``app.models``.

A member is a ``personnel`` row, never a ``users`` row: nothing here gives an operator right.
"""

import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    String,
    Text,
    UniqueConstraint,
    delete,
    exists,
    func,
    inspect,
    or_,
    select,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from ..database import Base

if TYPE_CHECKING:
    from sqlalchemy import Connection

    from ..models import Personnel


def _person_fk() -> ForeignKey:
    return ForeignKey("personnel.id", ondelete="CASCADE")


class CrewSnapshot(Base):
    """The last good file of one kind the station publishes, whole (crew/snapshots.py).

    ``doc`` names people by the publisher's ``external_id``. Who that is was decided when the file was
    taken and stands in ``people``, so a later change of the ids on the roster takes nobody out of a
    group. Only an id that nobody had is filled in later (crew/snapshots.py · ``complete``).
    """

    __tablename__ = "crew_snapshots"

    kind: Mapped[str] = mapped_column(String(32), primary_key=True)
    provider: Mapped[str] = mapped_column(String(32), nullable=False)
    generated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    doc: Mapped[dict] = mapped_column(JSONB, nullable=False)
    #: ``external_id`` → ``personnel.id``
    people: Mapped[dict] = mapped_column(JSONB, nullable=False)


class CrewMember(Base):
    """What the station decides about one person. No row = the defaults."""

    __tablename__ = "crew_members"

    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), primary_key=True)
    #: alarms go to this person's phones
    rings: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")


class CrewInvite(Base):
    """One personal sign-in link. Only the hash of its secret is stored."""

    __tablename__ = "crew_invites"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CrewInviteClick(Base):
    """One click on «Einladen» and what it answered. It outlives the links, so a late repeat neither makes
    nor mails a new one, and a click for everybody stays with the same people."""

    __tablename__ = "crew_invite_clicks"

    #: made by the page
    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    #: a person's id, or ``all``
    target: Mapped[str] = mapped_column(String(36), nullable=False)
    #: person → ``[invite id, state]``
    made: Mapped[dict] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CrewSession(Base):
    """One signed-in phone. Only the hash of the cookie is stored."""

    __tablename__ = "crew_sessions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), nullable=False, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CrewDevice(Base):
    """A phone that can receive alarms. It goes with the session that registered it.

    ``payload_key`` is readable on purpose: it hides alarm texts from the push services, and whoever
    holds this database has the texts anyway. Sealed under SECRET_KEY, a rotated key would silence
    every phone.
    """

    __tablename__ = "crew_devices"

    #: made by the phone, kept for as long as the app is installed
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("crew_sessions.id", ondelete="CASCADE"), nullable=False, index=True
    )
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), nullable=False, index=True)
    platform: Mapped[str] = mapped_column(String(16), nullable=False)
    #: None = the phone has none, or the push service called it dead
    push_token: Mapped[str | None] = mapped_column(Text, nullable=True, unique=True)
    payload_key: Mapped[str] = mapped_column(String(64), nullable=False)
    app_version: Mapped[str] = mapped_column(String(32), nullable=False)
    #: what the phone says about itself: {notifications, loud, battery, location}
    checks: Mapped[dict] = mapped_column(JSONB, nullable=False)
    #: the member switched the alarms off on this phone
    muted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CrewAlarm(Base):
    """One alarm as the sender told it (crew/alarms.py). The sender owns it; nothing here opens an
    Einsatz.

    The people are only added to: an alarm somebody has seen never disappears from their phone,
    also when a restarted sender names fewer people.
    """

    __tablename__ = "crew_alarms"

    #: the sender's own id
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    #: The sender counts up; the higher one wins. It may be a time stamp.
    rev: Mapped[int] = mapped_column(BigInteger, nullable=False)
    #: Every revision the sender told of. A receipt of any other one is not counted.
    revs: Mapped[list] = mapped_column(JSONB, nullable=False)
    kind: Mapped[str] = mapped_column(String(16), nullable=False)
    #: ``shadow`` = only for the record, no phone sees it
    mode: Mapped[str] = mapped_column(String(16), nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    address: Mapped[str] = mapped_column(Text, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    lat: Mapped[float | None] = mapped_column(Float, nullable=True)
    lng: Mapped[float | None] = mapped_column(Float, nullable=True)
    group_keys: Mapped[list] = mapped_column(JSONB, nullable=False)
    dispatched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class CrewAlarmPerson(Base):
    """One person an alarm went to, and their answer. No answer = ``answer`` is None."""

    __tablename__ = "crew_alarm_people"

    alarm_id: Mapped[str] = mapped_column(ForeignKey("crew_alarms.id", ondelete="CASCADE"), primary_key=True)
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), primary_key=True, index=True)
    #: coming | not_coming
    answer: Mapped[str | None] = mapped_column(String(16), nullable=True)
    #: when they pressed it (crew/press.py)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: crew/press.py · Early
    early: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")


class CrewReceipt(Base):
    """A phone's word that a push arrived. ``device_id`` stays when the phone is gone: the row is the
    proof that the alarm got through."""

    __tablename__ = "crew_receipts"

    alarm_id: Mapped[str] = mapped_column(ForeignKey("crew_alarms.id", ondelete="CASCADE"), primary_key=True)
    device_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    rev: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=False)
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), nullable=False, index=True)
    received_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    rang: Mapped[bool] = mapped_column(Boolean, nullable=False)


class CrewDispatch(Base):
    """Whom one order by hand names. The sender answers a repeated ``external_ref`` with the first result
    and rings nobody new, so the same one for other people must not get that far."""

    __tablename__ = "crew_dispatches"

    external_ref: Mapped[str] = mapped_column(String(200), primary_key=True)
    group_keys: Mapped[list[str]] = mapped_column(JSONB, nullable=False)
    person_ids: Mapped[list[str]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class CrewStatus(Base):
    """What a person said about their availability, and what their phone's fence said.
    crew/availability.py decides which of the two holds."""

    __tablename__ = "crew_statuses"

    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), primary_key=True)
    manual: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    manual_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    manual_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: ⚠️ in or out, never a place
    location: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    location_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: crew/press.py · Early
    early: Mapped[list] = mapped_column(JSONB, nullable=False, default=list, server_default="[]")


class CrewAbsence(Base):
    """A planned absence. Deleted when it is over."""

    __tablename__ = "crew_absences"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), nullable=False, index=True)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class CrewCalendar(Base):
    """A member's calendar address. Only the hash of its secret is stored; a new one replaces it."""

    __tablename__ = "crew_calendars"

    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False, unique=True)


class CrewMessage(Base):
    """A message to some people, with or without a question. Written by an officer or a program."""

    __tablename__ = "crew_messages"
    __table_args__ = (UniqueConstraint("program", "external_ref"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    #: crew/auth.py · Program; None = an officer wrote it
    program: Mapped[str | None] = mapped_column(String(16), nullable=True)
    #: the program's own id
    external_ref: Mapped[str | None] = mapped_column(String(200), nullable=True)
    author_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("personnel.id", ondelete="SET NULL"), nullable=True
    )
    title: Mapped[str] = mapped_column(Text, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    #: what one can choose; empty = no question
    choices: Mapped[list] = mapped_column(JSONB, nullable=False)
    answer_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: ids the program gave that nobody had, for a call that comes again
    unknown: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False, index=True
    )


class CrewMessagePerson(Base):
    """One person a message went to: whether they read it and what they chose. Set when it is
    written, so who joins a group later does not get its old messages."""

    __tablename__ = "crew_message_people"

    message_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("crew_messages.id", ondelete="CASCADE"), primary_key=True
    )
    person_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), _person_fk(), primary_key=True, index=True)
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    choice: Mapped[str | None] = mapped_column(Text, nullable=True)
    answered_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


#: What signs a person in or reads their data without a session. It ends with a lost phone too.
PERSONAL_SECRETS = (CrewInvite, CrewCalendar)


def sign_out_who_left(_mapper: Any, connection: "Connection", person: "Personnel") -> None:
    """End a person's sessions, phones and links in the same transaction that takes them off the
    roster, whoever writes it. So somebody who comes back needs a new invitation. Registered on
    ``Personnel`` in ``app.models``. The UPDATE of the row is the lock of crew/people.py · ``lock``.

    It looks first, so a station that never used the module deletes nothing. It does not ask whether the
    module is on: what was given out while it was on must end too."""
    if not person.is_active and inspect(person).attrs.is_active.history.has_changes():
        tables = (CrewSession, *PERSONAL_SECRETS)
        if not connection.scalar(select(or_(*(exists().where(t.person_id == person.id) for t in tables)))):
            return
        for table in tables:
            connection.execute(delete(table).where(table.person_id == person.id))
