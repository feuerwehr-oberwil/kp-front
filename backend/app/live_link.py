"""The live link between KP Front and KP Rück: what travels between two connected Einsätze.

Byte-identical in both repositories (shared/README.md); the whole picture is in docs/LIVE-LINK.md.
Nothing here reads a database or the network.

Each app POSTs an `Envelope` to `<the other app's alarm intake>/link`, with the secret of that
intake. An envelope carries the sender's WHOLE state and a version the sender counts for this one
Einsatz. A receiver keeps the newest version only, so a repeated or a late envelope changes nothing
and no clock of two machines is compared (`news`).

⚠️ The two apps are deployed one after the other. An unknown field is ignored, and a part of the
state that is absent means «this sender does not say», never «empty».
"""

import hashlib
import json
from datetime import datetime, timedelta
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, Field

App = Literal["kp-front", "kp-rueck"]
FRONT: App = "kp-front"
RUECK: App = "kp-rueck"

#: An unchanged state goes again after this, so the receiver knows that the connection stands.
HEARTBEAT = timedelta(seconds=30)
#: The same while the Einsatz is closed in both apps: only a late Rapport still changes.
HEARTBEAT_CLOSED = timedelta(minutes=10)
#: Without an envelope for this long the other app counts as not reachable.
SILENT_AFTER = timedelta(seconds=100)
SILENT_AFTER_CLOSED = timedelta(minutes=25)
BACKOFF = tuple(timedelta(seconds=s) for s in (5, 10, 20, 30, 60))
#: An app without this link answers 404 or 405: it gets an update some day, not in the next minute.
UNSUPPORTED_WAIT = timedelta(minutes=10)
#: A closed Einsatz keeps its link this long, for the Rapport that is finished later.
KEEP_CLOSED = timedelta(days=30)
TIMEOUT_SECONDS = 10.0

TEXT_MAX = 10_000
#: More ids than this of one person are left out by the sender.
IDS_MAX = 20


class AlarmRef(BaseModel):
    """An alarm both apps may know: its sender and the sender's id."""

    source: str = Field(max_length=32)
    id: str = Field(max_length=255)


class Place(BaseModel):
    """What an Einsatz without a certain partner is compared by."""

    title: str = Field(max_length=1000)
    address: str | None = Field(default=None, max_length=1000)
    lat: float | None = None
    lng: float | None = None
    started_at: AwareDatetime


class Person(BaseModel):
    """A person, by the ids external systems gave them («divera:123») and by name."""

    name: str = Field(max_length=200)
    ids: list[str] = Field(default_factory=list, max_length=IDS_MAX)


class Report(BaseModel):
    summary: str = Field(default="", max_length=TEXT_MAX)
    #: How many details are missing; None when no device counted them yet.
    open: int | None = None
    done: bool = False


class State(BaseModel):
    """The parts one app says about its Einsatz. None: it does not say."""

    #: KP Rück's number of the card.
    number: int | None = None
    #: When it was closed the last time; None while it runs.
    closed_at: AwareDatetime | None = None
    leader: Person | None = None
    on_site_since: AwareDatetime | None = None
    report: Report | None = None


class Envelope(BaseModel):
    sender: App
    #: The sender's id of its Einsatz, and the receiver's as far as the sender knows it.
    incident: UUID
    peer: UUID | None = None
    exercise: bool = False
    #: «Verbindung lösen» and its way back, counted: the higher `turn` is the newer decision.
    released: bool = False
    turn: int = Field(default=0, ge=0)
    version: int = Field(default=0, ge=0)
    #: None until the two are connected: a stranger gets the place only.
    state: State | None = None
    place: Place | None = None
    alarms: list[AlarmRef] = Field(default_factory=list, max_length=50)


class Answer(BaseModel):
    #: linked: connected. unknown: no such Einsatz here. waiting: a person is asked there.
    #: paused: another system leads it now. apart: connected to another one, or released.
    #: exercise: an Übung and a real Einsatz never connect.
    status: Literal["linked", "unknown", "waiting", "paused", "apart", "exercise"]
    incident: UUID | None = None
    number: int | None = None
    #: The newest version the receiver holds. Higher than the sender's own after a restored backup.
    have: int = 0
    released: bool = False
    turn: int = 0


def digest(state: State) -> str:
    """The fingerprint of a state, to see that it changed."""
    return hashlib.sha256(json.dumps(state.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()


def news(version: int, have: int) -> bool:
    """Whether an envelope is newer than the one the receiver holds."""
    return version > have


def next_version(own: int, have: int) -> int:
    """The version of a changed state: above every one the receiver saw."""
    return max(own, have) + 1


def newer_turn(theirs: int, theirs_released: bool, ours: int, ours_released: bool) -> bool:
    """Whether their «Verbindung lösen» (or its way back) is the later one. A tie: apart wins."""
    return theirs > ours or (theirs == ours and theirs_released and not ours_released)


def silent(last: datetime | None, now: datetime, *, closed: bool) -> bool:
    """Whether the other app counts as not reachable."""
    return last is None or now - last > (SILENT_AFTER_CLOSED if closed else SILENT_AFTER)


def wait(attempts: int) -> timedelta:
    """How long after the `attempts`-th failed try the next one goes."""
    return BACKOFF[min(max(attempts, 1), len(BACKOFF)) - 1]


def link_url(alarm_url: str) -> str:
    """The link's address beside the alarm intake the apps already use."""
    base, _, _query = alarm_url.strip().partition("?")
    return base.rstrip("/") + "/link"


def name_key(name: str) -> str:
    """One key for «Muster Anna», «Anna  Muster» and «MUSTER, Anna»."""
    return " ".join(sorted(name.replace(",", " ").casefold().split()))


def same_person(a: Person, b: Person) -> bool:
    """By a common id. By name only when the two have no id of the same system to compare."""
    if set(a.ids) & set(b.ids):
        return True
    systems = {i.partition(":")[0] for i in a.ids} & {i.partition(":")[0] for i in b.ids}
    return not systems and name_key(a.name) == name_key(b.name)
