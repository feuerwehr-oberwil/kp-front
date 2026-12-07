"""Cookie helpers — httpOnly, SameSite=Lax, Secure auto-on in production, single-origin."""

from datetime import UTC, datetime, timedelta

from fastapi import Response
from jwt import InvalidTokenError as JWTError
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from .incident_link import LINK_COOKIE
from .security import decode_token, successor_jti
from .token_blocklist import token_blocklist

ACCESS_COOKIE = "access_token"
REFRESH_COOKIE = "refresh_token"
ADMIN_COOKIE = "admin_session"


def _set_session_cookie(response: Response, key: str, value: str, max_age: int) -> None:
    """The one place the session-cookie flags are spelled out. Every auth cookie in this app
    is httpOnly + SameSite=Lax + Secure-in-production + site-wide; keeping that in a single
    function means a flag can't drift on one cookie and not the others."""
    response.set_cookie(
        key,
        value,
        max_age=max_age,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        path="/",
    )


def set_auth_cookies(response: Response, access_token: str, refresh_token: str | None = None) -> None:
    _set_session_cookie(response, ACCESS_COOKIE, access_token, settings.access_token_expire_minutes * 60)
    if refresh_token is not None:
        _set_session_cookie(response, REFRESH_COOKIE, refresh_token, settings.refresh_token_expire_days * 24 * 3600)


def clear_auth_cookies(response: Response) -> None:
    """«Abmelden» sheds everything this browser is – its login AND any link session.

    The link cookie goes too, and that does not undo the decoupling. Opening a link still does
    not sign this device out, and the SPA never reads a link cookie once a page has said it is
    not one (auth/incident_link · LINK_MODE_HEADER); the direction that still matters is the
    one nothing else covers. The link cookie is site-wide and lasts 12 h, so requests the
    browser makes with NO header of ours – an address typed into the bar, an ``<img
    src="/api/media/…">``, the service worker – keep answering as the link guest long after
    the person handed the tablet back. «Abmelden» is the one gesture that means «I am done on
    this device», so it is the one place that must end that too. A link page loses nothing: it
    has no Abmelden of its own (src/App), and its token is still in its address bar.
    """
    response.delete_cookie(ACCESS_COOKIE, path="/")
    response.delete_cookie(REFRESH_COOKIE, path="/")
    response.delete_cookie(LINK_COOKIE, path="/")


def set_admin_cookie(response: Response, token: str) -> None:
    _set_session_cookie(response, ADMIN_COOKIE, token, settings.admin_session_expire_minutes * 60)


def clear_admin_cookie(response: Response) -> None:
    response.delete_cookie(ADMIN_COOKIE, path="/")


def set_link_cookie(response: Response, token: str) -> None:
    """The logged-out incident-link session (app/auth/incident_link.py) — same flags as every
    other session cookie here; only its lifetime differs."""
    _set_session_cookie(response, LINK_COOKIE, token, int(settings.incident_link_session_ttl.total_seconds()))


#: The Stations-Terminal enrollment (auth/incident_link · `tk`) — the one deliberately
#: long-lived cookie in this app. It is a device credential, not a session: it can do exactly
#: one thing (ask the terminal exchange for a link session), it carries a key FINGERPRINT and
#: never the key, and rotating `terminal_link_key` ends it everywhere at once. Deliberately
#: NOT cleared by «Abmelden»: the enrollment is the station's (an admin set this PC up), not
#: the person's who happens to log in and out on the same browser.
TERMINAL_COOKIE = "terminal_device"


def set_terminal_cookie(response: Response, token: str) -> None:
    _set_session_cookie(response, TERMINAL_COOKIE, token, int(settings.terminal_device_ttl.total_seconds()))


async def revoke_token(token: str | None, db: AsyncSession | None = None, *, refresh: bool = False) -> None:
    """Block this cookie and, for refresh, its replay-grace successor in the same transaction."""
    if not token:
        return
    try:
        payload = decode_token(token)
    except JWTError:
        return
    jti = payload.get("jti")
    exp = payload.get("exp")
    if isinstance(jti, str) and jti and exp:
        expires_at = datetime.fromtimestamp(exp, tz=UTC)
        newly_revoked = await token_blocklist.revoke(jti, expires_at, db)
        if refresh:
            if not newly_revoked:  # An issued successor has its own, later expiry.
                expires_at = datetime.now(UTC) + timedelta(days=settings.refresh_token_expire_days)
            successor = successor_jti(jti)
            if await token_blocklist.revoke(successor, expires_at, db) and not newly_revoked:
                # A racing refresh already issued the successor. Close its redelivery window too.
                await token_blocklist.revoke(successor_jti(successor), expires_at, db)
