"""Native logout commits device-token removal and session revocation together."""

from datetime import UTC, datetime, timedelta

from fastapi import Request, Response
from jwt import InvalidTokenError as JWTError
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..database import async_session_maker
from ..models import NativePushToken, User
from .cookies import clear_auth_cookies
from .dependencies import device_session_user
from .security import decode_token, successor_jti
from .token_blocklist import token_blocklist


async def logout_native(
    request: Request, response: Response, token: str, access_token: str | None, refresh_token: str | None
) -> dict:
    async with async_session_maker.begin() as db:
        user = await device_session_user(request, access_token, refresh_token, db, logout=True)
        if user is not None:
            await db.execute(select(User.id).where(User.id == user.id).with_for_update())
            await db.execute(
                delete(NativePushToken).where(NativePushToken.user_id == user.id, NativePushToken.token == token)
            )
        await _revoke_cookie(access_token, db)
        await _revoke_cookie(refresh_token, db, refresh=True)
        clear_auth_cookies(response)
    return {"ok": True}


async def _revoke_cookie(token: str | None, db: AsyncSession, *, refresh: bool = False) -> None:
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
        newly_revoked = await token_blocklist.revoke_in_session(jti, expires_at, db)
        if refresh:
            if not newly_revoked:  # An issued successor has its own, later expiry.
                expires_at = datetime.now(UTC) + timedelta(days=settings.refresh_token_expire_days)
            successor = successor_jti(jti)
            if await token_blocklist.revoke_in_session(successor, expires_at, db) and not newly_revoked:
                # A racing refresh already issued the successor. Close its redelivery window too.
                await token_blocklist.revoke_in_session(successor_jti(successor), expires_at, db)
