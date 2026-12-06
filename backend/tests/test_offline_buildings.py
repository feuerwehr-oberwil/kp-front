"""Two public Aesch GWR buildings and the BFE plant on one roof, retrieved 2026-12-06."""

import csv
import io
import json
import zipfile
from pathlib import Path

import pytest

from app import offline_buildings, storage
from app.building_facts import decode_gwr
from app.models import DeploymentConfig
from app.offline_buildings import build, buildings


@pytest.fixture
def archive(tmp_path):
    data = json.loads((Path(__file__).parent / "fixtures" / "gwr_bulk.json").read_text())
    for name, delimiter, tables in (
        ("bl", "\t", ("gebaeude_batiment_edificio", "eingang_entree_entrata", "wohnung_logement_abitazione")),
        ("plants", ",", ("SubCategoryCatalogue", "ElectricityProductionPlant")),
    ):
        with zipfile.ZipFile(tmp_path / f"{name}.zip", "w") as z:
            for table in tables:
                stream = io.StringIO()
                writer = csv.DictWriter(stream, data[table][0].keys(), delimiter=delimiter)
                writer.writeheader()
                writer.writerows(data[table])
                z.writestr(table + ".csv", stream.getvalue())
    return tmp_path, data["identify"]


def test_bulk_matches_identify_and_joins_pv(archive):
    folder, identify = archive
    result = build(folder, {"bl"}, {"2761"}, None)
    assert set(result["rows"]) == {"390001", "390002"}
    for attrs in identify:
        expected = decode_gwr(attrs)
        row = result["rows"][expected.pop("egid")]
        # geo.admin published the previous day's snapshot; compare facts, including heating dates.
        assert str(expected.pop("stand")) == "2026-12-04"
        assert str(row["gwr"].pop("stand")) == "2026-12-05"
        assert row["gwr"] == expected
    assert result["rows"]["390001"]["plants"][0]["power_kw"] == 10.24
    assert result["rows"]["390001"]["plants"][0]["kind"] == "pv"
    assert result["rows"]["390002"]["plants"] == []


def test_area_filters(archive):
    folder, _ = archive
    path = folder / "bl.zip"
    assert buildings(path, {"9999"}, None) == {}
    lat, lng, *_ = buildings(path, {"2761"}, None)["390001"]["entrances"][0]
    assert set(buildings(path, set(), (lat - 0.00001, lng - 0.00001, lat + 0.00001, lng + 0.00001))) == {"390001"}


async def test_weekly_job_and_download(archive, db_session, session_factory, monkeypatch, client, viewer):
    folder, _ = archive
    with zipfile.ZipFile(folder / "addresses.zip", "w") as z:
        z.writestr(
            "addresses.csv",
            "ADR_STATUS;COM_FOSNR;COM_CANTON;ADR_EASTING;ADR_NORTHING;ZIP_LABEL;STN_LABEL;ADR_NUMBER\nreal;2761;BL;2612545;1259160;4147 Aesch;Im Aeschfeld;1\n",
        )
    db_session.add(DeploymentConfig(id=1, config_json={"map": {"serviceArea": {"municipalities": [2761]}}}))
    await db_session.commit()
    monkeypatch.setattr(storage, "_ROOT", str(folder / "storage"))
    monkeypatch.setattr(offline_buildings, "async_session_maker", session_factory)
    await offline_buildings.run(folder)
    await offline_buildings.run(folder / "missing")
    url = "/api/reference/gwr"
    assert (await client.get(url)).status_code == 401
    assert (await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})).status_code == 200
    response = await client.get(url)
    assert set(response.json()["rows"]) == {"390001", "390002"}
    assert (await client.get(url, headers={"If-None-Match": response.headers["ETag"]})).status_code == 304
    await db_session.merge(DeploymentConfig(id=1, config_json={"map": {"buildingRegister": False}}))
    await db_session.commit()
    assert (await client.get(url)).status_code == 404
