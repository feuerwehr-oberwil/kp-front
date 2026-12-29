"""People and groups as the crew module sees them: the roster plus the station's published files."""

import uuid
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import Select, delete, select, union
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import execute_dml
from ..models import Personnel
from . import snapshots
from .models import PERSONAL_SECRETS, CrewDevice, CrewInvite, CrewInviteClick, CrewMember, CrewSession

#: The group whose members may write messages.
OFFICERS_KEY = "officers"
#: How long a click on «Einladen» is remembered, so that its late repeat makes no new link.
KEEP_CLICKS = timedelta(days=400)


@dataclass(frozen=True)
class CrewGroup:
    key: str
    name: str
    short: str | None
    codes: list[str]
    kind: str
    #: people on the roster only
    members: frozenset[uuid.UUID]
    #: ids of members whom nobody on the roster has
    unknown: frozenset[str]

    @property
    def officers(self) -> bool:
        return self.kind == "function" and self.key == OFFICERS_KEY


async def lock(db: AsyncSession, person_ids: Iterable[uuid.UUID]) -> set[uuid.UUID]:
    """Lock these people's rows and return who of them is on the roster.

    Everything that gives or takes access starts here, before any other lock, and then looks again
    at what it relies on. One statement in one order, so two calls wait and never block each other.
    """
    rows = await db.execute(
        select(Personnel.id, Personnel.is_active)
        .where(Personnel.id.in_(set(person_ids)))
        .order_by(Personnel.id)
        # key_share: a new row that only points to the person does not have to wait
        .with_for_update(key_share=True)
    )
    return {person_id for person_id, active in rows.tuples() if active}


async def groups(db: AsyncSession) -> list[CrewGroup]:
    row = await snapshots.stored(db, "groups")
    if row is None:
        return []
    who = await snapshots.on_roster(db, row.people)
    return [
        CrewGroup(
            key=g["key"],
            name=g["name"],
            short=g["short"],
            codes=g["codes"],
            kind=g["kind"],
            members=frozenset(who[m] for m in g["members"] if m in who),
            unknown=frozenset(g["members"]) - row.people.keys(),
        )
        for g in row.doc["groups"]
    ]


async def emails(db: AsyncSession) -> dict[uuid.UUID, str]:
    """Addresses for the invitation. Never part of an answer to a member or to a machine."""
    row = await snapshots.stored(db, "contacts")
    if row is None:
        return {}
    who = await snapshots.on_roster(db, row.people)
    return {who[p["external_id"]]: p["email"] for p in row.doc["people"] if p["external_id"] in who}


async def not_on_list(db: AsyncSession, group_keys: Iterable[str], person_ids: Iterable[uuid.UUID]) -> int:
    """How many of the people an alarm names it is not sent to, because the station does not ring them or
    they switched all their phones off."""
    keys = set(group_keys)
    named = [g for g in await groups(db) if g.key in keys]
    who = set(person_ids).union(*(g.members for g in named))
    listed = select(CrewMember.person_id).where(CrewMember.rings.is_(True), CrewMember.person_id.in_(who))
    unknown = frozenset[str]().union(*(g.unknown for g in named))
    rung = set((await db.execute(listed)).scalars()) - muted_among((await db.execute(live_phones())).scalars())
    return len(who - rung) + len(unknown)


def phone_rings(device: CrewDevice) -> bool:
    """An alarm reaches this phone and it is loud – by what the phone says about itself."""
    heard = device.checks.get("notifications") and device.checks.get("loud")
    return bool(device.push_token and heard and not device.muted)


def all_muted(phones: Iterable[CrewDevice]) -> bool:
    """Of one person's live phones: each one that could receive an alarm is switched off by the member."""
    able = [d.muted for d in phones if d.push_token]
    return bool(able) and all(able)


def muted_among(phones: Iterable[CrewDevice]) -> set[uuid.UUID]:
    """Of the owners of these live phones: who switched the alarms off on all of theirs."""
    of: dict[uuid.UUID, list[CrewDevice]] = defaultdict(list)
    for device in phones:
        of[device.person_id].append(device)
    return {person_id for person_id, theirs in of.items() if all_muted(theirs)}


def live_phones() -> Select[tuple[CrewDevice]]:
    """The phones whose session is still good. A phone without one shows its member nothing."""
    return (
        select(CrewDevice)
        .join(CrewSession, CrewSession.id == CrewDevice.session_id)
        .where(CrewSession.expires_at > datetime.now(UTC))
        .order_by(CrewDevice.created_at)
    )


async def end_phones(db: AsyncSession, person_id: uuid.UUID, device_id: str | None = None) -> bool:
    """End one phone of this person, or everything they are signed in on: the session with its push
    token and text key. The rest that a lost phone may hold goes in both cases (``PERSONAL_SECRETS``).
    False = this person has no such phone.
    """
    await lock(db, [person_id])
    sessions = delete(CrewSession).where(CrewSession.person_id == person_id)
    if device_id is not None:
        phone = select(CrewDevice.session_id).where(CrewDevice.id == device_id, CrewDevice.person_id == person_id)
        sessions = sessions.where(CrewSession.id.in_(phone.scalar_subquery()))
    done = await execute_dml(db, sessions.execution_options(synchronize_session=False))
    if device_id is not None and not done.rowcount:
        return False
    for table in PERSONAL_SECRETS:
        await execute_dml(
            db, delete(table).where(table.person_id == person_id).execution_options(synchronize_session=False)
        )
    return True


async def clean_up(db: AsyncSession) -> None:
    """Remove the sessions that ran out, with their phones. For who left the roster it repeats what
    their change already did (crew/models · ``sign_out_who_left``). The caller commits.
    """
    now = datetime.now(UTC)
    clicks = delete(CrewInviteClick).where(CrewInviteClick.created_at < now - KEEP_CLICKS)
    await execute_dml(db, clicks.execution_options(synchronize_session=False))
    # an old link stays a while: a click sent again learns that it was used
    dead_link = CrewInvite.expires_at < now - timedelta(days=30)
    old = select(CrewSession.person_id).where(CrewSession.expires_at <= now)
    left = select(Personnel.id).where(Personnel.is_active.is_(False))
    tables = (CrewSession, *PERSONAL_SECRETS)
    those = union(
        old,
        select(CrewInvite.person_id).where(dead_link),
        *(select(t.person_id).where(t.person_id.in_(left)) for t in tables),
    )
    who = (await db.execute(those)).scalars().all()
    if not who:
        return
    gone = set(who) - await lock(db, who)
    for stmt in (
        delete(CrewSession).where(CrewSession.person_id.in_(who), CrewSession.expires_at <= now),
        delete(CrewInvite).where(CrewInvite.person_id.in_(who), dead_link),
        *(delete(t).where(t.person_id.in_(gone)) for t in tables),
    ):
        await execute_dml(db, stmt.execution_options(synchronize_session=False))
