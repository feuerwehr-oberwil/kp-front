"""The reference of an alarm by hand, made here so that every device gets the same one (docs/alarm-server.md).

The alarm server rings nobody twice for one reference. So the same order – same Einsatz, same people and groups,
same words – keeps its reference while nobody knows whether it went out, and for some minutes after it rang: a
second device, a reopened window or a second press must not ring the crew again.
"""

import hashlib
import json
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from .models import AlarmOrderRef

#: After it rang, the same order is the same alarm for this long.
SAME_ORDER = timedelta(minutes=10)
#: An order without an answer stays that order for this long.
OPEN_ORDER = timedelta(hours=24)


def fingerprint(**order: str | list[str]) -> str:
    """What makes an order this one. A list counts without its sequence."""
    same = {k: sorted(set(v)) if isinstance(v, list) else v.strip() for k, v in order.items()}
    return hashlib.sha256(json.dumps(same, sort_keys=True).encode()).hexdigest()


async def reference(db: AsyncSession, key: str) -> str:
    """The reference for this order, committed BEFORE anything is sent. Then call ``rang`` or ``not_sent``;
    neither of them when the outcome is not known."""
    now = datetime.now(UTC)
    find = select(AlarmOrderRef).where(AlarmOrderRef.fingerprint == key).with_for_update()
    order = (await db.execute(find)).scalar_one_or_none()
    if order is None:
        await db.execute(delete(AlarmOrderRef).where(AlarmOrderRef.created_at < now - 2 * OPEN_ORDER))
        try:
            async with db.begin_nested():
                order = AlarmOrderRef(fingerprint=key, ref=_new(), open_tries=0, created_at=now)
                db.add(order)
                await db.flush()
        except IntegrityError:  # another device was first
            order = (await db.execute(find)).scalar_one()
    since, limit = (order.rang_at, SAME_ORDER) if order.rang_at else (order.created_at, OPEN_ORDER)
    if since.replace(tzinfo=since.tzinfo or UTC) < now - limit:
        order.ref, order.open_tries, order.created_at, order.rang_at = _new(), 0, now, None
    order.open_tries += 1
    ref = order.ref
    await db.commit()
    return ref


def _new() -> str:
    return f"kpfront-{uuid.uuid4()}"


async def rang(db: AsyncSession, ref: str) -> None:
    """Phones ring for it."""
    await db.execute(
        update(AlarmOrderRef)
        .where(AlarmOrderRef.ref == ref)
        .values(rang_at=func.coalesce(AlarmOrderRef.rang_at, datetime.now(UTC)))
    )


async def forget(db: AsyncSession, ref: str) -> None:
    """The server took it and no phone rang (trial run): the same words are a new order."""
    await db.execute(delete(AlarmOrderRef).where(AlarmOrderRef.ref == ref))


async def not_sent(db: AsyncSession, ref: str) -> bool:
    """This try sent nothing. True = the order all the same went out earlier, or perhaps did."""
    await db.execute(
        update(AlarmOrderRef).where(AlarmOrderRef.ref == ref).values(open_tries=AlarmOrderRef.open_tries - 1)
    )
    await db.execute(
        delete(AlarmOrderRef).where(
            AlarmOrderRef.ref == ref, AlarmOrderRef.open_tries <= 0, AlarmOrderRef.rang_at.is_(None)
        )
    )
    return await db.scalar(select(AlarmOrderRef.ref).where(AlarmOrderRef.ref == ref)) is not None
