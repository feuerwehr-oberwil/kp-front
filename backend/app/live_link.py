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
* **A value both may write** (`Mark`, `judge`): it carries the ids of the edits it knows. The value that
  knows all edits of the other one replaces it; when neither does, it is a question. Empty is a value like
  any other.

⚠️ The two apps are deployed one after the other. An unknown field is ignored, and a part of the
state that is absent means «this sender does not say», never «empty».
"""

import hashlib
import json
import re
from datetime import datetime, timedelta
from math import cos, hypot, radians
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
    """A person, by the ids external systems gave them («divera:123»), and the name to show."""

    name: str = Field(max_length=200)
    ids: list[str] = Field(default_factory=list, max_length=IDS_MAX)
    #: KP Front's people: when this stay at the Einsatz began. It can be corrected.
    since: AwareDatetime | None = None
    #: KP Front's people: how many stays there were with this one. Only a higher number is a new arrival.
    stay: int = Field(default=1, ge=0)
    #: KP Rück's people: who it is there, to tell two of one name apart. It says nothing about who it is here.
    ref: str = Field(default="", max_length=64)


class Mark(_Wire):
    """Which edits of something both may write a value knows, in either app. Ids and no counters: an app
    that was restored from a backup, and typed in since, does not seem to know what it lost."""

    #: Sorted. Empty: nobody ever entered it.
    edits: list[str] = Field(default_factory=list)
    #: Somebody decided that the sender keeps it against the receiver's value with exactly these edits.
    kept: list[str] | None = None
    #: When it was set, to show. None: not known, as of a value from before the two were connected.
    when: AwareDatetime | None = None


class Address(_Wire):
    """The text and the position. "" without a position: there is none."""

    address: str = Field(max_length=1000)
    lat: float | None = None
    lng: float | None = None
    #: The position is only looked up from the text. It may be used, but it is never a difference.
    rough: bool = False
    mark: Mark = Field(default_factory=Mark)


class Contact(_Wire):
    """Who called or is the Kontaktperson, and the number: one value, never two."""

    name: str = Field(default="", max_length=500)
    phone: str = Field(default="", max_length=200)
    #: «Entfällt»: somebody said that there is nobody.
    none: bool = False
    mark: Mark = Field(default_factory=Mark)


class Photo(_Wire):
    """A photo taken in the sender's app, by the sender's id. Never one it got from the receiver."""

    id: UUID
    #: When it was taken or added. None: the sender does not know, and never when it arrived.
    at: AwareDatetime | None = None


#: The two values both apps may write. They follow each other by `judge`.
Shared = Literal["address", "contact"]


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
    address: Address | None = None
    contact: Contact | None = None
    #: KP Front: who is present. KP Rück: who is assigned.
    people: list[Person] | None = Field(default=None, max_length=500)
    #: KP Rück only: the names of the vehicles on the card.
    vehicles: list[str] | None = Field(default=None, max_length=200)
    #: Every photo the sender has now: one that is missing was deleted there.
    photos: list[Photo] | None = None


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


class Track(BaseModel):
    """What one app keeps of its own value of something both may write."""

    #: The value as it was looked at last, with its mark.
    value: Address | Contact
    #: When somebody or the link took the other app's value, while it is still that one.
    taken_at: AwareDatetime | None = None


#: same: nothing to do. mine: this app's value counts, or the other one does not say.
#: theirs: the other one's counts. both: a question. apart: decided, each keeps its own, and both show it.
Verdict = Literal["same", "mine", "theirs", "both", "apart"]


def follow(
    track: Track | None, value: Address | Contact, theirs: Address | Contact | None, at: datetime | None
) -> tuple[Track, Verdict]:
    """This app's value as it is now, with its mark, and whose counts. `at`: when it was changed, if it was;
    None when that is not known. An address that was removed is one nobody entered: the other app's is offered."""
    if track is None:
        mark = Mark() if _empty(value) else _knows(Mark(), edit=True)
        track = Track(value=_marked(value, mark))
    else:
        mark = track.value.mark
        if _edited(track.value, value, theirs):
            gone = isinstance(value, Address) and _empty(value)
            mark = Mark() if gone else _knows(mark, edit=True, when=at)
            track = track.model_copy(update={"taken_at": None})
        track = track.model_copy(update={"value": _marked(value, mark)})
    if theirs is not None and same_value(value, theirs):
        track = track.model_copy(update={"value": _marked(value, _knows(mark, theirs.mark, when=mark.when))})
    return track, judge(track.value, theirs)


def judge(ours: Address | Contact, theirs: Address | Contact | None) -> Verdict:
    """Whose value counts. Both apps come to the matching answer from the two marks."""
    if theirs is None or same_value(ours, theirs):
        return "mine" if theirs is None else "same"
    if ours.mark.kept == theirs.mark.edits or theirs.mark.kept == ours.mark.edits:
        return "apart"
    here, there = set(ours.mark.edits), set(theirs.mark.edits)
    if here == there:
        return "both"
    return "mine" if here > there else "theirs" if here < there else "both"


