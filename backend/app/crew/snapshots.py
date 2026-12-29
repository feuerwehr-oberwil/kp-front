"""The station files the crew module reads through the station index: alarm groups, contacts and Termine.

The index, the token and the checksum rule are ``app.station_index``'s. ``KNOWN_KINDS`` there is
shared with KP Rück, so the versions this module reads are checked here.

A bad file changes nothing. The last good one stays when the new one cannot be read, does not
validate, is incomplete, is older than the last or comes from the future – and when it is short:
it would take away more than ``roster.snapshotMaxDeactivatePct`` of what is there, or a whole group.
A short or older file waits for a person (``release``, POST /api/crew/sync).

Who an ``external_id`` is gets decided when a file is taken, and is stored with it.
"""

import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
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
from .schemas import Release, RosterMatch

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


#: ``external_id`` → the person on the roster
Who = dict[str, uuid.UUID]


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


def _memberships(doc: dict[str, Any], who: Who, _now: datetime) -> set[str]:
    return {f"{g['key']}\n{who[m]}" for g in doc["groups"] for m in g["members"] if m in who}


def _contacts(doc: dict[str, Any], who: Who, _now: datetime) -> set[str]:
    return {str(who[p["external_id"]]) for p in doc["people"] if p["external_id"] in who}


def _lost_group(old: dict[str, Any], new: dict[str, Any], old_who: Who, new_who: Who) -> str | None:
    """A group that is gone, or whose members in the file are nobody on the roster any more."""
    members = {g["key"]: new_who.keys() & g["members"] for g in new["groups"]}
    for group in old["groups"]:
        if group["key"] not in members:
            return f"group «{group['name']}» ({group['key']}) is not in the file"
        if old_who.keys() & group["members"] and not members[group["key"]]:
            return f"group «{group['name']}» ({group['key']}) would have no member on the roster"
    return None


def _coming_events(doc: dict[str, Any], who: Who, now: datetime) -> set[str]:
    """Who is expected at what is still to come. Single ones may go; many at once mean a short file."""
    coming = (e for e in doc["events"] if datetime.fromisoformat(e["end"]) > now)
    return {f"{e['uid']}\n{who.get(p, p)}" for e in coming for p in e["people"]}


def last_day(start: datetime, end: datetime) -> date:
    """By the station's own offset. An end at midnight belongs to the day before, unless it is the start."""
    return max((end - timedelta(minutes=1)).date(), start.date())


def day_over(start: datetime, end: datetime, now: datetime) -> bool:
    return datetime.combine(last_day(start, end) + timedelta(days=1), time.min, end.tzinfo) <= now


def _keep_removed(
    old: dict[str, Any], old_people: dict[str, str], new: dict[str, Any], new_people: dict[str, str], now: datetime
) -> None:
    """Add ``removed`` to the new agenda: who is no longer expected at what, until its day is over.
    A calendar program only drops an entry that it sees cancelled (crew/calendar). ``persons`` are ids of
    our own, so one entry per ``uid`` is enough whichever publisher it came from."""

    def _persons(ids: list[str], people: dict[str, str]) -> set[str]:
        return {people[i] for i in ids if i in people}

    expected = {e["uid"]: _persons(e["people"], new_people) for e in new["events"]}
    was = [({**e, "people": []}, _persons(e["people"], old_people)) for e in old["events"]]
    gone: dict[str, dict[str, Any]] = {}
    for event, persons in [*((e, set(e["persons"])) for e in old.get("removed", [])), *was]:
        left = persons - expected.get(event["uid"], set())
        start, end = datetime.fromisoformat(event["start"]), datetime.fromisoformat(event["end"])
        if left and not day_over(start, end, now):
            left |= set(gone.get(event["uid"], {}).get("persons", ()))
            gone[event["uid"]] = {**event, "persons": sorted(left), "text": "", "notes": [], "attachments": []}
    new["removed"] = list(gone.values())


@dataclass(frozen=True)
class Kind:
    model: type[_Snapshot]
    #: the contract version this build reads
    schema: str
    #: what must not disappear in number
    items: Callable[[dict[str, Any], Who, datetime], set[str]]
    #: the ids that are resolved when the file is taken
    ids: Callable[[dict[str, Any]], set[str]]
    #: a further reason to hold a file back: the old and the new file, and who is who in each
    hold: Callable[[dict[str, Any], dict[str, Any], Who, Who], str | None] = lambda *_: None
    #: What the stored file keeps of the one before: the old and the new file, each with its ``people``.
    carry: Callable[[dict[str, Any], dict[str, str], dict[str, Any], dict[str, str], datetime], None] = lambda *_: None


