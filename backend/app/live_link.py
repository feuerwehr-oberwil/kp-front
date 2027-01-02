"""The live link between KP Front and KP Rück: what travels between two connected Einsätze.

Byte-identical in both repositories (shared/README.md); the whole picture is in docs/LIVE-LINK.md.
Nothing here reads a database or the network.

Each app POSTs an `Envelope` to `<the other app's alarm intake>/link`, with the link's own secret
(`key_problem`). An envelope carries the sender's WHOLE state and a version the sender counts for this
one Einsatz. Two rules keep both sides equal, and no clock of two machines is compared:

* **State** (`news`, `held`): the receiver keeps the newest version and answers which version AND which
  content it holds. A sender that reads another content than it sent counts on above that version and
  sends again, so a backup restored on either side heals by itself.
* **Connection** (`Decision`, `heard`): released by a person in one of the apps, or withdrawn by KP Front.
  Each app keeps every step it knows, and both hold the union. An envelope that does not know all steps
  here is answered «apart» before anything else of it is read.

⚠️ The two apps are deployed one after the other. An unknown field is ignored, and a part of the
state that is absent means «this sender does not say», never «empty».
"""

import hashlib
import json
from datetime import datetime, timedelta
from typing import Literal, NamedTuple
from uuid import UUID, uuid4

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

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
#: An Einsatz that both apps closed and whose Rapport is complete gives no sign of life after this.
KEEP_CLOSED = timedelta(days=30)
TIMEOUT_SECONDS = 10.0
#: So many envelopes go at once. The rest waits for the next tick.
BATCH = 20
#: A claimed envelope is another worker's again after this: the one that claimed it died.
CLAIM = timedelta(seconds=30)
#: The link's own secret is at least this long.
KEY_MIN = 32

TEXT_MAX = 10_000
#: More ids than this of one person are left out by the sender.
IDS_MAX = 20
#: Far more changes of one connection than people make.
STEPS_MAX = 1000


class _Wire(BaseModel):
    """What travels. An error about it names the field, never the name or the text in it."""

    model_config = ConfigDict(hide_input_in_errors=True)


class AlarmRef(_Wire):
    """An alarm both apps may know: its sender and the sender's id."""

    source: str = Field(max_length=32)
    id: str = Field(max_length=255)


class Place(_Wire):
    """What an Einsatz without a certain partner is compared by."""

    title: str = Field(max_length=1000)
    address: str | None = Field(default=None, max_length=1000)
    lat: float | None = None
    lng: float | None = None
    started_at: AwareDatetime


class Person(_Wire):
    """A person, by the ids external systems gave them («divera:123») and by name."""

    name: str = Field(max_length=200)
    ids: list[str] = Field(default_factory=list, max_length=IDS_MAX)


class Report(_Wire):
    summary: str = Field(default="", max_length=TEXT_MAX)
    #: How many details are missing; None when no device counted them yet.
    open: int | None = None
    done: bool = False


class State(_Wire):
    """The parts one app says about its Einsatz. None: it does not say."""

    #: KP Rück's number of the card.
    number: int | None = None
    #: When it was closed the last time; None while it runs.
    closed_at: AwareDatetime | None = None
    leader: Person | None = None
    on_site_since: AwareDatetime | None = None
    report: Report | None = None


class Decision(NamedTuple):
    """Whether the two may be connected: everything that was decided about it, as far as one app knows.

    «r…» is one release, «w…» one withdrawal, and «-r…» or «-w…» says that this one was taken back. So
    «Wieder verbinden» takes back the releases its app knows, and no other."""

    steps: frozenset[str] = frozenset()

    def _open(self, kind: str) -> set[str]:
        return {step for step in self.steps if step.startswith(kind) and f"-{step}" not in self.steps}

    @property
    def released(self) -> bool:
        """«Verbindung lösen», by a person in one of the apps."""
        return bool(self._open("r"))

    @property
    def withdrawn(self) -> bool:
        """The Einsatz is not there for the other app: deleted, or an Übung. KP Front's own word."""
        return bool(self._open("w"))

    @property
    def apart(self) -> bool:
        return self.released or self.withdrawn

    def then(self, *, released: bool | None = None, withdrawn: bool | None = None) -> "Decision":
        """The decision after this one was changed to what is given."""
        steps = set(self.steps)
        for kind, before, after in (("r", self.released, released), ("w", self.withdrawn, withdrawn)):
            if after is not None and after != before:
                steps |= {kind + uuid4().hex[:12]} if after else {f"-{step}" for step in self._open(kind)}
        return Decision(frozenset(steps))


