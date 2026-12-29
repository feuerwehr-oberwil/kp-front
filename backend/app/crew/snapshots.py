"""The station files the crew module reads through the station index: alarm groups, contacts and Termine.

The index, the token and the checksum rule are ``app.station_index``'s. ``KNOWN_KINDS`` there is
shared with KP Rück, so the versions this module reads are checked here.

A bad file changes nothing. The last good one stays when the new one cannot be read, does not
validate, is incomplete, is older than the last or comes from the future – and when it is short:
it would take away more than ``roster.snapshotMaxDeactivatePct`` of what is there, or a whole group.
A short file waits for a person (``force``, POST /api/crew/sync).
"""

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Any, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import connector_state, station_index
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..models import Personnel, PersonnelExternalIdentity
from ..personnel import RosterUnreadableError
from ..roster_snapshot import ProviderKey
from ..roster_snapshot_ingest import FUTURE_TOLERANCE_MIN, deactivation_limit, digest
from ..roster_snapshot_sync import roster_policy
from . import source
from .models import CrewSnapshot

logger = logging.getLogger(__name__)

#: The ``connector_states`` row of these files; ``detail`` has one entry per kind.
CONNECTOR = "crew_data"

#: the time stamp of a calendar without a file
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


class _Snapshot(BaseModel):
    """The envelope every file shares. Unknown keys are dropped, so nothing unexpected is stored."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    generated_at: AwareDatetime
    provider: ProviderKey
    complete: Literal[True]
    count: int = Field(ge=0)


class Group(BaseModel):
    key: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)
    short: str | None = Field(default=None, max_length=32)
    #: the names an alarm source uses for this group
    codes: list[str] = Field(default_factory=list, max_length=50)
    kind: Literal["alarm", "function", "test"]
    members: list[str] = Field(max_length=5000)


class GroupsSnapshot(_Snapshot):
    schema_: Literal["groups-snapshot/1"] = Field(alias="schema")
    groups: list[Group] = Field(max_length=500)

    @model_validator(mode="after")
    def _check(self) -> "GroupsSnapshot":
        if self.count != len(self.groups):
            raise ValueError(f"count is {self.count}, the file has {len(self.groups)} groups")
        if len({g.key for g in self.groups}) != len(self.groups):
            raise ValueError("a group key is used twice")
        return self


class Contact(BaseModel):
    external_id: str = Field(min_length=1, max_length=200)
    email: str = Field(min_length=3, max_length=320, pattern=r"^[^@\s,;<>]+@[^@\s,;<>]+$")


class ContactsSnapshot(_Snapshot):
    schema_: Literal["contacts-snapshot/1"] = Field(alias="schema")
    people: list[Contact] = Field(max_length=5000)

    @model_validator(mode="after")
    def _check(self) -> "ContactsSnapshot":
        if self.count != len(self.people):
            raise ValueError(f"count is {self.count}, the file has {len(self.people)} people")
        if len({p.external_id for p in self.people}) != len(self.people):
            raise ValueError("a person is listed twice")
        return self


class Attachment(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    #: relative to the index's folder, like a ``path`` in the index
    url_path: str = Field(max_length=300, pattern=r"^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$")
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")

    @field_validator("url_path")
    @classmethod
    def _inside(cls, v: str) -> str:
        if {".", ".."} & set(v.split("/")):
            raise ValueError("url_path leaves the folder")
        return v


class Note(BaseModel):
    external_id: str = Field(min_length=1, max_length=200)
    text: str = Field(max_length=4000)


class Event(BaseModel):
    uid: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=500)
    start: AwareDatetime
    end: AwareDatetime
    all_day: bool
    place: str = Field(max_length=500)
    text: str = Field(max_length=20_000)
    cancelled: bool
    attachments: list[Attachment] = Field(max_length=50)
    people: list[str] = Field(max_length=5000)
    #: one line for one person
    notes: list[Note] = Field(max_length=5000)

    @model_validator(mode="after")
    def _order(self) -> "Event":
        if self.end < self.start:
            raise ValueError("an event ends before it starts")
        return self


class AgendaSnapshot(_Snapshot):
    schema_: Literal["agenda-snapshot/1"] = Field(alias="schema")
    events: list[Event] = Field(max_length=20_000)

    @model_validator(mode="after")
    def _check(self) -> "AgendaSnapshot":
        if self.count != len(self.events):
            raise ValueError(f"count is {self.count}, the file has {len(self.events)} events")
        if len({e.uid for e in self.events}) != len(self.events):
            raise ValueError("a uid is used twice")
        return self


def _coming_events(doc: dict[str, Any], now: datetime) -> set[str]:
    """Who is expected at what is still to come. Single ones may
    go; many at once mean a short file."""
    return {f"{e['uid']}\n{p}" for e in doc["events"] if datetime.fromisoformat(e["end"]) > now for p in e["people"]}


def _memberships(doc: dict[str, Any], _now: datetime) -> set[str]:
    return {f"{g['key']}\n{m}" for g in doc["groups"] for m in g["members"]}


def _contacts(doc: dict[str, Any], _now: datetime) -> set[str]:
    return {p["external_id"] for p in doc["people"]}


def _lost_group(old: dict[str, Any], new: dict[str, Any], old_ids: set[str], new_ids: set[str]) -> str | None:
    """A group that is gone, or whose members in the file are nobody on the roster any more."""
    members = {g["key"]: new_ids.intersection(g["members"]) for g in new["groups"]}
    for group in old["groups"]:
        if group["key"] not in members:
            return f"group {group['key']!r} is not in the file"
        if old_ids.intersection(group["members"]) and not members[group["key"]]:
            return f"group {group['key']!r} would have nobody"
    return None


def day_over(end: datetime, now: datetime) -> bool:
    """The day of ``end`` is over, by the station's own offset. Midnight still belongs to the day before."""
    last = end - timedelta(minutes=1)
    return datetime.combine(last.date() + timedelta(days=1), time.min, end.tzinfo) <= now


