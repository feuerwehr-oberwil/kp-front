"""Asking the station's alarm sender to ring phones: an alarm by hand, a message, a phone's own test.

KP Front never talks to a push service for the crew. ``crew_dispatch_url`` is the sender's
``POST …/dispatch``; the same ``external_ref`` is the same alarm there, so a retry rings nobody twice.
"""

import asyncio
import contextlib
import logging
import uuid
from collections.abc import Sequence
from typing import Any

import httpx
from fastapi import HTTPException, status

from ..auth.capture_limiter import CaptureLimiter
from ..credentials import get as credential
from .schemas import DispatchOut

logger = logging.getLogger(__name__)

#: Time to put the phone into the pocket and lock it.
TEST_DELAY_S = 10
TIMEOUT_S = 10.0
#: When a message is offered to the sender again.
MESSAGE_DELAYS_S = (0, 10, 60, 300)
#: Per person: three tests, then one every 20 seconds.
test_limiter = CaptureLimiter(lambda: (3.0, 1 / 20))

_inflight: set[asyncio.Task[None]] = set()

_unreachable = HTTPException(status.HTTP_502_BAD_GATEWAY, "Der Alarmversand antwortet nicht. Bitte nochmals versuchen.")


def configured() -> bool:
    return bool(credential("crew_dispatch_url") and credential("crew_dispatch_key"))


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


def ring_test(device_id: str) -> None:
    """Ring this one phone in ``TEST_DELAY_S`` seconds. A failure is not tried again: the phone
    notices that no test came."""
    in_background(
        {
            "external_ref": f"test:{uuid.uuid4()}",
            "kind": "test",
            "title": "Testalarm",
            "text": "Dieses Handy empfängt Alarme.",
            "device_ids": [device_id],
        },
        delays=(TEST_DELAY_S,),
    )
