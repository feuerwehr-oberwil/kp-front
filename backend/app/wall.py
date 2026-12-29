"""What the wall monitor (api/monitor) needs from an alerting system, whichever it is.

The running Einsätze are KP Front's own and come from any intake (`POST /api/alarms`, FireHub, a
hand-made one), so the monitor works without any of this. An alerting system can add who is coming,
alarms that still wait, Termine and Mitteilungen. It does so as a :class:`WallSource`.

To add one: write a module beside ``divera_wall.py`` with an object that fits the Protocol, and name it
in :func:`source`. Nothing in api/monitor or on the page changes.

⚠️ A source gives numbers, never a name or a personnel id, and nothing that is meant for a few people
only. The wall hangs where everybody can read it.
"""

import uuid
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Protocol

from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from .credentials import get as credential


class MonitorEvent(BaseModel):
    title: str
    place: str | None
    start: datetime
    end: datetime | None
    all_day: bool


class MonitorNews(BaseModel):
    title: str
    text: str | None
    at: datetime


class MonitorFeed(BaseModel):
    """The connection to the alerting system."""

    #: its name as people say it
    source: str
    ok: bool
    last_success: datetime | None


@dataclass(frozen=True)
class Categories:
    """The people categories of the alerting system: what a member can do (Offizier, Fahrer C1)."""

    #: in the system's own order
    names: Sequence[str]
    #: the name → its short form
    short: dict[str, str] = field(default_factory=dict)


@dataclass(frozen=True)
class Answers:
    coming: int
    not_coming: int
    #: how many of those coming belong to each category; None = the system does not tell
    by_category: Counter[str] | None = None


@dataclass(frozen=True)
class Ready:
    """Who could come now, by the status people set for themselves. Not an answer to an alarm."""

    ready: int
    total: int
    #: the alarm group's name → how many of it are ready, and how many it has
    groups: dict[str, tuple[int, int]]


@dataclass(frozen=True)
class WaitingAlarm:
    """An alarm the system sent that nobody has opened as an Einsatz yet."""

    id: uuid.UUID
    title: str
    address: str | None
    text: str | None
    lat: float | None
    lng: float | None
    alarmed_at: datetime
    answers: Answers | None


class WallSource(Protocol):
    async def answers(self, db: AsyncSession, incident_id: uuid.UUID, now: datetime) -> Answers | None:
        """Who is coming to an Einsatz. None = nothing known, which is not «nobody»."""

    async def waiting(self, db: AsyncSession, now: datetime) -> list[WaitingAlarm]: ...

    def categories(self) -> Categories | None: ...

    async def ready(self, db: AsyncSession) -> Ready | None:
        """Asked only when the station shows groups (monitor.groups). None = not known now. Answers from
        memory: the wall never waits."""

    def board(self, now: datetime) -> tuple[list[MonitorEvent], list[MonitorNews]]:
        """The next Termine and the newest Mitteilungen. Answers from memory: the wall never waits."""

    async def feed(self, db: AsyncSession, now: datetime) -> MonitorFeed | None:
        """None = the system only sends: no connection to watch and no answers to wait for."""


def source() -> WallSource | None:
    """The connected alerting system that can tell more than the alarm, or None."""
    from .divera_wall import DIVERA  # deferred: a source imports this module

    # the webhook alone is enough: its alarms wait in the pool too
    if credential("divera_access_key") or credential("divera_webhook_secret"):
        return DIVERA
    return None