def _keep_removed(old: dict[str, Any], new: dict[str, Any], now: datetime) -> None:
    """Add ``removed`` to the new agenda: who is no longer expected at what, until its day is over.
    A calendar program only drops an entry that it sees cancelled (crew/calendar). Each entry keeps
    the publisher whose ids name its people, so it outlives a change of the publisher."""
    expected = {e["uid"]: set(e["people"]) for e in new["events"]}
    gone: dict[tuple[str, str], dict[str, Any]] = {}
    for event in [*old.get("removed", []), *({**e, "provider": old["provider"]} for e in old["events"])]:
        key = (event["provider"], event["uid"])
        still = expected.get(event["uid"], set()) if event["provider"] == new["provider"] else set()
        people = set(event["people"]) - still
        if people and not day_over(datetime.fromisoformat(event["end"]), now):
            people |= set(gone.get(key, {}).get("people", ()))
            gone[key] = {**event, "people": sorted(people), "text": "", "notes": [], "attachments": []}
    new["removed"] = list(gone.values())


@dataclass(frozen=True)
class Kind:
    model: type[_Snapshot]
    #: the contract version this build reads
    schema: str
    #: what must not disappear in number
    items: Callable[[dict[str, Any], datetime], set[str]]
    #: A further reason to hold a file back. The sets are the ids of people on the roster, by the
    #: old and by the new file's publisher.
    hold: Callable[[dict[str, Any], dict[str, Any], set[str], set[str]], str | None] = lambda *_: None
    #: what the stored file keeps of the one before
    carry: Callable[[dict[str, Any], dict[str, Any], datetime], None] = lambda _old, _new, _now: None


KINDS: dict[str, Kind] = {
    "groups": Kind(GroupsSnapshot, "groups-snapshot/1", _memberships, _lost_group),
    "contacts": Kind(ContactsSnapshot, "contacts-snapshot/1", _contacts),
    "agenda": Kind(AgendaSnapshot, "agenda-snapshot/1", _coming_events, carry=_keep_removed),
}


class SnapshotRefusedError(ValueError):
    """The file is not taken. ``held`` = a person may release it. Never quotes a value of the file."""

    def __init__(self, reason: str, *, held: bool = False) -> None:
        super().__init__(reason)
        self.held = held


def parse(kind: str, raw: bytes) -> _Snapshot:
    try:
        return KINDS[kind].model.model_validate_json(raw)
    except ValidationError as e:
        # The place and the rule, never the input: a contacts file holds addresses.
        first = e.errors(include_input=False, include_url=False)[0]
        where = ".".join(str(p) for p in first["loc"]) or "(root)"
        raise SnapshotRefusedError(f"{kind} file is not valid at {where}: {first['type']}") from None


async def by_external_id(db: AsyncSession, provider: str) -> dict[str, uuid.UUID]:
    """The active people one publisher knows, by its own id."""
    rows = await db.execute(
        select(PersonnelExternalIdentity.external_id, Personnel.id)
        .join(Personnel, Personnel.id == PersonnelExternalIdentity.personnel_id)
        .where(PersonnelExternalIdentity.provider == provider, Personnel.is_active.is_(True))
    )
    return dict(rows.tuples().all())


