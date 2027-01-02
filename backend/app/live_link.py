"""The live link between KP Front and KP Rück: what travels between two connected Einsätze.

Byte-identical in both repositories (shared/README.md); the whole picture is in docs/LIVE-LINK.md.
Nothing here reads a database or the network.

Each app POSTs an `Envelope` to `<the other app's alarm intake>/link`, with the link's own secret
(`key_problem`). An envelope carries the sender's WHOLE state and a version the sender counts for this
one Einsatz. Two rules keep both sides equal, and no clock of two machines is compared:

* **State** (`news`, `held`): the receiver keeps the newest version and answers which version AND which
  content it holds. A sender that reads another content than it sent counts on above that version and
  sends again, so a backup restored on either side heals by itself.
* **Connection** (`Decision`, `later`): released or withdrawn, counted in `turn`. The higher turn is the
  later decision. An envelope of an earlier turn is answered «apart» before anything else of it is read.
* **A value both may write** (`Mark`, `judge`): it says which state of the other app its author knew. One
  that was set with knowledge of the other value replaces it. Two that knew nothing of each other are a
  question. Empty is a value like any other.

⚠️ The two apps are deployed one after the other. An unknown field is ignored, and a part of the
state that is absent means «this sender does not say», never «empty».
"""

import hashlib
import json
from datetime import datetime, timedelta
from math import cos, hypot, radians
from typing import Literal, NamedTuple, TypeGuard
from uuid import UUID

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


class Mark(_Wire):
    """How an app came to its value of something both may write. It counts in versions of the two
    states, so the clocks are never compared."""

    #: The sender's version in which it set the value. 0: never, or it took the receiver's.
    at: int = Field(default=0, ge=0)
    #: The receiver's version the sender knew then.
    after: int = Field(default=0, ge=0)
    #: Somebody decided that the sender keeps it against the receiver's.
    kept: bool = False
    #: The sender was restored from a backup since: what it knew is not certain.
    lost: bool = False
    #: When it was set, to show. None: before the two were connected.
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
    #: When it was taken.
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
    """Whether the two may be connected, as one app decided it last."""

    #: Counted up with every change of the two below.
    turn: int = 0
    #: «Verbindung lösen», by a person in one of the apps.
    released: bool = False
    #: The Einsatz is not there for the other app: deleted, or an Übung. Only KP Front says so.
    withdrawn: bool = False

    @property
    def apart(self) -> bool:
        return self.released or self.withdrawn


class Envelope(_Wire):
    sender: App
    #: The sender's id of its Einsatz, and the receiver's as far as the sender knows it. Both stay
    #: the same for as long as the two are connected.
    incident: UUID
    peer: UUID | None = None
    turn: int = Field(default=0, ge=0)
    released: bool = False
    withdrawn: bool = False
    version: int = Field(default=0, ge=0)
    #: The fingerprint of `state` (`digest`), as the sender computed it.
    digest: str = Field(default="", max_length=64)
    #: None until the two are connected: a stranger gets the place only.
    state: State | None = None
    place: Place | None = None
    alarms: list[AlarmRef] = Field(default_factory=list, max_length=50)

    @property
    def decision(self) -> Decision:
        return Decision(self.turn, self.released, self.withdrawn)


class Answer(_Wire):
    #: linked: connected. unknown: no such Einsatz here. waiting: a person is asked there.
    #: paused: another system leads it now. apart: connected to another one, released or withdrawn.
    status: Literal["linked", "unknown", "waiting", "paused", "apart"]
    incident: UUID | None = None
    number: int | None = None
    #: The version the receiver holds now, and the fingerprint that came with it.
    have: int = 0
    digest: str = ""
    turn: int = 0
    released: bool = False
    withdrawn: bool = False

    @property
    def decision(self) -> Decision:
        return Decision(self.turn, self.released, self.withdrawn)


class Track(BaseModel):
    """What one app keeps of its own value of something both may write."""

    #: The value when it changed last, with its mark.
    value: Address | Contact
    #: The other app's version up to which nothing is open here.
    seen: int = 0
    #: When somebody or the link took the other app's value, while it is still that one.
    taken_at: AwareDatetime | None = None


#: same: nothing to do. mine: this app's value counts, or the other one does not say.
#: theirs: the other one's counts. both: a question. apart: decided, each keeps its own.
Verdict = Literal["same", "mine", "theirs", "both", "apart"]


