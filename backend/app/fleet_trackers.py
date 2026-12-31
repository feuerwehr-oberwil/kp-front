"""How many station vehicles find their GPS tracker – the number in ``GET /ready``.

A vehicle and its tracker are joined by what they are called (`vehicle_presence.fleet_vehicle_for`),
so a rename in Traccar or in the station config, or a tracker that was never shared with this app's
Traccar user, ends the vehicle's «vor Ort» without an error. A monitor outside compares the number
with what the station expects. Public, so a bare number: no names, no positions.
"""

from collections.abc import Callable

from sqlalchemy.ext.asyncio import AsyncSession

#: None: not known – no Traccar, no answer from it, or not read yet.
_matched: int | None = None


def matched() -> int | None:
    """The last reading. Never asks Traccar, so a health probe cannot wait for it."""
    return _matched


async def refresh(session: Callable[[], AsyncSession]) -> None:
    """Read the trackers once and keep the number. Raises when Traccar fails, and then it is not
    known; during the read the last number stands, so a monitor sees no gap."""
    global _matched
    try:
        _matched = await _count(session)
    except Exception:
        _matched = None
        raise


async def _count(session: Callable[[], AsyncSession]) -> int | None:
    from .credentials import load as load_credentials
    from .deployment_config import read_config
    from .traccar import fleet_positions, fleet_source
    from .vehicle_presence import fleet_vehicle_for

    async with session() as db:
        await load_credentials(db)
        fleet = (await read_config(db)).fleet.vehicles
    if fleet_source() is None:
        return None
    # outside the session: a slow Traccar must not hold a database connection
    found = {fleet_vehicle_for(p, fleet) for p in await fleet_positions()}
    return len(found - {None})