async def check(
    db: AsyncSession, kind: str, old: CrewSnapshot | None, new: _Snapshot, *, now: datetime, max_pct: int, force: bool
) -> None:
    """Raise when ``new`` must not replace ``old``. ``force`` releases a short or an older file only."""
    if new.generated_at > now + timedelta(minutes=FUTURE_TOLERANCE_MIN):
        raise SnapshotRefusedError(f"{kind} file is from the future – check the publisher's clock")
    if old is None or force:
        return
    if new.provider == old.provider and new.generated_at < old.generated_at:
        raise SnapshotRefusedError(f"{kind} file is older than the one in use")
    doc = new.model_dump(mode="json", by_alias=True)
    before = KINDS[kind].items(old.doc, now)
    lost = len(before - KINDS[kind].items(doc, now))
    if lost and (lost == len(before) or lost > deactivation_limit(len(before), max_pct)):
        raise SnapshotRefusedError(f"held: {kind} file would remove {lost} of {len(before)} entries", held=True)
    old_ids, new_ids = [set(await by_external_id(db, p)) for p in (old.provider, new.provider)]
    if reason := KINDS[kind].hold(old.doc, doc, old_ids, new_ids):
        raise SnapshotRefusedError(f"held: {reason}", held=True)


def configured() -> bool:
    return bool(credential("station_index_source"))


async def stored(db: AsyncSession, kind: str) -> CrewSnapshot | None:
    return await db.get(CrewSnapshot, kind)


async def _take(
    db: AsyncSession, index: station_index.StationIndex, kind: str, *, max_pct: int, force: bool
) -> dict[str, Any]:
    entry = index.entry(kind)
    if entry is None:
        return {"state": "not_listed"}
    if entry.schema_ != KINDS[kind].schema:
        raise SnapshotRefusedError(
            f"index lists {kind} as {entry.schema_!r}; this version reads {KINDS[kind].schema!r}"
        )
    # Locked: a manual read beside the scheduled one must compare with what the first one stored.
    old = await db.get(CrewSnapshot, kind, with_for_update=True, populate_existing=True)
    if old is not None and old.sha256 == entry.sha256:
        return {"state": "unchanged"}
    raw = await station_index.read_kind(
        credential("station_index_source"),
        index,
        kind,
        credential("station_index_token") or None,
        transport=source.transport(),
    )
    assert raw is not None  # noqa: S101 – the index lists the kind
    new = parse(kind, raw)
    await check(db, kind, old, new, now=datetime.now(UTC), max_pct=max_pct, force=force)
    doc = new.model_dump(mode="json", by_alias=True)
    if old is not None:
        KINDS[kind].carry(old.doc, doc, datetime.now(UTC))
    row = old or CrewSnapshot(kind=kind)
    row.provider, row.generated_at, row.sha256 = new.provider, new.generated_at, digest(raw)
    row.doc = doc
    db.add(row)
    return {"state": "applied", "count": new.count}


async def run(db: AsyncSession, *, force: bool = False) -> dict[str, Any]:
    """Read every kind once and record the outcome. One bad file does not stop the others.
    Commits. Returns ``{kind: {state, reason?, count?}}``."""
    await load_credentials(db)
    if not configured():
        raise ValueError("no station index configured")
    detail: dict[str, Any] = {}
    error: str | None = None
    try:
        policy = await roster_policy(db)
        if isinstance(policy, RosterUnreadableError):
            raise policy
        index, _sha = await station_index.read_index(
            credential("station_index_source"),
            credential("station_index_token") or None,
            transport=source.transport(),
        )
        for kind in KINDS:
            try:
                detail[kind] = await _take(db, index, kind, max_pct=policy[1], force=force)
            except ValueError as e:
                held = isinstance(e, SnapshotRefusedError) and e.held
                detail[kind] = {"state": "held" if held else "refused", "reason": str(e)[:400]}
                error = error or str(e)[:400]
    except ValueError as e:
        error = str(e)[:400]
    await connector_state.record(db, CONNECTOR, ok=error is None, error=error, detail=detail)
    await db.commit()
    if error:
        logger.warning("Crew files: %s", error)
    return detail


async def due(db: AsyncSession) -> bool:
    """The roster's interval passed since the last attempt."""
    policy = await roster_policy(db)
    last = (await connector_state.states(db, (CONNECTOR,)))[CONNECTOR]["lastAttempt"]
    if last is None or isinstance(policy, RosterUnreadableError):
        return True
    then = datetime.fromisoformat(last)
    then = then if then.tzinfo else then.replace(tzinfo=UTC)
    return datetime.now(UTC) - then >= timedelta(minutes=policy[0])
