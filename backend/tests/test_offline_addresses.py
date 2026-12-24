"""Station register selection, refresh cadence and authenticated conditional downloads."""

import zipfile

import httpx
import pytest

from app import offline_addresses as register
from app import storage
from app.geo_util import haversine_m
from app.models import DeploymentConfig, ObjectSite


@pytest.mark.parametrize(
    ("east", "north", "lat", "lng"),
    [
        # Independent swisstopo REFRAME LV95-to-WGS84 results, height 0.
        (2600000, 1200000, 46.95108277, 7.43863242),
        (2610000, 1267000, 47.55364132, 7.57147403),
        (2700000, 1100000, 46.04413024, 8.73049699),
    ],
)
def test_coordinates(east, north, lat, lng):
    assert haversine_m(lat, lng, *register.address_coordinates(east, north)) < 1


@pytest.fixture
def archive(tmp_path):
    path = tmp_path / "register.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(
            "register.csv",
            "\ufeffSTN_LABEL;ADR_NUMBER;ZIP_LABEL;COM_FOSNR;COM_CANTON;ADR_STATUS;ADR_EASTING;ADR_NORTHING\n"
            "Birkenweg;12a;3000 Dorf;12;BE;real;2600000;1200000\n"
            "Talstrasse;90;4000 Stadt;13;BS;real;2610000;1267000\n",
        )
    return path


async def test_station_extent(db_session, archive):
    db_session.add(ObjectSite(name="Station", lat=46.951, lng=7.439))
    await db_session.commit()
    municipalities, box = await register.area(db_session)
    rows, cantons = register.read_register(archive, municipalities, box)
    assert [r[0] for r in rows] == ["Birkenweg"]
    assert cantons == {"be"}


async def test_refresh_and_conditional_download(client, viewer, db_session, tmp_path, monkeypatch, archive):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    await db_session.merge(DeploymentConfig(id=1, config_json={"map": {"serviceArea": {"municipalities": [13]}}}))
    await db_session.commit()
    await register.refresh(db_session, archive)
    # A second scheduler tick within the week must never open this file.
    await register.refresh(db_session, tmp_path / "absent.zip")
    url = "/api/reference/addresses"
    assert (await client.get(url)).status_code == 401
    assert (await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})).status_code == 200
    response = await client.get(url)
    assert [r[:4] for r in response.json()["rows"]] == [["Talstrasse", "90", "4000", "Stadt"]]
    conditional = await client.get(url, headers={"If-None-Match": response.headers["ETag"]})
    assert conditional.status_code == 304
    assert conditional.content == b""


async def test_a_changed_station_area_refreshes_within_the_week(db_session, tmp_path, monkeypatch, archive):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    config = await db_session.merge(
        DeploymentConfig(id=1, config_json={"map": {"serviceArea": {"municipalities": [13]}}})
    )
    await db_session.commit()
    await register.refresh(db_session, archive)
    config.config_json = {"map": {"serviceArea": {"municipalities": [12]}}}
    await db_session.commit()
    await register.refresh(db_session, archive)
    row = await db_session.get(register.ReferenceDataset, register.ID)
    assert b"Birkenweg" in storage.get_bytes(row.storage_key)
    assert row.source_note.startswith("be#")


@pytest.mark.parametrize(
    ("limit", "value"), [("MAX_ROWS", 0), ("MAX_CSV_BYTES", 1), ("MAX_DOWNLOAD_BYTES", 1), (None, None)]
)
async def test_failed_refresh_preserves_published_blob(db_session, tmp_path, monkeypatch, archive, limit, value):
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path))
    config = DeploymentConfig(id=1, config_json={"map": {"serviceArea": {"municipalities": [13]}}})
    config = await db_session.merge(config)
    await db_session.commit()
    await register.refresh(db_session, archive)
    row = await db_session.get(register.ReferenceDataset, register.ID)
    key, version = row.storage_key, row.current_version
    original = storage.get_bytes(key)
    if limit:
        monkeypatch.setattr(register, limit, value)
    else:
        config.config_json = {"map": {"serviceArea": {"municipalities": [99]}}}
        await db_session.commit()
    with pytest.raises(ValueError):
        await register.refresh(db_session, archive, force=True)
    await db_session.refresh(row)
    assert (row.storage_key, row.current_version, storage.get_bytes(row.storage_key)) == (key, version, original)


@pytest.mark.parametrize("target", ["http://data.geo.admin.ch/register.zip", "https://other.invalid/register.zip"])
def test_download_checks_redirect_before_request(tmp_path, monkeypatch, target):
    seen = []

    def respond(request):
        seen.append(str(request.url))
        return httpx.Response(302, headers={"Location": target})

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        monkeypatch.setattr(httpx, "stream", client.stream)
        with pytest.raises(ValueError, match="origin"):
            register.download(tmp_path / "download.zip")
    assert seen == [register.URL]


def test_download_stops_at_byte_limit(tmp_path, monkeypatch):
    def respond(request):
        if str(request.url) == register.URL:
            return httpx.Response(302, headers={"Location": "/register.zip"})
        return httpx.Response(200, stream=httpx.ByteStream(b"oversize"))

    path = tmp_path / "download.zip"
    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        monkeypatch.setattr(httpx, "stream", client.stream)
        monkeypatch.setattr(register, "MAX_DOWNLOAD_BYTES", 3)
        with pytest.raises(ValueError, match="size limit"):
            register.download(path)
    assert list(tmp_path.iterdir()) == []  # the failed download also removed its private temporary file
