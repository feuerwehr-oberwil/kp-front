"""Handing the invitations to the station's own mail service.

KP Front sends no mail itself. ``crew_mail_url`` is a service of the station that does: it gets one
``POST {external_ref, to, name, link, expires_at}`` per person with the key ``crew_mail_key``, and any
2xx means it took the mail over. ``external_ref`` names the invitation, so a second try sends no second
mail. ⚠️ ``to`` and ``link`` never go into a log or an error text: the link signs a person in.
"""

import asyncio
import contextlib
import logging
from collections.abc import Sequence
from datetime import datetime
from typing import NamedTuple

import httpx

from ..config import settings
from ..credentials import get as credential

logger = logging.getLogger(__name__)

TIMEOUT_S = 8.0
#: For all mails of one call: the operator waits for the answer.
TOTAL_S = 45.0
AT_ONCE = 5
ATTEMPTS = 2


class Mail(NamedTuple):
    external_ref: str
    to: str
    name: str
    link: str
    expires_at: datetime


def available() -> bool:
    """https only, also in the own network, for the service and for the link in the mail."""
    return bool(
        credential("crew_mail_url").startswith("https://")
        and credential("crew_mail_key")
        and settings.public_url.strip().startswith("https://")
    )


async def _send(client: httpx.AsyncClient, mail: Mail) -> bool:
    failure = ""
    for _ in range(ATTEMPTS):
        try:
            r = await client.post(
                credential("crew_mail_url"),
                json={**mail._asdict(), "expires_at": mail.expires_at.isoformat()},
                headers={"Authorization": f"Bearer {credential('crew_mail_key')}"},
            )
        except (httpx.HTTPError, httpx.InvalidURL) as e:
            failure = type(e).__name__
            continue
        if r.is_success:
            return True
        failure = f"HTTP {r.status_code}"
        if not r.is_server_error:
            break
    logger.warning("Crew invitation %s was not handed to the mail service: %s", mail.external_ref, failure)
    return False


async def send(mails: Sequence[Mail]) -> set[str]:
    """Hand the mails over and return the ``external_ref`` of each one the service took."""
    taken: set[str] = set()
    slots = asyncio.Semaphore(AT_ONCE)

    # No redirects: they would carry the key and the link to another address.
    async with httpx.AsyncClient(timeout=TIMEOUT_S, follow_redirects=False) as client:

        async def _one(mail: Mail) -> None:
            async with slots:
                if await _send(client, mail):
                    taken.add(mail.external_ref)

        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(TOTAL_S):
                await asyncio.gather(*(_one(m) for m in mails))
    if len(taken) < len(mails):
        logger.warning("Crew invitations: the mail service took %d of %d", len(taken), len(mails))
    return taken
