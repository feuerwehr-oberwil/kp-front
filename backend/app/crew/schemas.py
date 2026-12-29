"""Request and answer bodies of the crew API (docs/crew.md)."""

import base64
import binascii
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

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


class MeOut(BaseModel):
    """Everything the member's one page shows."""

    person: PersonOut
    groups: list[GroupOut]
    officer: bool
    #: the station rings this person's phones
    rings: bool
    devices: list[DeviceOut]


class InviteIn(BaseModel):
    """One person, or everybody who has no phone yet."""

    person_id: uuid.UUID | None = None
    all_without_phone: bool = False

    @model_validator(mode="after")
    def _one(self) -> "InviteIn":
        if (self.person_id is None) == (not self.all_without_phone):
            raise ValueError("give person_id or all_without_phone")
        return self


class InviteOut(BaseModel):
    person_id: uuid.UUID
    name: str
    #: the link went out by e-mail
    sent: bool
    #: The personal link, for the QR code or another way. Shown this once. None after an e-mail to
    #: many: nobody needs it then.
    url: str | None
    expires_at: datetime


class MemberOut(BaseModel):
    person_id: uuid.UUID
    name: str
    groups: list[str]
    rings: bool
    has_email: bool
    #: at least one phone that receives an alarm and is loud
    phone_ready: bool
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
