"""KP Alarm, the station's own alarm server, as KP Front reads and asks it (docs/alarm-server.md).

KP Front is one of its consumers: it reads who is coming and it can order an alarm by hand. It holds no
phones, no push and nobody of that server. Off until ``alarm_server_url`` and ``alarm_server_key`` are set.

* **An Einsatz finds its alarm by number alone**, never by title or time: the number the alerting system gave
  both (:func:`numbers_of`). An alarm by hand from here is remembered as an audit event of the Einsatz.
* **Only a live, open alarm speaks.** In a trial run (``shadow``) no phone rang, so its «nobody answered» says
  nothing and must not hide the answers people gave in Divera.
* **People are matched by the ids both know** (provider + external id), never by name.
* An error never carries the address, the key or a word of the other server: our pages and logs say our own
  sentence for its ``code``.
"""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable, Iterable, Sequence
from typing import Any, Literal, get_args
from urllib.parse import quote, urlsplit

import httpx
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from . import connector_state
from .credentials import get as credential
from .models import ConnectorState, DiveraEmergency, Incident, IncidentEvent, PersonnelExternalIdentity

logger = logging.getLogger(__name__)

Mode = Literal["off", "shadow", "live"]
READ_SECONDS = 5.0
#: Below the browser's 20 s, so the operator reads our words and not a timeout.
DISPATCH_SECONDS = 15.0
#: The audit event that ties an alarm by hand to its Einsatz.
DISPATCH_OP = "alarm.dispatch"
#: The server refuses a longer number.
_MAX_NUMBER = 120


#: Its refusals after which nothing went out (``unknown`` is not one of them).
NOTHING_SENT = {
    "crew_sender_mode",
    "crew_other_target",
    "unknown_target",
    "nobody",
    "invalid",
    "not_sent",
    "sending_off",
    "key_wrong",
    "right_missing",
    "no_consumer",
}
_KEY = {"key_wrong", "right_missing", "no_consumer"}

Problem = Literal["unreachable", "key", "wrong_server", "insecure", "refused"]


class AlarmServerError(Exception):
    """``problem``: ``unreachable`` (no answer), ``key`` (refused), ``wrong_server`` (something else answers there),
    ``insecure`` (not https, never asked) or ``refused`` (it said no, see ``code``).

    ⚠️ ``maybe_sent``: the request left and no answer of the server's own says that nothing went out. A page of a
    proxy, also a «200» or a «503», proves nothing."""

    def __init__(
        self,
        problem: Problem,
        status: int = 0,
        *,
        code: str | None = None,
        mode: Mode | None = None,
        maybe_sent: bool = True,
    ):
        super().__init__(problem)
        self.problem, self.status, self.code, self.mode, self.maybe_sent = problem, status, code, mode, maybe_sent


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


class State(BaseModel):
    mode: Mode
    #: what the key may do; None = this server does not tell
    rights: list[str] | None = None


def configured() -> bool:
    """⚠️ Reads the cached credentials: ``await credentials.load(db)`` first."""
    return bool(credential("alarm_server_url") and credential("alarm_server_key"))


