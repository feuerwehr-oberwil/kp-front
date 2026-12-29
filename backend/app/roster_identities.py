"""Who in a roster snapshot is whom here, and nothing more: the plan for ``roster.snapshotApply:
"identities"``.

A station whose people come from somewhere else (Divera, CSV, hand entry) may still need the
snapshot's own ids, because other station files name people by them. :func:`plan_links` finds the
local person of each entry; ``roster_snapshot_sync`` then attaches the id and writes no other
column. It is stricter than the full reconciliation (``roster_snapshot_ingest``), which may match
a name by elimination: here a name counts only when nobody else has it, on either side.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal

from .roster_snapshot import PersonEntry, RosterSnapshot, UnmatchedEntry, UnmatchedReason
from .roster_snapshot_ingest import LocalPerson, name_key

if TYPE_CHECKING:
    from collections.abc import Collection, Iterable, Sequence


@dataclass(frozen=True)
class Link:
    """An id to attach: the entry's ``external_id`` at the snapshot's provider."""

    person_id: str
    external_id: str
    matched_by: Literal["identity", "name"]


@dataclass
class IdentityPlan:
    links: list[Link] = field(default_factory=list)
    #: entries that have their person, linked before or by this run
    matched: int = 0
    #: names of linked people whom only the name ties to their entry – for a person to check
    name_only: list[str] = field(default_factory=list)
    #: names of matched people the file lists as active who are inactive here, and stay so
    inactive_here: list[str] = field(default_factory=list)
    unmatched: list[UnmatchedEntry] = field(default_factory=list)


def _names(person: LocalPerson | PersonEntry) -> set[str]:
    first, last = (person.first_name or "").strip(), (person.last_name or "").strip()
    names = {name_key(person.display_name)}
    if first and last:
        names |= {name_key(f"{last} {first}"), name_key(f"{first} {last}")}
    return names - {""}


def _by_name[T: (LocalPerson, PersonEntry)](people: Iterable[T]) -> dict[str, list[T]]:
    out: dict[str, list[T]] = defaultdict(list)
    for person in people:
        for name in _names(person):
            out[name].append(person)
    return out


def _pairs(provider: str, entry: PersonEntry) -> list[tuple[str, str]]:
    return [(provider, entry.external_id), *((i.provider, i.external_id) for i in entry.identities)]


def _conflicts(person: LocalPerson, pairs: list[tuple[str, str]]) -> bool:
    """Does the person hold a different id at a provider the entry names?"""
    return any(person.identities.get(provider, external_id) != external_id for provider, external_id in pairs)


def plan_links(snap: RosterSnapshot, people: Sequence[LocalPerson], linked_by_name: Collection[str]) -> IdentityPlan:
    """Pure. ``linked_by_name`` = ids of the people an earlier run linked by their name alone."""
    provider = snap.provider
    plan = IdentityPlan()
    owner = {pair: person for person in people for pair in person.identities.items()}
    locals_by_name = _by_name(p for p in people if p.active)
    entries_by_name = _by_name(snap.people)

    def skip(entry: PersonEntry, reason: UnmatchedReason) -> None:
        plan.unmatched.append(
            UnmatchedEntry(external_id=entry.external_id, display_name=entry.display_name, reason=reason)
        )

    # Ids first, over the whole file: a person one entry has by id is never another's by name.
    found: dict[str, tuple[LocalPerson, bool]] = {}  # external_id → person, by name?
    pending: list[PersonEntry] = []
    for entry in snap.people:
        pairs = _pairs(provider, entry)
        hits = {owner[pair].id: owner[pair] for pair in pairs if pair in owner}
        if not hits:
            pending.append(entry)
        elif len(hits) > 1 or any(_conflicts(p, pairs) for p in hits.values()):
            skip(entry, "conflicting_identity")
        else:
            found[entry.external_id] = (next(iter(hits.values())), False)
    for entry in pending:
        if not entry.active:
            skip(entry, "inactive_in_snapshot")
            continue
        candidates = {p.id: p for name in _names(entry) for p in locals_by_name[name]}
        namesakes = {e.external_id for name in _names(entry) for e in entries_by_name[name]}
        if not candidates:
            skip(entry, "no_identity_match")
        elif len(candidates) > 1 or len(namesakes) > 1:
            skip(entry, "ambiguous_name")
        elif _conflicts(person := next(iter(candidates.values())), _pairs(provider, entry)):
            skip(entry, "conflicting_identity")
        else:
            found[entry.external_id] = (person, True)

    claims = Counter(person.id for person, _ in found.values())
    for entry in snap.people:
        if entry.external_id not in found:
            continue
        person, by_name = found[entry.external_id]
        if claims[person.id] > 1:
            skip(entry, "conflicting_identity")
            continue
        plan.matched += 1
        if provider not in person.identities:
            plan.links.append(Link(person.id, entry.external_id, "name" if by_name else "identity"))
        confirmed = any(i.provider in person.identities for i in entry.identities)
        if by_name or (person.id in linked_by_name and not confirmed):
            plan.name_only.append(person.display_name)
        if entry.active and not person.active:
            plan.inactive_here.append(person.display_name)

    if snap.complete:
        listed = {entry.external_id for entry in snap.people}
        for person in people:
            own_id = person.identities.get(provider)
            if person.active and own_id is not None and own_id not in listed:
                plan.unmatched.append(
                    UnmatchedEntry(external_id=own_id, display_name=person.display_name, reason="absent_from_snapshot")
                )
    return plan
