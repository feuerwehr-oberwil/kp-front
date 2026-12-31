"""How many station vehicles find their GPS tracker by name – the number in ``GET /ready``.

A vehicle and its tracker are joined by name alone (`vehicle_presence.fleet_vehicle_for`), so a
rename in Traccar or in the station config, or a tracker that was never shared with this app's
Traccar user, takes the vehicle off the map without an error. A monitor outside compares the number
with what the station expects. Public, so a bare number: no names, no positions.
"""

from sqlalchemy.ext.asyncio import AsyncSession

#: None: not known – no Traccar, no answer from it, or not read yet.
_matched: int | None = None


def matched() -> int | None:
    """The last reading. Never asks Traccar, so a health probe cannot wait for it."""
    return _matched


async def refresh(db: AsyncSession) -> None:
    """Read the trackers once and count the vehicles that have one. Raises when Traccar fails."""
    global _matched
    from .credentials import load as load_credentials
    from .deployment_config import read_config
    from .traccar import fleet_positions, fleet_source
    from .vehicle_presence import fleet_vehicle_for

    _matched = None
    await load_credentials(db)
    fleet = (await read_config(db)).fleet.vehicles
    if fleet_source() is None or not fleet:
        return
    found = {fleet_vehicle_for(p, fleet) for p in await fleet_positions()}
    _matched = len(found - {None})