def take(track: Track, theirs: Address | Contact, now: datetime) -> Track:
    """The other app's value is this app's now. Taken as the answer to a question, it is an edit that
    knows both."""
    edit = judge(track.value, theirs) != "theirs"
    mark = _knows(track.value.mark, theirs.mark, edit=edit, when=theirs.mark.when)
    return Track(value=_marked(theirs, mark), taken_at=now)


def keep(track: Track, theirs: Address | Contact) -> Track:
    """Somebody decided that this app's value stays. It counts against this value of the other app only, and
    is no edit: the next one, here or there, is then a question and never takes the other value."""
    mark = track.value.mark.model_copy(update={"kept": theirs.mark.edits})
    return track.model_copy(update={"value": _marked(track.value, mark)})


def _knows(*marks: Mark, edit: bool = False, when: datetime | None = None) -> Mark:
    """A mark that knows what these know, and with `edit` one more."""
    edits = {one for mark in marks for one in mark.edits} | ({uuid4().hex[:12]} if edit else set())
    return Mark(edits=sorted(edits), when=when)


def _marked(value: Address | Contact, mark: Mark) -> Address | Contact:
    return value.model_copy(update={"mark": mark})


def _edited(before: Address | Contact, now: Address | Contact, theirs: Address | Contact | None) -> bool:
    """Whether somebody changed the value. Small steps count once they leave the other app's value. The
    first sure position is none, unless somebody moved the pin that was looked up."""
    if isinstance(before, Address) and isinstance(now, Address) and not now.rough:
        before = before.model_copy(update={"rough": False})
    left = theirs is not None and same_value(before, theirs) and not same_value(now, theirs)
    return left or not same_value(before, now)


def _empty(value: Address | Contact) -> bool:
    if isinstance(value, Address):
        return not value.address.strip()
    return not (value.name.strip() or value.phone.strip() or value.none)


#: A pin that moved further than this is another place.
SAME_PLACE_M = 15.0


def same_value(a: Address | Contact, b: Address | Contact) -> bool:
    """Whether two values mean the same. An address is its text and its position."""
    if isinstance(a, Address) and isinstance(b, Address):
        return _same_text(_words(a.address), _words(b.address)) and metres(a, b) <= SAME_PLACE_M
    if isinstance(a, Contact) and isinstance(b, Contact):
        return (_words(a.name), _number(a.phone), a.none) == (_words(b.name), _number(b.phone), b.none)
    return False


def metres(a: Address, b: Address) -> float:
    """How far two positions are apart. 0 when one has none or a rough one: then only the texts can differ."""
    if a.rough or b.rough or a.lat is None or a.lng is None or b.lat is None or b.lng is None:
        return 0.0
    north = radians(a.lat - b.lat) * 6_371_000
    east = radians(a.lng - b.lng) * 6_371_000 * cos(radians((a.lat + b.lat) / 2))
    return hypot(north, east)


def _words(text: str) -> str:
    return " ".join(text.replace(",", " ").casefold().split())


def _number(phone: str) -> str:
    return "".join(c for c in phone if c.isalnum() or c == "+")


_CANTONS = "ag|ai|ar|be|bl|bs|fr|ge|gl|gr|ju|lu|ne|nw|ow|sg|sh|so|sz|tg|ti|ur|vd|vs|zg|zh"
#: «… 4104 Oberwil BL», as `_words` leaves it: the street, the postcode and the place. Other words after
#: the postcode are not surely the place, so nothing is left out of such a text.
_TOWN = re.compile(
    r"(.+?) (\d{4,5})(?: ((?:(?:st\.?|bad|la|le|les) )?[^\W\d][^\s\d]*))?" rf"(?: \(?(?:{_CANTONS})\)?)?"
)


def _same_text(a: str, b: str) -> bool:
    """An address may leave out its postcode and place. Any other word more is another address."""
    if a == b:
        return True
    one, other = _TOWN.fullmatch(a), _TOWN.fullmatch(b)
    if one and other:
        (street, code, place), (street_b, code_b, place_b) = one.groups(), other.groups()
        return (street, code) == (street_b, code_b) and (place == place_b or not (place and place_b))
    if found := one or other:
        return (b if one else a) in (found[1], f"{found[1]} {found[3]}")
    return False


def photo_url(alarm_url: str, incident: UUID, photo: UUID) -> str:
    """Where the receiver reads one photo of the sender, by the sender's ids."""
    return f"{link_url(alarm_url)}/{incident}/photos/{photo}"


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


def same_person(a: Person, b: Person) -> bool:
    """By an id both apps have. A name alone is no proof: two people can have one, and a guest a member's."""
    return bool(set(a.ids) & set(b.ids))
