"""Asking the station's alarm sender to ring phones: an alarm by hand, a message, a phone's own test.

KP Front never talks to a push service for the crew. ``crew_dispatch_url`` is the sender's
``POST …/dispatch``; the same ``external_ref`` is the same alarm there, so a retry rings nobody twice.
"""

import asyncio
import contextlib
import logging
import uuid
from collections.abc import Sequence
from typing import Any, get_args

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import connector_state
from ..auth.capture_limiter import CaptureLimiter
from ..credentials import get as credential
from ..credentials import key_may_go_to
from ..database import async_session_maker, dialect_insert
from ..deployment_config import read_config
from ..models import Personnel
from . import people
from .models import CrewDevice, CrewDispatch
from .schemas import DispatchIn, DispatchOut, SenderMode, SenderSeen

logger = logging.getLogger(__name__)

#: The ``connector_states`` row with the sender's mode.
SENDER = "crew_sender"
#: Time to put the phone into the pocket and lock it.
TEST_DELAY_S = 10
TIMEOUT_S = 10.0
#: When a message is offered to the sender again.
MESSAGE_DELAYS_S = (0, 10, 60, 300)
#: Per person: three tests, then one every 20 seconds.
test_limiter = CaptureLimiter(lambda: (3.0, 1 / 20))

_inflight: set[asyncio.Task[None]] = set()

_unreachable = HTTPException(status.HTTP_502_BAD_GATEWAY, "Der Alarmversand antwortet nicht. Bitte nochmals versuchen.")


def _other_mode(mode: SenderMode) -> HTTPException:
    """The page shows ``mode`` and asks again. Nothing was sent."""
    return HTTPException(
        status.HTTP_409_CONFLICT,
        {
            "code": "crew_sender_mode",
            "message": "Der Alarmversand läuft jetzt anders als angezeigt. Es wurde nichts gesendet.",
            "mode": mode,
        },
    )


def _mode_in(answer: Any) -> SenderMode | None:
    """The sender's present mode in its 409: ``{mode}``, or the same inside ``detail``."""
    if isinstance(answer, dict) and isinstance(answer.get("detail"), dict):
        answer = answer["detail"]
    mode = answer.get("mode") if isinstance(answer, dict) else None
    return mode if mode in get_args(SenderMode) else None


async def require_mode(db: AsyncSession, expected: SenderMode) -> None:
    """Refuse when the sender last said another mode. For what is sent later, when nobody waits for the
    sender's own refusal any more."""
    seen = await sender_seen(db)
    if seen is not None and seen.mode != expected:
        raise _other_mode(seen.mode)


async def sender_said(db: AsyncSession, mode: str | None) -> None:
    """Keep the mode the sender names when it reads the directory. A sender that names none, or one
    this version does not know, changes nothing."""
    if mode in get_args(SenderMode):
        await connector_state.record(db, SENDER, ok=True, detail={"mode": mode})


async def sender_seen(db: AsyncSession) -> SenderSeen | None:
    state = (await connector_state.states(db, (SENDER,)))[SENDER]
    if not state["counts"]:
        return None
    return SenderSeen(mode=state["counts"]["mode"], at=state["lastAttempt"])


async def claim(db: AsyncSession, order: DispatchIn) -> None:
    """Keep whom this ``external_ref`` names, for good: an order whose answer got lost may have rung.
    Refuses the same one for other groups or people."""
    target = {"group_keys": sorted(set(order.group_keys)), "person_ids": sorted({str(p) for p in order.person_ids})}
    stmt = dialect_insert(db)(CrewDispatch).values(external_ref=order.external_ref, **target)
    await db.execute(stmt.on_conflict_do_nothing())
    first = await db.get_one(CrewDispatch, order.external_ref, populate_existing=True)
    if (first.group_keys, first.person_ids) != (target["group_keys"], target["person_ids"]):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            {
                "code": "crew_other_target",
                "message": "Dieser Alarm ging schon an andere Gruppen oder Personen. Bitte als neuen Alarm senden.",
            },
        )
    await db.commit()


def configured() -> bool:
    """The key goes over https only, so another address counts as none."""
    return bool(credential("crew_dispatch_key") and key_may_go_to(credential("crew_dispatch_url")))


def require_configured() -> None:
    if not configured():
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Der Alarmversand ist nicht eingerichtet")


async def send(body: dict[str, Any]) -> DispatchOut:
    """One order to the sender. The caller has checked ``require_configured``. The log names the
    result only: the body holds an address and people."""
    try:
        # No redirects: they would carry the key to another address.
        async with httpx.AsyncClient(timeout=TIMEOUT_S, follow_redirects=False) as client:
            r = await client.post(
                credential("crew_dispatch_url"),
                json=body,
                headers={"Authorization": f"Bearer {credential('crew_dispatch_key')}"},
            )
        if r.status_code == status.HTTP_422_UNPROCESSABLE_CONTENT:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "Der Alarmversand kennt eine der Gruppen oder Personen noch nicht. Bitte in einer Minute nochmals.",
            )
        if r.status_code == status.HTTP_409_CONFLICT and (mode := _mode_in(r.json())):
            raise _other_mode(mode)
        if not r.is_success:
            logger.warning("Crew dispatch answered HTTP %s", r.status_code)
            raise _unreachable
        return DispatchOut.model_validate(r.json())
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("Crew dispatch failed: %s", type(e).__name__)
        raise _unreachable from None


async def _later(body: dict[str, Any], delays: Sequence[float]) -> None:
    for delay in delays:
        await asyncio.sleep(delay)
        # logged in send
        with contextlib.suppress(HTTPException):
            await send(body)
            return


def in_background(body: dict[str, Any], *, delays: Sequence[float]) -> None:
    """Send after the first delay; after a failure again at the next. One ``external_ref`` rings once."""
    task = asyncio.create_task(_later(body, delays))
    _inflight.add(task)
    task.add_done_callback(_inflight.discard)


async def _still_theirs(device_id: str, person_id: uuid.UUID) -> bool:
    """The module is on and this phone is signed in as this person."""
    async with async_session_maker() as db:
        if not (await read_config(db)).crew.enabled:
            return False
        phone = people.live_phones().where(
            CrewDevice.id == device_id,
            CrewDevice.person_id == person_id,
            CrewDevice.push_token.is_not(None),
            CrewDevice.muted.is_(False),
            CrewDevice.person_id.in_(select(Personnel.id).where(Personnel.is_active.is_(True))),
        )
        return (await db.execute(phone)).first() is not None


async def _test(device_id: str, person_id: uuid.UUID, expected: SenderMode) -> None:
    await asyncio.sleep(TEST_DELAY_S)
    if not await _still_theirs(device_id, person_id):
        return
    # logged in send; the phone notices that no test came
    with contextlib.suppress(HTTPException):
        await send(
            {
                "external_ref": f"test:{uuid.uuid4()}",
                "kind": "test",
                "title": "Testalarm",
                "text": "Dieses Handy empfängt Alarme.",
                "device_ids": [device_id],
                # The sender refuses when the phone is somebody else's by its directory.
                "person_id": str(person_id),
                "expected_mode": expected,
            }
        )


def ring_test(device_id: str, person_id: uuid.UUID, expected: SenderMode) -> None:
    """Ring this one phone in ``TEST_DELAY_S`` seconds, if it is still this person's by then."""
    task = asyncio.create_task(_test(device_id, person_id, expected))
    _inflight.add(task)
    task.add_done_callback(_inflight.discard)
