"""KP Alarm, the station's own alarm server, as KP Front reads and asks it (docs/alarm-server.md).

KP Front is one of its consumers: it reads who is coming and it can order an alarm by hand. It holds no
phones, no push and nobody of that server. Off until ``alarm_server_url`` and ``alarm_server_key`` are set.

* **An Einsatz finds its alarm by number alone**, never by title or time: the number the alerting system gave
  both (:func:`numbers_of`). An alarm by hand from here is remembered as an audit event of the Einsatz.
* **Only a live, open alarm speaks.** In a trial run (``shadow``) no phone rang, so its «nobody answered» says
  nothing and must not hide the answers people gave in Divera.
* **People are matched by the ids both know** (provider + external id), never by name.
* An error never carries the address or the key.
"""

import asyncio
import logging
import uuid
from collections.abc import Sequence
from typing import Any, Literal
from urllib.parse import quote

import httpx
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .credentials import get as credential
from .models import DiveraEmergency, Incident, IncidentEvent, PersonnelExternalIdentity

logger = logging.getLogger(__name__)

Mode = Literal["off", "shadow", "live"]
READ_SECONDS = 5.0
#: Below the browser's 20 s, so the operator reads our words and not a timeout.
DISPATCH_SECONDS = 15.0
#: The audit event that ties an alarm by hand to its Einsatz.
DISPATCH_OP = "alarm.dispatch"
#: The server refuses a longer number.
_MAX_NUMBER = 120


class AlarmServerError(Exception):
    """``problem``: ``unreachable`` (no answer), ``key`` (refused), ``wrong_server`` (something else answers
    there) or ``refused`` (it said no, see ``status`` and ``body``)."""

    def __init__(
        self, problem: Literal["unreachable", "key", "wrong_server", "refused"], status: int = 0, body: Any = None
    ):
        super().__init__(problem)
        self.problem, self.status, self.body = problem, status, body


class ExternalId(BaseModel):
    provider: str
    external_id: str


class Group(BaseModel):
    key: str
    name: str
    short: str | None = None
    kind: str = "alarm"
    people: int = 0
    #: what an alarm to it would reach now; None = the server does not tell
    phones: int | None = None
    without_phone: int | None = None


class AlarmGroup(BaseModel):
    key: str
    name: str
    short: str | None = None
    available: int
    total: int
    alarmed: bool


class Counts(BaseModel):
    coming: int = 0
    not_coming: int = 0
    open: int = 0


class AnsweredPerson(BaseModel):
    person_id: str
    name: str
    answer: str | None = None
    received: bool = False
    rang: bool = False
    identities: list[ExternalId] = Field(default_factory=list)


class Answers(BaseModel):
    alarm_id: str
    kind: str
    mode: Mode
    open: bool
    counts: Counts
    groups: list[AlarmGroup] | None = None
    next_group: str | None = None
    #: None = the key may not see names
    people: list[AnsweredPerson] | None = None


class Dispatched(BaseModel):
    alarm_id: str
    mode: Mode
    phones: int
    without_phone: int
    not_on_list: int = 0
    unknown: list[ExternalId] = Field(default_factory=list)
    repeated: bool = False


class _State(BaseModel):
    mode: Mode


def configured() -> bool:
    """⚠️ Reads the cached credentials: ``await credentials.load(db)`` first."""
    return bool(credential("alarm_server_url") and credential("alarm_server_key"))


async def _call(method: str, path: str, *, json: dict | None = None, seconds: float = READ_SECONDS) -> Any:
    url = credential("alarm_server_url").rstrip("/") + "/api/station" + path
    headers = {"Authorization": f"Bearer {credential('alarm_server_key')}"}
    try:
        async with asyncio.timeout(seconds), httpx.AsyncClient(timeout=seconds) as client:
            answer = await client.request(method, url, json=json, headers=headers)
    except (httpx.HTTPError, httpx.InvalidURL, TimeoutError, ValueError) as e:
        logger.warning("Alarm server: no answer (%s)", type(e).__name__)
        raise AlarmServerError("unreachable") from None
    if answer.status_code in (401, 403):
        raise AlarmServerError("key", answer.status_code)
    try:
        body = answer.json()
    except ValueError:
        body = None
    # Only the server's own 503 says that nothing happened, and not when it says «unknown» itself. Any other 5xx,
    # a proxy's page or its JSON, leaves open whether an order went out.
    said = body.get("detail") if answer.status_code == 503 and isinstance(body, dict) else None
    if answer.is_server_error and (not said or (isinstance(said, dict) and said.get("code") == "unknown")):
        raise AlarmServerError("unreachable", answer.status_code)
    if body is None:  # another website
        raise AlarmServerError("wrong_server", answer.status_code)
    if not answer.is_success:
        raise AlarmServerError("refused", answer.status_code, body)
    return body


async def mode() -> Mode:
    try:
        return _State.model_validate(await _call("GET", "/state")).mode
    except ValidationError:
        raise AlarmServerError("wrong_server") from None
    except AlarmServerError as e:
        if e.status == 404:
            raise AlarmServerError("wrong_server") from None
        raise


async def groups() -> list[Group]:
    try:
        return [Group.model_validate(g) for g in await _call("GET", "/groups")]
    except (ValidationError, TypeError):
        raise AlarmServerError("wrong_server") from None


async def answers(number: str) -> Answers | None:
    """None = the server does not know this alarm."""
    try:
        return Answers.model_validate(await _call("GET", f"/alarms/{quote(number, safe='')}/answers"))
    except ValidationError:
        raise AlarmServerError("wrong_server") from None
    except AlarmServerError as e:
        if e.status == 404:
            return None
        raise


