"""Whether an alarm can still reach KP Front, for the wall monitor (api/monitor).

A station that watches its own way in (modems, SMS gateway, alerting system) can say so at
``ALARM_STATUS_URL``. Without it the wall cannot tell «no alarm» from «no alarm gets through». The
answer is JSON, from any tool::

    {"overall": "ok" | "degraded" | "down", "reason": "one sentence for people"}

The monitor never waits for it: :func:`state` answers from memory and asks in the background.
⚠️ A status page that does not answer is «unknown» and never «ok».
"""

import asyncio
import logging
import time
from typing import Literal
from urllib.parse import urlsplit

import httpx
from pydantic import BaseModel, ValidationError

from .config import settings

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 8.0
REFRESH_SECONDS = 30
#: A restart of the status page is no news. After this long without an answer the state is unknown.
UNKNOWN_AFTER_SECONDS = 5 * 60
REASON_CHARS = 160


class _Answer(BaseModel):
    overall: Literal["ok", "degraded", "down"]
    reason: str = ""


class MonitorAlarmPath(BaseModel):
    state: Literal["ok", "degraded", "down", "unknown"]
    #: the station's own words
    reason: str | None


_last: tuple[float, MonitorAlarmPath] | None = None
_first_asked: float | None = None
_tried_at: float | None = None
_running: asyncio.Task[None] | None = None


def reset() -> None:
    """Forget everything (tests)."""
    global _last, _first_asked, _tried_at, _running
    _last = _first_asked = _tried_at = _running = None


async def _ask() -> None:
    global _last
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            r = await client.get(settings.alarm_status_url)
            r.raise_for_status()
            answer = _Answer.model_validate_json(r.content)
        _last = (
            time.monotonic(),
            MonitorAlarmPath(state=answer.overall, reason=answer.reason.strip()[:REASON_CHARS] or None),
        )
    except (httpx.HTTPError, ValidationError) as e:
        logger.warning("Alarm path status fetch failed: %s", type(e).__name__)


def state() -> MonitorAlarmPath | None:
    """What the station's status page said last. None = no page, or not asked long enough to tell."""
    global _first_asked, _tried_at, _running
    if urlsplit(settings.alarm_status_url).scheme != "https":
        return None
    clock = time.monotonic()
    if _first_asked is None:
        _first_asked = clock
    if (_tried_at is None or clock - _tried_at >= REFRESH_SECONDS) and (_running is None or _running.done()):
        _tried_at = clock
        _running = asyncio.create_task(_ask())
    if clock - (_last[0] if _last else _first_asked) >= UNKNOWN_AFTER_SECONDS:
        return MonitorAlarmPath(state="unknown", reason=None)
    return _last[1] if _last else None
