"""Request and answer bodies of the crew API (docs/crew.md)."""

import base64
import binascii
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    FiniteFloat,
    StringConstraints,
    computed_field,
    field_validator,
    model_validator,
)

from ..schemas import HomeArea

Platform = Literal["android", "ios", "web"]
DeviceId = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{8,64}$")]


class SessionIn(BaseModel):
    invite: str = Field(min_length=20, max_length=200)


class Checks(BaseModel):
    """What the phone found out about itself. None = not known."""

    model_config = ConfigDict(extra="forbid")
    notifications: bool | None = None
    loud: bool | None = None
    battery: bool | None = None
    location: bool | None = None


class DeviceIn(BaseModel):
    platform: Platform
    #: None = this phone has none, e.g. without the permission
    #: None = the phone has none to tell; the stored one stays
    push_token: str | None = Field(default=None, min_length=1, max_length=2000)
    #: 32 random bytes made on the phone, base64
    payload_key: str
    app_version: str = Field(max_length=32)
    checks: Checks
    #: The member switched the alarms off on this phone. None = it does not say: a new phone is not
    #: muted, a known one stays as it is.
    muted: bool | None = None

    @field_validator("payload_key")
    @classmethod
    def _key(cls, v: str) -> str:
        try:
            raw = base64.b64decode(v, validate=True)
        except (binascii.Error, ValueError):
            raw = b""
        if len(raw) != 32:
            raise ValueError("payload_key must be 32 bytes in base64")
        return base64.b64encode(raw).decode()


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: str
    platform: Platform
    app_version: str
    checks: Checks
    rings: bool
    #: it has a push token, so an alarm can be sent to it at all
    registered: bool
    #: switched off by the member; then ``rings`` is false
    muted: bool
    last_seen_at: datetime


class PersonOut(BaseModel):
    id: uuid.UUID
    name: str


class GroupOut(BaseModel):
    key: str
    name: str
    short: str | None
    kind: str


class InviteIn(BaseModel):
    """One person, or everybody who has no phone yet."""

    #: made by the page for one click; the same one again makes no new link
    operation_id: uuid.UUID
    person_id: uuid.UUID | None = None
    all_without_phone: bool = False
    #: «Neuer Link»: the ``invite_id`` that a new link shall end
    replaces: uuid.UUID | None = None

    @model_validator(mode="after")
    def _one(self) -> "InviteIn":
        if (self.person_id is None) == (not self.all_without_phone):
            raise ValueError("give person_id or all_without_phone")
        if self.replaces is not None and self.person_id is None:
            raise ValueError("replaces needs person_id")
        return self


class InviteOut(BaseModel):
    person_id: uuid.UUID
    name: str
    invite_id: uuid.UUID
    #: ``new``: made by this click. ``open``: the person had one that still works, this is it. For a click
    #: sent again also ``used``: they are signed in with it, or ``ended``: replaced, run out or taken back.
    state: Literal["new", "open", "used", "ended"]
    #: ``sent``: the station's mail service took it. ``off``: there is no mail service. None without a link.
    mail: Literal["sent", "no_address", "not_sent", "off"] | None
    #: the personal link, for the QR code or another way; None when used or ended
    url: str | None
    expires_at: datetime | None


class MemberOut(BaseModel):
    person_id: uuid.UUID
    name: str
    groups: list[str]
    rings: bool
    has_email: bool
    #: at least one phone that receives an alarm and is loud
    phone_ready: bool
    #: by their own word, an absence or the phone's fence; decides nothing about the alarm
    available: bool
    #: The member switched the alarms off on every phone that could receive them. The sender gets
    #: ``rings: false`` for them; ``rings`` here stays the station's own switch.
    muted: bool
    #: when an unused link that is still good runs out
    invite_open_until: datetime | None
    last_contact_at: datetime | None
    devices: list[DeviceOut]


class MemberIn(BaseModel):
    rings: bool


class Release(BaseModel):
    """The held file an admin looked at. A newer one of the same kind is held again."""

    kind: str = Field(max_length=32)
    #: as ``files[kind].sha256`` gave it
    sha256: str = Field(max_length=64)


class SyncIn(BaseModel):
    release: Release | None = None