def secure(url: str) -> bool:
    """The key travels over https only; plain http to this machine is for a test."""
    parts = urlsplit(url)
    return parts.scheme == "https" or (parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1"))


def _refusal(status: int, body: Any) -> AlarmServerError:
    said = body.get("detail") if isinstance(body, dict) else None
    detail = said if isinstance(said, dict) else {}
    code = detail.get("code")
    if isinstance(code, str) and code in NOTHING_SENT:
        now = detail.get("mode")
        return AlarmServerError(
            "key" if code in _KEY else "refused",
            status,
            code=code,
            mode=now if now in get_args(Mode) else None,
            maybe_sent=False,
        )
    if status >= 500:
        return AlarmServerError("unreachable", status)
    if status in (401, 403):
        return AlarmServerError("key", status)
    return AlarmServerError("wrong_server" if body is None else "refused", status)


async def _call(method: str, path: str, *, json: dict | None = None, seconds: float = READ_SECONDS) -> Any:
    url = credential("alarm_server_url").rstrip("/") + "/api/station" + path
    if not secure(url):
        raise AlarmServerError("insecure", maybe_sent=False)
    headers = {"Authorization": f"Bearer {credential('alarm_server_key')}"}
    try:
        async with asyncio.timeout(seconds), httpx.AsyncClient(timeout=seconds) as client:
            answer = await client.request(method, url, json=json, headers=headers)
    except (httpx.ConnectError, httpx.ConnectTimeout, httpx.InvalidURL, httpx.UnsupportedProtocol) as e:
        logger.warning("Alarm server: no connection (%s)", type(e).__name__)
        raise AlarmServerError("unreachable", maybe_sent=False) from None
    except (httpx.HTTPError, TimeoutError, ValueError) as e:
        logger.warning("Alarm server: no answer (%s)", type(e).__name__)
        raise AlarmServerError("unreachable") from None
    try:
        body = answer.json()
    except ValueError:
        body = None
    if not answer.is_success:
        raise _refusal(answer.status_code, body)
    if body is None:  # another website
        raise AlarmServerError("wrong_server", answer.status_code)
    return body


async def state() -> State:
    try:
        return State.model_validate(await _call("GET", "/state"))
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
    """⚠️ After an error with ``maybe_sent`` repeat it with the same ``external_ref`` only."""
    try:
        return Dispatched.model_validate(await _call("POST", "/dispatch", json=order, seconds=DISPATCH_SECONDS))
    except ValidationError:
        # it took the order and answered in words this build cannot read
        raise AlarmServerError("unreachable") from None


async def numbers_of(db: AsyncSession, incident: Incident) -> tuple[list[str], list[str]]:
    """The numbers of this Einsatz at the alarm server, oldest first: of its own alarms, and of those by hand."""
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

    def usable(found: Iterable[Any]) -> list[str]:
        return list(dict.fromkeys(n for n in found if isinstance(n, str) and 0 < len(n) <= _MAX_NUMBER))

    first = usable([*taken, *own])
    return first, [n for n in usable((p or {}).get("alarm_id") for p in by_hand) if n not in first]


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


def merge(alarms: Sequence[Answers], ours: dict[str, str], beside: dict | None = None) -> dict:
    """What the Anwesenheit shows of an Einsatz's alarms, OLDEST first: per person the newest answer, and a
    Nachalarm that is not answered yet leaves the earlier answer standing.

    ``beside``: the Divera answers to the first alarm, when these are only alarms by hand. They are added to them."""
    beside = beside if beside and beside.get("available") else None
    said: dict[str, str | None] = {}
    named = set(ours.values())
    strangers = {"coming": 0, "not_coming": 0, "open": 0}
    if beside:
        for kind in ("coming", "not_coming"):
            said |= dict.fromkeys(beside[kind], kind)
            named |= set(beside[kind])
            strangers[kind] = beside["counts"][kind] - len(beside[kind])
    for alarm in alarms:
        for p in alarm.people or []:
            who = ours.get(p.person_id, p.person_id)
            if p.answer or who not in said:
                said[who] = p.answer
    by_kind = {kind: [p for p, a in said.items() if a == kind] for kind in ("coming", "not_coming", None)}
    counts = {k: len(by_kind[None if k == "open" else k]) + n for k, n in strangers.items()}
    if any(a.people is None for a in alarms):
        # Without names one person in two alarms counts twice: take the larger alarm, never the sum.
        counts = {k: max(n, *(getattr(a.counts, k) for a in alarms)) for k, n in counts.items()}
    known = {k: sorted(p for p in by_kind[k] if p in named) for k in ("coming", "not_coming")}
    out = {
        "available": True,
        **known,
        "counts": counts | {"unmapped": counts["coming"] + counts["not_coming"] - sum(map(len, known.values()))},
    }
    if beside:
        # Which groups the first alarm called is not known here, so none is marked or advised.
        return out
    called = {g.key for a in alarms for g in a.groups or [] if g.alarmed}
    latest = next((a.groups for a in reversed(alarms) if a.groups), [])
    return out | {
        "source": "alarm_server",
        "groups": [g.model_dump() | {"alarmed": g.key in called} for g in latest],
        # each alarm knows only its own groups: a mark on one that another alarm called is no advice
        "next_group": next(
            (a.next_group for a in reversed(alarms) if a.next_group and a.next_group not in called), None
        ),
    }


async def incident_answers(
    db: AsyncSession, incident: Incident, divera: Callable[[], Awaitable[dict]]
) -> tuple[dict, bool]:
    """(who comes to this Einsatz, did the server fail to answer).

    Its answers replace Divera's only where it rings the Einsatz's own alarm; those to an alarm by hand are added."""
    own, by_hand = await numbers_of(db, incident)
    await db.commit()  # nothing is pending; no connection is held while another server is asked
    numbers = [*own, *by_hand]
    asked = dict(
        zip(numbers, await asyncio.gather(*(answers(n) for n in numbers), return_exceptions=True), strict=True)
    )
    for a in asked.values():
        if isinstance(a, BaseException) and not isinstance(a, AlarmServerError):
            raise a
    failed = any(isinstance(a, AlarmServerError) for a in asked.values())
    live = {
        n: a for n, a in asked.items() if isinstance(a, Answers) and a.mode == "live" and a.open and a.kind == "alarm"
    }
    beside = None if any(n in live for n in own) else await divera()
    if not live:
        return beside or {}, failed
    people = [p for a in live.values() for p in a.people or []]
    return merge(list(live.values()), await _ours(db, people), beside), failed


async def _roster_provider(db: AsyncSession) -> str:
    """Who keeps the Mannschaft: the published roster where the station has one, else Divera."""
    if credential("station_index_source") or credential("roster_snapshot_source"):
        report = await db.scalar(
            select(ConnectorState.detail).where(ConnectorState.name == connector_state.ROSTER_SNAPSHOT)
        )
        provider = ((report or {}).get("lastGood") or {}).get("provider")
        if isinstance(provider, str):
            return provider
    return "divera"


async def identities_of(db: AsyncSession, personnel_ids: Sequence[uuid.UUID]) -> dict[uuid.UUID, ExternalId | None]:
    """ONE id per person, the roster's before any other. ⚠️ Never two: where they belong to two people of the
    alarm server, both would ring."""
    first = await _roster_provider(db)
    rows = await db.execute(
        select(PersonnelExternalIdentity).where(PersonnelExternalIdentity.personnel_id.in_(personnel_ids))
    )
    out: dict[uuid.UUID, ExternalId | None] = dict.fromkeys(personnel_ids)
    for i in sorted(rows.scalars(), key=lambda i: (i.provider != first, i.provider)):
        out[i.personnel_id] = out[i.personnel_id] or ExternalId(provider=i.provider, external_id=i.external_id)
    return out