async def dispatch(order: dict[str, Any]) -> Dispatched:
    """⚠️ After ``unreachable`` the alarm can have gone out: repeat it with the same ``external_ref`` only."""
    try:
        return Dispatched.model_validate(await _call("POST", "/dispatch", json=order, seconds=DISPATCH_SECONDS))
    except ValidationError:
        # it took the order and answered in words this build cannot read
        raise AlarmServerError("unreachable") from None


async def numbers_of(db: AsyncSession, incident: Incident) -> list[str]:
    """The numbers of this Einsatz's alarms at the alarm server, oldest first."""
    taken = (
        await db.execute(
            select(DiveraEmergency.divera_number)
            .where(DiveraEmergency.taken_incident_id == incident.id, DiveraEmergency.divera_number.is_not(None))
            .order_by(func.coalesce(DiveraEmergency.ts_create, 0), DiveraEmergency.received_at)
        )
    ).scalars()
    by_hand = (
        await db.execute(
            select(IncidentEvent.payload_json)
            .where(IncidentEvent.incident_id == incident.id, IncidentEvent.op_type == DISPATCH_OP)
            .order_by(IncidentEvent.seq)
        )
    ).scalars()
    # a Divera alarm's `source_ref` is Divera's own id, which no other system knows
    own = [incident.source_ref] if incident.source != "divera" else []
    found = [*taken, *own, *((p or {}).get("alarm_id") for p in by_hand)]
    return list(dict.fromkeys(n for n in found if isinstance(n, str) and 0 < len(n) <= _MAX_NUMBER))


async def _ours(db: AsyncSession, people: Sequence[AnsweredPerson]) -> dict[str, str]:
    """Their person id → our personnel id, where the shared ids name exactly one of ours."""
    pairs = {(i.provider, i.external_id) for p in people for i in p.identities}
    if not pairs:
        return {}
    rows = await db.execute(
        select(
            PersonnelExternalIdentity.provider,
            PersonnelExternalIdentity.external_id,
            PersonnelExternalIdentity.personnel_id,
        ).where(PersonnelExternalIdentity.external_id.in_({external_id for _, external_id in pairs}))
    )
    owner = {(provider, external_id): str(pid) for provider, external_id, pid in rows}
    out = {}
    for p in people:
        found = {owner[k] for i in p.identities if (k := (i.provider, i.external_id)) in owner}
        if len(found) == 1:
            out[p.person_id] = found.pop()
    return out


def merge(alarms: Sequence[Answers], ours: dict[str, str]) -> dict:
    """What the Anwesenheit shows of an Einsatz's alarms, OLDEST first: per person the newest answer, and a
    Nachalarm that is not answered yet leaves the earlier answer standing."""
    said: dict[str, str | None] = {}
    for alarm in alarms:
        for p in alarm.people or []:
            if p.answer or p.person_id not in said:
                said[p.person_id] = p.answer
    by_kind = {kind: [p for p, a in said.items() if a == kind] for kind in ("coming", "not_coming", None)}
    counts = {"coming": len(by_kind["coming"]), "not_coming": len(by_kind["not_coming"]), "open": len(by_kind[None])}
    if any(a.people is None for a in alarms):
        # Without names one person in two alarms counts twice: take the larger alarm, never the sum.
        counts = {k: max(getattr(a.counts, k) for a in alarms) for k in counts}
    known = {k: sorted(ours[p] for p in by_kind[k] if p in ours) for k in ("coming", "not_coming")}
    called = {g.key for a in alarms for g in a.groups or [] if g.alarmed}
    latest = next((a.groups for a in reversed(alarms) if a.groups), [])
    return {
        "available": True,
        "source": "alarm_server",
        **known,
        "counts": counts | {"unmapped": counts["coming"] + counts["not_coming"] - sum(map(len, known.values()))},
        "groups": [g.model_dump() | {"alarmed": g.key in called} for g in latest],
        # each alarm knows only its own groups: a mark on one that another alarm called is no advice
        "next_group": next(
            (a.next_group for a in reversed(alarms) if a.next_group and a.next_group not in called), None
        ),
    }


async def incident_answers(db: AsyncSession, incident: Incident) -> tuple[dict | None, bool]:
    """(who comes to this Einsatz, did the server fail to answer). None = it has nothing to say about it."""
    numbers = await numbers_of(db, incident)
    await db.commit()  # nothing is pending; no connection is held while another server is asked
    asked = await asyncio.gather(*(answers(n) for n in numbers), return_exceptions=True)
    failed = False
    for a in asked:
        if isinstance(a, AlarmServerError):
            failed = True
        elif isinstance(a, BaseException):
            raise a
    live = [a for a in asked if isinstance(a, Answers) and a.mode == "live" and a.open and a.kind == "alarm"]
    if not live:
        return None, failed
    people = [p for a in live for p in a.people or []]
    return merge(live, await _ours(db, people)), failed


async def identities_of(db: AsyncSession, personnel_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, list[ExternalId]]:
    """The ids of these people at every provider. Somebody without one has an empty list."""
    out: dict[uuid.UUID, list[ExternalId]] = {pid: [] for pid in personnel_ids}
    rows = await db.execute(
        select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id.in_(list(out)))
    )
    for i in rows.scalars():
        out[i.personnel_id].append(ExternalId(provider=i.provider, external_id=i.external_id))
    return out