class _Said(_Wire):
    """The decision an envelope and an answer carry."""

    steps: list[str] = Field(default_factory=list, max_length=STEPS_MAX)

    @property
    def decision(self) -> Decision:
        return Decision(frozenset(self.steps))


class Envelope(_Said):
    sender: App
    #: The sender's id of its Einsatz, and the receiver's as far as the sender knows it. Both stay
    #: the same for as long as the two are connected. Without the first, KP Rück only says what was
    #: decided: no card of it is connected.
    incident: UUID | None
    peer: UUID | None = None
    version: int = Field(default=0, ge=0)
    #: The fingerprint of `state` (`digest`), as the sender computed it.
    digest: str = Field(default="", max_length=64)
    #: None until the two are connected: a stranger gets the place only.
    state: State | None = None
    place: Place | None = None
    alarms: list[AlarmRef] = Field(default_factory=list, max_length=50)


class Answer(_Said):
    #: linked: connected. unknown: no such Einsatz here. waiting: a person is asked there.
    #: paused: another system leads it now. apart: connected to another one, released or withdrawn.
    status: Literal["linked", "unknown", "waiting", "paused", "apart"]
    incident: UUID | None = None
    number: int | None = None
    #: The version the receiver holds now, and the fingerprint that came with it.
    have: int = 0
    digest: str = ""


def digest(state: State) -> str:
    """The fingerprint of a state. Only its sender computes it: an app of another version reads
    other fields."""
    return hashlib.sha256(json.dumps(state.model_dump(mode="json"), sort_keys=True).encode()).hexdigest()


def news(envelope: Envelope, have: int, have_digest: str) -> Literal["new", "same", "old"]:
    """What an envelope's state is to a receiver that holds `have`. «same» is a sign of life. «old»
    changes nothing, also when only the content differs: the sender was restored from a backup, and
    reads in the answer that it must count on."""
    if envelope.version > have:
        return "new"
    return "same" if envelope.version == have and envelope.digest == have_digest else "old"


def held(envelope: Envelope, answer: Answer) -> bool:
    """Whether the receiver holds exactly what was sent. Else the sender goes above its version."""
    return answer.have == envelope.version and answer.digest == envelope.digest


def next_version(own: int, have: int) -> int:
    """The version of a changed state: above every one the receiver saw."""
    return max(own, have) + 1


class Heard(NamedTuple):
    """What a message of the other app means for the connection."""

    #: The decision that holds now.
    decision: Decision
    #: The other app holds exactly this one. Nothing else counts as «it knows».
    confirmed: bool


def heard(app: App, ours: Decision, theirs: Decision, *, known: UUID | None, named: UUID | None) -> Heard | None:
    """What an envelope or an answer with the decision `theirs` means to `app`, which holds `ours`. `known`:
    the Einsatz this one is connected to, `named`: the one the message is about. None: it is about another
    one, so nothing of it counts.

    What both know together holds, so the order of the messages does not matter. Whether the Einsatz is there
    is KP Front's alone to say: no message changes that in KP Front."""
    if known is not None and named is not None and known != named:
        return None
    holds = Decision(ours.steps | theirs.steps)
    if app == FRONT:
        holds = holds.then(withdrawn=ours.withdrawn)
    return Heard(holds, confirmed=holds == theirs)


def silent(last: datetime | None, now: datetime, *, closed: bool) -> bool:
    """Whether the other app counts as not reachable."""
    return last is None or now - last > (SILENT_AFTER_CLOSED if closed else SILENT_AFTER)


def wait(attempts: int) -> timedelta:
    """How long after the `attempts`-th failed try the next one goes."""
    return BACKOFF[min(max(attempts, 1), len(BACKOFF)) - 1]


def key_problem(key: str, *alarm_secrets: str) -> str | None:
    """Why this value cannot be the link's own secret, both apps' switch for the link. None: it can, or
    the link is off («», «false»). The alarm secret only makes alarms, so it is no key for the link."""
    if key.casefold() in ("", "false"):
        return None
    if len(key) < KEY_MIN:
        return f"it is the secret both apps share, at least {KEY_MIN} characters"
    return "it must not be an alarm secret" if key in alarm_secrets else None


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
