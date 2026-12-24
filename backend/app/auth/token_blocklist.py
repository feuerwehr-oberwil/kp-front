"""DB-backed JWT JTI blocklist with opportunistic + periodic pruning.

Revoked/logged-out tokens are persisted in the ``revoked_tokens`` table so they stay
revoked across restarts and across multiple instances (the previous in-memory store
silently re-validated them on restart / on a second instance).

The public interface (``revoke`` / ``is_revoked`` / ``cleanup_expired`` and the cleanup
task lifecycle) is unchanged, so ``dependencies.py``, ``router.py`` and ``cookies.py``
don't change. The store opens its own short-lived session per call via the app session
factory; callers therefore still pass no DB handle. This runs on every authenticated
request, so ``is_revoked`` is a single indexed primary-key lookup.
"""

import asyncio
import contextlib
import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from ..database import dialect_insert, execute_dml
from ..models import RevokedToken

logger = logging.getLogger(__name__)


class TokenBlocklist:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession] | None = None) -> None:
        # Resolved lazily so importing this module never forces the engine to build
        # (keeps the pure/unit tests import-safe) and so tests can inject a test factory.
        self._session_factory = session_factory
        self._cleanup_task: asyncio.Task | None = None
        self._cleanup_interval = 3600

    def _factory(self) -> async_sessionmaker[AsyncSession]:
        if self._session_factory is None:
            from ..database import async_session_maker

            self._session_factory = async_session_maker
        return self._session_factory

    # --- cleanup task lifecycle (unchanged interface) ------------------------------

    async def start_cleanup_task(self) -> None:
        if self._cleanup_task is None:
            self._cleanup_task = asyncio.create_task(self._cleanup_loop())
            logger.info("Token blocklist cleanup task started")

    async def stop_cleanup_task(self) -> None:
        if self._cleanup_task:
            self._cleanup_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._cleanup_task
            self._cleanup_task = None

    async def _cleanup_loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(self._cleanup_interval)
                from ..demo_sleep import idle

                if idle():  # an idle public demo makes no traffic (app/demo_sleep)
                    continue
                await self.cleanup_expired()
            except asyncio.CancelledError:
                break
            except Exception as e:  # noqa: BLE001
                logger.error(f"Token blocklist cleanup error: {e}")

    # --- public store API (unchanged signatures) -----------------------------------

    async def revoke(self, jti: str, expires_at: datetime) -> None:
        """Persist a token's JTI as revoked until its own expiry (idempotent)."""
        async with self._factory()() as session:
            await self._revoke(session, jti, expires_at)
            await session.commit()

    async def revoke_in_session(self, jti: str, expires_at: datetime, db: AsyncSession) -> bool:
        """Join the native device removal transaction; report whether the JTI was newly revoked."""
        return await self._revoke(db, jti, expires_at)

    async def is_revoked(self, jti: str) -> bool:
        """Hot path: single indexed PK lookup; ``True`` iff the JTI is blocklisted."""
        async with self._factory()() as session:
            found = (
                await session.execute(select(RevokedToken.jti).where(RevokedToken.jti == jti))
            ).scalar_one_or_none()
            return found is not None

    async def consume(self, jti: str, expires_at: datetime) -> bool:
        """Atomically revoke a presented one-time token.

        Exactly one concurrent caller can insert the JTI and receives ``True``; every replay
        receives ``False``. This combines refresh-token check + rotation in one database
        statement instead of the racy ``is_revoked`` then ``revoke`` pair.
        """
        async with self._factory()() as session:
            inserted = await self._revoke(session, jti, expires_at)
            await session.commit()
            return inserted

    async def rotation_replayable(self, jti: str, successor: str, within: timedelta) -> bool:
        """May a refresh token whose ``consume`` just failed be answered once more?

        Only as a RE-DELIVERY of its one rotation (auth/security · `successor_jti`): the token
        was consumed less than ``within`` ago, and its successor has been neither consumed (the
        client evidently received it and moved on) nor revoked (a logout blocks the successor
        of the token it ends — auth/cookies · `revoke_refresh_token`). Anything older, or a
        chain that has moved past this token, stays refused.
        """
        async with self._factory()() as session:
            consumed_at = (
                await session.execute(select(RevokedToken.revoked_at).where(RevokedToken.jti == jti))
            ).scalar_one_or_none()
            if consumed_at is None:
                return False
            if consumed_at.tzinfo is None:  # SQLite hands back naive datetimes; they are UTC
                consumed_at = consumed_at.replace(tzinfo=UTC)
            if datetime.now(UTC) - consumed_at > within:
                return False
            moved_on = (
                await session.execute(select(RevokedToken.jti).where(RevokedToken.jti == successor))
            ).scalar_one_or_none()
            return moved_on is None

    async def cleanup_expired(self) -> int:
        """Delete rows whose tokens have already expired; returns rows removed."""
        async with self._factory()() as session:
            now = datetime.now(UTC)
            result = await execute_dml(session, delete(RevokedToken).where(RevokedToken.expires_at <= now))
            await session.commit()
            return result.rowcount or 0

    # --- internals -----------------------------------------------------------------

    async def _revoke(self, session: AsyncSession, jti: str, expires_at: datetime) -> bool:
        """Insert one revocation if absent; return whether this call inserted it."""
        # Opportunistic prune so the table can't grow unbounded between periodic sweeps.
        await session.execute(delete(RevokedToken).where(RevokedToken.expires_at <= datetime.now(UTC)))
        stmt = (
            dialect_insert(session)(RevokedToken)
            # revoked_at from THIS clock, not the database's: `rotation_replayable` measures a
            # grace window against it, and the app and its database need not share a host.
            .values(jti=jti, expires_at=expires_at, revoked_at=datetime.now(UTC))
            .on_conflict_do_nothing(index_elements=["jti"])
            .returning(RevokedToken.jti)
        )
        return (await session.execute(stmt)).scalar_one_or_none() is not None


token_blocklist = TokenBlocklist()