class RosterMatch(BaseModel):
    """A file in use beside the roster of now."""

    #: ⚠️ People in the file whom the roster knows by another id by now, or whose id is somebody else's.
    #: They stay in their groups; the roster and the file no longer belong together.
    changed: int
    #: ids in the file that nobody on the roster has
    unknown: int


class SyncOut(BaseModel):
    last_attempt: str | None
    last_success: str | None
    last_error: str | None
    #: Per kind: {state, reason?, count?, sha256?, released?}. ``sha256`` names a held file, ``released`` is
    #: why the file was held that this call released.
    files: dict[str, Any]
    #: per kind that names people
    roster: dict[str, RosterMatch]


class DirectoryGroup(BaseModel):
    key: str
    name: str
    codes: list[str]
    kind: str
    members: list[uuid.UUID]


class DirectoryPerson(BaseModel):
    id: uuid.UUID
    rings: bool
    #: provider → that provider's id
    identities: dict[str, str]


class DirectoryDevice(BaseModel):
    device_id: str
    person_id: uuid.UUID
    platform: Platform
    push_token: str
    payload_key: str


class DirectoryOut(BaseModel):
    """Whom the sender rings. No names of people and no e-mail addresses."""

    version: str
    generated_at: datetime
    groups: list[DirectoryGroup]
    people: list[DirectoryPerson]
    devices: list[DirectoryDevice]


class DeadToken(BaseModel):
    device_id: str = Field(max_length=64)
    push_token: str = Field(min_length=1, max_length=2000)


class DeadTokensIn(BaseModel):
    devices: list[DeadToken] = Field(max_length=5000)


# --- alarms -----------------------------------------------------------------------------------

AlarmKind = Literal["alarm", "standdown", "test"]
Answer = Literal["coming", "not_coming"]


class SenderAlarmIn(BaseModel):
    """An alarm at one revision. The texts come from an alarm message, so none is refused for its length."""

    rev: int = Field(ge=0, lt=2**63)
    kind: AlarmKind
    mode: Literal["live", "shadow"]
    title: str
    address: str = ""
    text: str = ""
    lat: FiniteFloat | None = None
    lng: FiniteFloat | None = None
    #: for the display only
    group_keys: list[str] = Field(default_factory=list, max_length=500)
    #: everybody whose phones ring; only they see the alarm
    person_ids: list[uuid.UUID] = Field(max_length=5000)
    dispatched_at: AwareDatetime
    closed_at: AwareDatetime | None = None


class AlarmCounts(BaseModel):
    coming: int
    not_coming: int
    open: int


class AlarmGroupOut(BaseModel):
    """An alarm group on the page of a running alarm."""

    key: str
    name: str
    short: str | None
    available: int
    #: everybody in the group, also who never said a word
    total: int
    #: this alarm went to the group
    alarmed: bool


class AlarmOut(BaseModel):
    """An alarm as the member's phone shows it."""

    id: str
    rev: int
    kind: AlarmKind
    title: str
    address: str
    text: str
    lat: float | None
    lng: float | None
    #: names of the alarmed groups
    groups: list[str]
    dispatched_at: datetime
    closed_at: datetime | None
    my_answer: Answer | None
    counts: AlarmCounts
    #: names of who comes, for an officer; None for everybody else, who gets the counts
    coming: list[str] | None
    #: every alarm group, for an officer while the alarm runs; else None
    alarm_groups: list[AlarmGroupOut] | None
    #: Key of the group the station would call next (``crew.nextGroup``), under the same condition. A
    #: hint; None also when the station has no rule or nobody is left to call.
    next_group: str | None


class AnswerIn(BaseModel):
    answer: Answer
    #: when it was pressed; the newest wins
    at: AwareDatetime


class ReceiptIn(BaseModel):
    alarm_id: str = Field(max_length=100)
    rev: int = Field(ge=0, lt=2**63)
    device_id: DeviceId
    received_at: AwareDatetime
    rang: bool


class ReceiptsOut(BaseModel):
    stored: int
    #: Alarms the server does not have for this person, or not at this revision (yet): keep these and
    #: send them again.
    unknown: list[str]
    #: phones that are not this member's; their receipts are dropped
    refused: list[str]


