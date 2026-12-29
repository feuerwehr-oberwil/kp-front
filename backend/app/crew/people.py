"""People and groups as the crew module sees them: the roster plus the station's published files."""

import uuid
from dataclasses import dataclass

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import execute_dml
from ..models import Personnel, PersonnelExternalIdentity
from . import snapshots
from .models import CrewCalendar, CrewDevice, CrewInvite, CrewSession

#: The group whose members may write messages.
OFFICERS_KEY = "officers"


@dataclass(frozen=True)
class CrewGroup:
    key: str
    name: str
    short: str | None
    codes: list[str]
    kind: str
    #: people on the roster only
    members: frozenset[uuid.UUID]

    @property
    def officers(self) -> bool:
        return self.kind == "function" and self.key == OFFICERS_KEY


async def by_external_id(db: AsyncSession, provider: str) -> dict[str, uuid.UUID]:
    """The active people one publisher knows, by its own id."""
    rows = await db.execute(
        select(PersonnelExternalIdentity.external_id, Personnel.id)
        .join(Personnel, Personnel.id == PersonnelExternalIdentity.personnel_id)
        .where(PersonnelExternalIdentity.provider == provider, Personnel.is_active.is_(True))
    )
    return dict(rows.tuples().all())


async def groups(db: AsyncSession) -> list[CrewGroup]:
    row = await snapshots.stored(db, "groups")
    if row is None:
        return []
    people = await by_external_id(db, row.provider)
    return [
        CrewGroup(
            key=g["key"],
            name=g["name"],
            short=g["short"],
            codes=g["codes"],
            kind=g["kind"],
            members=frozenset(people[m] for m in g["members"] if m in people),
        )
        for g in row.doc["groups"]
    ]


async def emails(db: AsyncSession) -> dict[uuid.UUID, str]:
    """Addresses for the invitation. Never part of an answer to a member or to a machine."""
    row = await snapshots.stored(db, "contacts")
    if row is None:
        return {}
    people = await by_external_id(db, row.provider)
    return {people[p["external_id"]]: p["email"] for p in row.doc["people"] if p["external_id"] in people}


def phone_rings(device: CrewDevice) -> bool:
    """An alarm reaches this phone and it is loud – by what the phone says about itself."""
    return bool(device.push_token and device.checks.get("notifications") and device.checks.get("loud"))


async def sign_out_left(db: AsyncSession) -> None:
    """Remove the sessions, phones, open links and calendar addresses of people who left the roster.

    ``auth.get_member`` refuses them at once; this makes it final, so a person who comes back needs a
    new invitation. The caller commits.
    """
    left = select(Personnel.id).where(Personnel.is_active.is_(False)).scalar_subquery()
    for table in (CrewSession, CrewInvite, CrewCalendar):
        await execute_dml(
            db, delete(table).where(table.person_id.in_(left)).execution_options(synchronize_session=False)
        )
