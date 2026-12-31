"""`vehicles_with_tracker` in GET /ready: how many station vehicles find their tracker."""

from datetime import UTC, datetime

import pytest

from app import fleet_trackers, scheduler, traccar
from app.config import settings
from app.models import DeploymentConfig
from app.traccar import VehiclePosition


def _tracker(name: str) -> VehiclePosition:
    return VehiclePosition(
        device_id=1,
        device_name=name,
        unique_id=f"u-{name}",
        status="online",
        latitude=47.0,
        longitude=7.0,
        speed=0.0,
        course=0.0,
        last_update=datetime.now(UTC),
    )


@pytest.fixture
async def tick(db_session, monkeypatch):
    """A station with two vehicles; run the job with the given tracker names on the feed."""
    vehicles = [{"id": "wagen1", "label": "Wagen 1"}, {"id": "wagen2", "label": "Wagen 2"}]
    db_session.add(DeploymentConfig(id=1, config_json={"fleet": {"vehicles": vehicles}}))
    await db_session.commit()

    class _SessionCtx:
        async def __aenter__(self):
            return db_session

        async def __aexit__(self, *exc):
            return False

    monkeypatch.setattr(scheduler, "async_session_maker", _SessionCtx)
    monkeypatch.setattr(settings, "traccar_fake", True)
    monkeypatch.setattr(fleet_trackers, "_matched", None)

    async def run(*names: str) -> int | None:
        monkeypatch.setattr(traccar, "fake_positions", [_tracker(n) for n in names])
        await scheduler._fleet_trackers_tick()
        return fleet_trackers.matched()

    return run


async def test_a_renamed_tracker_lowers_the_number_in_ready(client, engine, tick, monkeypatch):
    import app.main as main_mod

    monkeypatch.setattr(main_mod, "engine", engine)
    assert await tick("WAGEN1", "Wagen 2", "Privat") == 2, "a tracker of no vehicle does not count"
    assert await tick("WAGEN1", "Wagen zwei", "Privat") == 1
    assert await tick() == 0, "Traccar answers, and shares no tracker"
    assert await tick("WAGEN1") == 1
    r = await client.get("/ready")
    assert r.status_code == 200 and r.json()["vehicles_with_tracker"] == 1


async def test_no_answer_from_traccar_is_not_known_rather_than_none_found(tick, monkeypatch):
    assert await tick("WAGEN1") == 1

    async def _down():
        raise RuntimeError("Traccar down")

    monkeypatch.setattr(traccar, "fleet_positions", _down)
    assert await tick("WAGEN1") is None
