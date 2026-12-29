"""Which alarm group an officer would call next. A hint only: nothing is alarmed by it.

The station chooses the rule (``crew.nextGroup``, docs/crew.md). Without one there is no hint.
"""

from collections.abc import Collection, Mapping
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from ..schemas import WEEKDAYS, NextByAvailable, NextByOrder, NextGroupWindow

TZ = ZoneInfo("Europe/Zurich")


def _open(window: NextGroupWindow, now: datetime) -> bool:
    """``from`` belongs to the window, ``to`` does not. One that ends before it starts runs past
    midnight and belongs to the day it starts on."""
    local = now.astimezone(TZ)
    clock, start, end = local.time(), time.fromisoformat(window.from_), time.fromisoformat(window.to)
    if start < end:
        return start <= clock < end and WEEKDAYS[local.weekday()] in window.days
    if clock >= start:
        return WEEKDAYS[local.weekday()] in window.days
    return clock < end and WEEKDAYS[(local - timedelta(days=1)).weekday()] in window.days


def next_group(
    rule: NextByOrder | NextByAvailable | None,
    available: Mapping[str, int],
    alarmed: Collection[str],
    now: datetime,
) -> str | None:
    """``available``: how many people of each alarm group are available, in the station's order. A key
    of the rule that is not in it is skipped: the station has no such group any more."""
    if rule is None:
        return None
    left = {key: n for key, n in available.items() if key not in alarmed}
    if isinstance(rule, NextByAvailable):
        best = max(left, key=left.__getitem__, default=None)
        return best if best is not None and left[best] else None
    if rule.everybody in alarmed:
        return None
    for window in rule.windows:
        if window.key in left and _open(window, now):
            return window.key
    last = max((i for i, key in enumerate(rule.order) if key in alarmed), default=-1)
    around = rule.order[last + 1 :] + rule.order[: last + 1]
    return next((key for key in around if key in left), rule.everybody if rule.everybody in left else None)