class AnsweredPerson(BaseModel):
    person_id: uuid.UUID
    #: None for the sender
    name: str | None
    answer: Answer | None
    answered_at: datetime | None
    #: one of this person's phones confirmed the alarm, at any ``rev``
    received: bool
    #: the newest ``rev`` one of them confirmed
    rev: int | None
    #: the first receipt
    received_at: datetime | None
    #: one of them made its tone, at any ``rev``
    rang: bool
    #: the newest ``rev`` for which one of them made its tone
    rang_rev: int | None


class AnswersOut(BaseModel):
    """Who answered what. An answer is never presence."""

    alarm_id: str
    kind: AlarmKind
    mode: Literal["live", "shadow"]
    counts: AlarmCounts
    people: list[AnsweredPerson]


SenderMode = Literal["off", "shadow", "live"]


class SenderSeen(BaseModel):
    """What the sender said when it last read the directory. ``off`` and ``shadow``: no phone rings."""

    mode: SenderMode
    at: datetime


class StationAlarm(BaseModel):
    id: str
    kind: AlarmKind
    #: ``shadow``: only for the record, no member sees it
    mode: Literal["live", "shadow"]
    title: str
    address: str
    dispatched_at: datetime
    closed_at: datetime | None
    counts: AlarmCounts


class StationAlarmsOut(BaseModel):
    """The last alarms for an operator, newest first. Names: ``GET …/alarms/{id}/answers``."""

    #: None = it never said a mode
    sender: SenderSeen | None
    alarms: list[StationAlarm]


class ExpectedMode(BaseModel):
    """What the page showed when the person tapped. The sender rings only when it still runs like that."""

    expected_mode: SenderMode


class DispatchIn(ExpectedMode):
    """An alarm by hand. The caller makes ``external_ref``: the same one is the same alarm."""

    external_ref: str = Field(min_length=8, max_length=200)
    title: str = Field(min_length=1, max_length=200)
    address: str = Field(default="", max_length=200)
    text: str = Field(default="", max_length=4000)
    lat: FiniteFloat | None = None
    lng: FiniteFloat | None = None
    group_keys: list[str] = Field(default_factory=list, max_length=500)
    person_ids: list[uuid.UUID] = Field(default_factory=list, max_length=5000)

    @model_validator(mode="after")
    def _somebody(self) -> "DispatchIn":
        if not (self.group_keys or self.person_ids):
            raise ValueError("give group_keys or person_ids")
        return self


class DispatchOut(BaseModel):
    """To how many phones the alarm was sent. Sent is not received: ``GET …/alarms/{id}/answers`` says who
    confirmed it. ``mode`` other than ``live`` = no phone rings."""

    alarm_id: str
    mode: str
    #: phones it is sent to now
    phones: int
    #: people it would ring who have no phone
    without_phone: int
    #: People it names whom the station does not ring (``rings: false``), who switched all their phones off,
    #: or whom the roster does not have.
    not_on_list: int = 0
    #: this ``external_ref`` was sent before; the rest is the result of that time
    repeated: bool = False

    @computed_field  # type: ignore[prop-decorator]
    @property
    def outcome(self) -> Literal["all", "partial", "none"]:
        """``all``: sent to everybody it names. ``partial``: not to some, see ``without_phone`` and
        ``not_on_list``. ``none``: sent to nobody."""
        if self.mode != "live" or not self.phones:
            return "none"
        return "partial" if self.without_phone or self.not_on_list else "all"


class PhoneTestOut(BaseModel):
    in_seconds: int


# --- availability -----------------------------------------------------------------------------


class StatusIn(BaseModel):
    # An app that sends a place by mistake must notice.
    model_config = ConfigDict(extra="forbid")
    available: bool
    #: only with ``manual``
    until: AwareDatetime | None = None
    source: Literal["manual", "location"]
    at: AwareDatetime

    @model_validator(mode="after")
    def _until(self) -> "StatusIn":
        if self.until is not None and self.source == "location":
            raise ValueError("until belongs to manual")
        return self


class AbsenceIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    from_: AwareDatetime = Field(alias="from")
    to: AwareDatetime

    @model_validator(mode="after")
    def _order(self) -> "AbsenceIn":
        if self.to <= self.from_:
            raise ValueError("to must be after from")
        return self


class AbsenceOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    id: uuid.UUID
    from_: datetime = Field(alias="from")
    to: datetime


class StatusOut(BaseModel):
    available: bool
    source: Literal["absence", "manual", "location", "default"]
    #: when they said so or left; None for the default
    since: datetime | None
    #: when this state ends by itself
    until: datetime | None
    #: running and coming ones
    absences: list[AbsenceOut]


