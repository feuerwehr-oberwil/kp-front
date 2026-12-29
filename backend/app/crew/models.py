"""The tables of the crew module (docs/crew.md). Registered through ``app.models``.

A member is a ``personnel`` row, never a ``users`` row: nothing here gives an operator right.
"""

import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import Boolean, DateTime, ForeignKey, String, Text, delete, exists, func, inspect, or_, select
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


#: What signs a person in or reads their data without a session. It ends with a lost phone too.
PERSONAL_SECRETS = (CrewInvite,)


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
