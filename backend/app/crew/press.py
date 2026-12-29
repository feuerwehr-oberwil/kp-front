"""When did somebody press? The phone says it, and the phones deliver late, twice and in any order.

The newest press wins. A clock that runs ahead counts as the moment its press first arrived, and that
moment is kept: the same press again must not look newer than what was pressed in between.
"""

from datetime import UTC, datetime

#: how many presses of a clock that runs ahead one row remembers
KEEP = 50

#: ``[what and when the phone said, when it first arrived]``
Early = list[list[str]]


def moment(early: Early, what: str, at: datetime, now: datetime) -> tuple[datetime, Early]:
    """The moment that counts, and ``early`` to store."""
    key = f"{what} {at.astimezone(UTC).isoformat()}"
    for known, arrived in early:
        if known == key:
            return datetime.fromisoformat(arrived), early
    if at <= now:
        return at, early
    return now, [*early, [key, now.isoformat()]][-KEEP:]


def wins(at: datetime, value: bool, old_at: datetime | None, old_value: bool | None) -> bool:
    """``value``: comes, or is available. At the same moment «no» wins, whatever arrives first, so
    nobody counts on a person who may not come."""
    return old_at is None or at > old_at or (at == old_at and bool(old_value) and not value)