def look(
    track: Track | None,
    value: Address | Contact,
    theirs: Address | Contact | None,
    *,
    version: int,
    have: int,
    now: datetime,
) -> Track:
    """The track of the value as it is now: a changed one gets its mark. `version`: the next one of this
    app's state. `have`: the other app's version that `theirs` is from."""
    if track is None:
        return Track(value=_marked(value, Mark(at=0 if _empty(value) else version)))
    if same_value(track.value, value):
        before = track.value
        if not isinstance(before, Address) or _placed(before) or not _placed(value):
            return track
        # The first sure position of this address: later ones are measured from it.
        found = before.model_copy(update={"lat": value.lat, "lng": value.lng, "rough": False})
        if metres(before.model_copy(update={"rough": False}), found) <= SAME_PLACE_M:
            return track.model_copy(update={"value": found})
        # Somebody moved a pin that was only looked up: a change like any other.
    elif theirs is not None and same_value(theirs, value):
        return take(theirs, have)
    return Track(value=_marked(value, Mark(at=version, after=track.seen, when=now)), seen=track.seen)


def judge(track: Track, theirs: Address | Contact | None) -> Verdict:
    """Whose value counts. Both apps come to the matching answer from the two marks."""
    ours = track.value
    if theirs is None or same_value(ours, theirs):
        return "mine" if theirs is None else "same"
    if _unset(theirs) or _unset(ours):
        return "mine" if _unset(theirs) else "theirs"
    certain = not (ours.mark.lost or theirs.mark.lost)
    they_knew, we_knew = (
        certain and ours.mark.at <= theirs.mark.after,
        certain and theirs.mark.at <= ours.mark.after,
    )
    if we_knew:
        return "apart" if ours.mark.kept or (they_knew and theirs.mark.kept) else "same" if they_knew else "mine"
    if they_knew:
        return "apart" if theirs.mark.kept else "both" if ours.mark.kept else "theirs"
    return "both"


def settle(track: Track, verdict: Verdict, have: int) -> Track:
    """The track after the other app's state `have` was judged. What is open stays unseen, so whoever
    types over an open question does not answer it. After a restored backup only a newer state of the
    other app is a proof: the one that is here comes from the backup too."""
    if verdict in ("theirs", "both"):
        return track
    if verdict == "same" and track.value.mark.lost and have > track.seen:
        track = track.model_copy(
            update={"value": _marked(track.value, track.value.mark.model_copy(update={"lost": False}))}
        )
    return track.model_copy(update={"seen": have})


def take(theirs: Address | Contact, have: int, at: datetime | None = None) -> Track:
    """The other app's value is this app's now. `at`: when it was taken over, to show."""
    return Track(value=_marked(theirs, Mark(after=have, when=theirs.mark.when)), seen=have, taken_at=at)


def keep(track: Track, *, version: int, have: int) -> Track:
    """Somebody decided that this app's value stays."""
    mark = Mark(at=version, after=have, kept=True, when=track.value.mark.when)
    return track.model_copy(update={"value": _marked(track.value, mark), "seen": have})


def lose(track: Track, version: int) -> Track:
    """This app was restored from a backup: a value that differs now is a question."""
    if _unset(track.value):
        return track
    mark = track.value.mark.model_copy(update={"at": version, "lost": True, "kept": False})
    return track.model_copy(update={"value": _marked(track.value, mark)})


def _marked(value: Address | Contact, mark: Mark) -> Address | Contact:
    return value.model_copy(update={"mark": mark})


def _empty(value: Address | Contact) -> bool:
    if isinstance(value, Address):
        return not value.address.strip()
    return not (value.name.strip() or value.phone.strip() or value.none)


def _unset(value: Address | Contact) -> bool:
    """Empty, and nobody emptied it."""
    return value.mark.at == 0 and _empty(value)


#: A pin that moved further than this is another place.
SAME_PLACE_M = 15.0


def same_value(a: Address | Contact, b: Address | Contact) -> bool:
    """Whether two values mean the same. An address is its text and its position."""
    if isinstance(a, Address) and isinstance(b, Address):
        return _same_text(_words(a.address), _words(b.address)) and metres(a, b) <= SAME_PLACE_M
    if isinstance(a, Contact) and isinstance(b, Contact):
        return (_words(a.name), _number(a.phone), a.none) == (_words(b.name), _number(b.phone), b.none)
    return False


def _placed(value: Address | Contact) -> TypeGuard[Address]:
    """An address with a position that was not only looked up."""
    return isinstance(value, Address) and not value.rough and value.lat is not None and value.lng is not None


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


def _same_text(a: str, b: str) -> bool:
    """An address may say more of the same place: its postcode or town."""
    if a == b:
        return True
    short, long = sorted((a.split(), b.split()), key=len)
    extra = long[len(short) :]
    return bool(short) and long[: len(short)] == short and all(len(word) >= 3 and not _house(word) for word in extra)


def _house(word: str) -> bool:
    return word[0].isdigit() and not (word.isdigit() and len(word) >= 4)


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


def later(ours: Decision, theirs: Decision) -> Decision:
    """The decision that holds. Decided in both apps at the same time, they stay apart."""
    if ours.turn != theirs.turn:
        return max(ours, theirs, key=lambda decision: decision.turn)
    return Decision(ours.turn, ours.released or theirs.released, ours.withdrawn or theirs.withdrawn)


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