# --- Termine ----------------------------------------------------------------------------------


class EventOut(BaseModel):
    uid: str
    title: str
    #: with the station's own offset, so an all-day event keeps its day
    start: datetime
    #: 23:59 of the last day when ``all_day``
    end: datetime
    all_day: bool
    place: str
    text: str
    cancelled: bool
    #: the line for this one member
    note: str | None
    #: names; ``GET …/events/{uid}/attachments/{name}`` gives the file
    attachments: list[str]


class CalendarOut(BaseModel):
    #: Shown this once. Whoever has it reads this member's Termine.
    url: str


# --- messages ---------------------------------------------------------------------------------

Choice = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class MessageIn(BaseModel):
    """An officer gives ``group_keys``; a program also ``external_ref`` and may name people."""

    external_ref: str | None = Field(default=None, pattern=r"^[A-Za-z0-9._:-]{1,200}$")
    title: str = Field(min_length=1, max_length=200)
    text: str = Field(default="", max_length=4000)
    group_keys: list[str] = Field(default_factory=list, max_length=500)
    person_external_ids: list[str] = Field(default_factory=list, max_length=5000)
    choices: list[Choice] = Field(default_factory=list, max_length=10)
    answer_until: AwareDatetime | None = None
    #: only in the list, no push
    quiet: bool = False

    @model_validator(mode="after")
    def _check(self) -> "MessageIn":
        if not (self.group_keys or self.person_external_ids):
            raise ValueError("give group_keys or person_external_ids")
        if self.choices and (len(self.choices) < 2 or len(set(self.choices)) != len(self.choices)):
            raise ValueError("a question needs at least two different choices")
        if self.answer_until and not self.choices:
            raise ValueError("answer_until needs choices")
        return self


class MessageSentOut(BaseModel):
    id: uuid.UUID
    recipients: int
    #: ``person_external_ids`` that nobody on the roster has
    unknown: list[str]


class MessageOut(BaseModel):
    id: uuid.UUID
    title: str
    text: str
    #: None = a program of the station, or somebody whose record is gone
    author: str | None
    #: this member wrote it
    mine: bool
    created_at: datetime
    #: what this member can choose; empty = nothing to answer
    choices: list[str]
    answer_until: datetime | None
    read: bool
    my_choice: str | None


class ChoiceIn(BaseModel):
    choice: str = Field(max_length=80)


class ChosenPerson(BaseModel):
    person_id: uuid.UUID
    #: for a program: the id it knows the person by
    external_id: str | None
    name: str
    read: bool
    choice: str | None
    answered_at: datetime | None


class MessageAnswersOut(BaseModel):
    id: uuid.UUID
    external_ref: str | None
    title: str
    choices: list[str]
    answer_until: datetime | None
    people: list[ChosenPerson]


class TargetGroup(BaseModel):
    key: str
    name: str
    short: str | None
    kind: str
    #: how many are in it
    people: int


class GroupAvailability(BaseModel):
    key: str
    name: str
    short: str | None
    available: int
    away: int
    #: no phone and no word from them
    unknown: int


class PersonAvailability(BaseModel):
    person_id: uuid.UUID
    name: str
    #: None = no phone and no word from them
    available: bool | None
    since: datetime | None
    until: datetime | None


class AvailabilityOut(BaseModel):
    """Who is there: numbers per alarm group for everybody, names for officers."""

    groups: list[GroupAvailability]
    people: list[PersonAvailability] | None


class HomeAreaOut(BaseModel):
    version: str
    area: HomeArea


# --- the one page ------------------------------------------------------------------------------


class MeOut(BaseModel):
    """Everything the member's one page shows."""

    person: PersonOut
    groups: list[GroupOut]
    officer: bool
    #: the station rings this person's phones
    rings: bool
    devices: list[DeviceOut]
    status: StatusOut
    #: alarms that still ask for an answer, newest first
    alarms_open: list[AlarmOut]
    #: the next Termine, cancelled ones too
    next_events: list[EventOut]
    #: the newest ones
    messages: list[MessageOut]
    #: a calendar address exists; a new one would end it
    has_calendar: bool

    #: changes with the station's home area (``GET /api/crew/home-area``); None = it has none
    home_area_version: str | None