KINDS: dict[str, Kind] = {
    "groups": Kind(
        GroupsSnapshot,
        "groups-snapshot/1",
        _memberships,
        lambda doc: {m for g in doc["groups"] for m in g["members"]},
        _lost_group,
    ),
    "contacts": Kind(
        ContactsSnapshot, "contacts-snapshot/1", _contacts, lambda doc: {p["external_id"] for p in doc["people"]}
    ),
    "agenda": Kind(
        AgendaSnapshot,
        "agenda-snapshot/1",
        _coming_events,
        lambda doc: {p for e in doc["events"] for p in e["people"]},
        carry=_keep_removed,
    ),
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


async def roster_ids(db: AsyncSession, provider: str) -> dict[str, str]:
    """Everybody one publisher knows, by its own id, also who left."""
    rows = await db.execute(
        select(PersonnelExternalIdentity.external_id, PersonnelExternalIdentity.personnel_id).where(
            PersonnelExternalIdentity.provider == provider
        )
    )
    return {external_id: str(person_id) for external_id, person_id in rows.tuples()}


async def on_roster(db: AsyncSession, resolved: dict[str, str]) -> Who:
    """``CrewSnapshot.people`` without who left the roster."""
    active = set((await db.execute(select(Personnel.id).where(Personnel.is_active.is_(True)))).scalars())
    return {e: p for e, p in ((e, uuid.UUID(p)) for e, p in resolved.items()) if p in active}


async def _resolve(
    db: AsyncSession, kind: str, old: CrewSnapshot | None, provider: str, doc: dict[str, Any]
) -> dict[str, str]:
    """Who is who in a new file. An id that the roster lacks right now, for example in the middle of an
    import, stays who it was in the file before."""
    before = old.people if old is not None and old.provider == provider else {}
    known = before | await roster_ids(db, provider)
    return {e: known[e] for e in KINDS[kind].ids(doc) if e in known}


async def complete(db: AsyncSession) -> None:
    """Fill in who came to the roster after the file that names them. Nobody is taken out or
    exchanged. The caller commits."""
    for kind in KINDS:
        row = await db.get(CrewSnapshot, kind, with_for_update=True, populate_existing=True)
        if row is None:
            continue
        there = set((await db.execute(select(Personnel.id))).scalars())
        kept = {e: p for e, p in row.people.items() if uuid.UUID(p) in there}
        now = await roster_ids(db, row.provider)
        row.people = {e: now[e] for e in KINDS[kind].ids(row.doc) if e in now} | kept
    await db.flush()


async def compare_with_roster(db: AsyncSession) -> dict[str, RosterMatch]:
    out = {}
    for kind in KINDS:
        if (row := await stored(db, kind)) is None:
            continue
        now = await roster_ids(db, row.provider)
        changed = {p for e, p in (await on_roster(db, row.people)).items() if now.get(e) != str(p)}
        out[kind] = RosterMatch(changed=len(changed), unknown=len(KINDS[kind].ids(row.doc) - row.people.keys()))
    return out


async def check(
    db: AsyncSession, kind: str, old: CrewSnapshot | None, new: _Snapshot, who: Who, *, now: datetime, max_pct: int
) -> None:
    """Raise when ``new`` must not replace ``old``. ``who`` is who is on the roster by its ids."""
    if new.generated_at > now + timedelta(minutes=FUTURE_TOLERANCE_MIN):
        raise SnapshotRefusedError(f"{kind} file is from the future – check the publisher's clock")
    if old is None:
        return
    if new.provider == old.provider and new.generated_at < old.generated_at:
        raise SnapshotRefusedError(f"held: {kind} file is older than the one in use", held=True)
    doc = new.model_dump(mode="json", by_alias=True)
    old_who = await on_roster(db, old.people)
    if reason := KINDS[kind].hold(old.doc, doc, old_who, who):
        raise SnapshotRefusedError(f"held: {reason}", held=True)
    before = KINDS[kind].items(old.doc, old_who, now)
    lost = len(before - KINDS[kind].items(doc, who, now))
    if lost and (lost == len(before) or lost > deactivation_limit(len(before), max_pct)):
        raise SnapshotRefusedError(f"held: {kind} file would remove {lost} of {len(before)} entries", held=True)


def configured() -> bool:
    return bool(credential("station_index_source"))


async def stored(db: AsyncSession, kind: str) -> CrewSnapshot | None:
    return await db.get(CrewSnapshot, kind)


async def _take(
    db: AsyncSession, index: station_index.StationIndex, kind: str, *, max_pct: int, release: Release | None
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
    doc = new.model_dump(mode="json", by_alias=True)
    people = await _resolve(db, kind, old, new.provider, doc)
    result: dict[str, Any] = {"state": "applied", "count": new.count}
    try:
        await check(db, kind, old, new, await on_roster(db, people), now=datetime.now(UTC), max_pct=max_pct)
    except SnapshotRefusedError as e:
        if not (e.held and release and (release.kind, release.sha256) == (kind, digest(raw))):
            raise
        result["released"] = str(e)
        logger.warning("Crew files: an admin released the %s file (%s)", kind, e)
    if old is not None:
        KINDS[kind].carry(old.doc, old.people, doc, people, datetime.now(UTC))
    row = old or CrewSnapshot(kind=kind)
    row.provider, row.generated_at, row.sha256 = new.provider, new.generated_at, digest(raw)
    row.doc, row.people = doc, people
    db.add(row)
    return result


async def run(db: AsyncSession, *, release: Release | None = None) -> dict[str, Any]:
    """Read every kind once and record the outcome. One bad file does not stop the others.
    Commits. Returns ``{kind: {state, reason?, count?, sha256?, released?}}``."""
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
                detail[kind] = await _take(db, index, kind, max_pct=policy[1], release=release)
            except ValueError as e:
                held = isinstance(e, SnapshotRefusedError) and e.held
                detail[kind] = {"state": "held" if held else "refused", "reason": str(e)[:400]}
                if held and (entry := index.entry(kind)):
                    detail[kind]["sha256"] = entry.sha256
                error = error or str(e)[:400]
    except ValueError as e:
        error = str(e)[:400]
    await db.flush()
    for kind, match in (await compare_with_roster(db)).items():
        if match.changed:
            error = error or f"{kind} file: the roster knows {match.changed} of its people by other ids now"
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
