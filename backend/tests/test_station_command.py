"""``station pull | diff | push | undo`` (app/station) against the real API.

The promise under test: a push sends only what the folder changed, never overwrites what somebody
changed on the station meanwhile, and can be taken back."""

import argparse
import io
import json

import pytest

from app.station import (
    StationError,
    _geojson_problem,
    _key_command,
    check_folder,
    diff,
    local_files,
    pull,
    push,
    status,
    undo,
)
from app.station_file import mask_webhook

pytestmark = pytest.mark.asyncio

BASE = "http://test"
STATION = {
    "identity": {"appName": "Feuerwehr Musterdorf"},
    "doctrine": {"contactIntervalMin": 5, "alarmBar": 100},
    "report": {"partnerOrgs": ["Polizei"]},
    "referenceLayers": [{"id": "h", "kind": "geojson", "geojson": "/api/reference/geo:hydrant", "label": "Hydranten"}],
    "setup": {"acknowledged": ["fleet"]},
}
PIXEL = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082"
)


def _geojson(lng: float = 7.5) -> bytes:
    point = {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [lng, 47.5]}}
    return json.dumps({"type": "FeatureCollection", "features": [point]}).encode()


def _checklist(title: str, name: str = "fu") -> bytes:
    phases = [{"id": "a", "title": "A", "items": [{"id": "1", "text": "Funk"}]}]
    return json.dumps({"id": name, "kind": "action", "title": title, "phases": phases}).encode()


async def _put(client, dataset: str, data: bytes, kind: str = "application/json") -> None:
    r = await client.put(f"/api/reference/{dataset}", files={"file": ("f", data, kind)})
    assert r.status_code == 200, r.text


@pytest.fixture
async def folder(client, admin_login, put_config, tmp_path):
    """A pulled folder of a small station: settings, a layer, a checklist, a logo, an object."""
    await admin_login(client)
    await _put(client, "geo:hydrant", _geojson())
    await _put(client, "checklists:fu", _checklist("FU"))
    r = await put_config(client, STATION)
    assert r.status_code == 200, r.text
    r = await client.post("/api/branding/logo", files={"file": ("logo.png", PIXEL, "image/png")})
    assert r.status_code == 200, r.text
    r = await client.post("/api/objects", json={"name": "Schulhaus", "lat": 47.5, "lng": 7.5})
    assert r.status_code == 201, r.text
    await pull(client, tmp_path, BASE)
    return tmp_path


def _edit(folder, old: str, new: str, file: str = "station.yaml") -> None:
    text = (folder / file).read_text(encoding="utf-8")
    assert old in text, text
    (folder / file).write_text(text.replace(old, new, 1), encoding="utf-8")


async def _config(client) -> dict:
    return (await client.get("/api/config")).json()


async def _change(client, put_config, section: str, **values) -> None:
    config = await _config(client)
    r = await put_config(client, {**config, section: {**config[section], **values}})
    assert r.status_code == 200, r.text


async def test_a_pull_then_a_diff_reports_nothing(client, folder):
    assert set(local_files(folder)) == {"geo:hydrant", "checklists:fu", "branding:logo"}
    plan, problems = await diff(client, folder)
    assert (plan.as_json(), problems) == (
        {"settings": [], "objects": [], "upload": [], "remove": [], "conflicts": [], "emptied": []},
        [],
    )


async def test_a_push_sends_only_the_change_and_keeps_the_rest(client, folder, put_config):
    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    # meanwhile, somebody in the Verwaltung
    await _change(client, put_config, "report", partnerOrgs=["Polizei", "Rega"])

    plan = await push(client, folder, BASE)

    assert plan.settings == ["doctrine.contactIntervalMin: 5 → 4"]
    config = await _config(client)
    assert config["doctrine"]["contactIntervalMin"] == 4
    assert config["report"]["partnerOrgs"] == ["Polizei", "Rega"]
    assert config["identity"]["assets"]["logo"].startswith("/api/branding/file/")
    assert config["setup"]["acknowledged"] == ["fleet"]
    assert "Rega" in (folder / "station.yaml").read_text(encoding="utf-8")


async def test_a_setting_changed_on_both_sides_stops_the_push(client, folder, put_config):
    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    _edit(folder, "Feuerwehr Musterdorf", "Feuerwehr Neudorf")
    await _change(client, put_config, "doctrine", contactIntervalMin=7)

    with pytest.raises(StationError, match=r"doctrine\.contactIntervalMin"):
        await push(client, folder, BASE)
    assert (await _config(client))["identity"]["appName"] == "Feuerwehr Musterdorf"  # not half of it

    await push(client, folder, BASE, mine=True)
    config = await _config(client)
    assert (config["doctrine"]["contactIntervalMin"], config["identity"]["appName"]) == (4, "Feuerwehr Neudorf")


async def test_a_pull_keeps_changes_that_were_not_pushed(client, folder, put_config):
    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    (folder / "checklists/fu.json").write_bytes(_checklist("FU neu"))
    await _change(client, put_config, "doctrine", alarmBar=90)
    await _put(client, "geo:hydrant", _geojson(7.6))

    await pull(client, folder, BASE)

    plan, _ = await diff(client, folder)
    assert plan.settings == ["doctrine.contactIntervalMin: 5 → 4"]
    assert plan.upload == {"checklists:fu": "checklists/fu.json"}
    assert "alarmBar: 90" in (folder / "station.yaml").read_text(encoding="utf-8")
    assert (folder / "layers/hydrant.geojson").read_bytes() == _geojson(7.6)


async def test_a_file_changed_on_both_sides_stops_the_push_and_the_pull(client, folder):
    (folder / "checklists/fu.json").write_bytes(_checklist("hier"))
    await _put(client, "checklists:fu", _checklist("dort"))
    for run in (push(client, folder, BASE), pull(client, folder, BASE)):
        with pytest.raises(StationError, match=r"checklists/fu\.json: also changed"):
            await run
    await pull(client, folder, BASE, theirs=True)
    assert (folder / "checklists/fu.json").read_bytes() == _checklist("dort")


async def test_new_files_arrive_before_the_setting_that_names_them(client, folder):
    (folder / "layers/schieber.geojson").write_bytes(_geojson())
    _edit(
        folder,
        "referenceLayers:\n",
        "referenceLayers:\n  - {id: s, kind: geojson, geojson: layers/schieber.geojson, label: Schieber}\n",
    )
    await push(client, folder, BASE)
    assert (await client.get("/api/reference/geo:schieber")).status_code == 200
    listed = {d["id"]: d["title"] for d in (await client.get("/api/reference")).json()}
    assert listed["geo:schieber"] == "Schieber"
    assert len((await _config(client))["referenceLayers"]) == 2


@pytest.mark.parametrize(
    ("file", "data", "names"),
    [
        ("layers/hydrant.geojson", _geojson(2611000.0), "LV95"),
        ("checklists/fu.json", _checklist("FU", name="el"), "its id is «el»"),
        ("checklists/fu.json", b"{", "not valid JSON"),
    ],
)
async def test_a_bad_file_stops_the_push_before_anything_is_sent(client, folder, file, data, names):
    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    (folder / file).write_bytes(data)
    with pytest.raises(StationError, match=names):
        await push(client, folder, BASE)
    assert (await _config(client))["doctrine"]["contactIntervalMin"] == 5


async def test_a_name_the_station_does_not_know_is_reported(folder):
    (folder / "layers/hydranten.kml").write_text("x")
    with pytest.raises(StationError, match=r"hydranten\.kml"):
        local_files(folder)


async def test_deleting_needs_a_word(client, folder):
    (folder / "checklists/fu.json").unlink()
    with pytest.raises(StationError, match="--remove"):
        await push(client, folder, BASE)
    await push(client, folder, BASE, remove=True)
    assert (await client.get("/api/reference/checklists:fu")).status_code == 404


async def test_emptying_a_setting_needs_a_word(client, folder):
    _edit(folder, "partnerOrgs: [Polizei]", "partnerOrgs: []")
    with pytest.raises(StationError, match=r"report\.partnerOrgs"):
        await push(client, folder, BASE)
    await push(client, folder, BASE, allow_empty=True)
    assert (await _config(client))["report"]["partnerOrgs"] == []


async def test_undo_takes_the_push_back_and_leaves_later_changes(client, folder, put_config):
    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    (folder / "checklists/fu.json").write_bytes(_checklist("neu"))
    (folder / "checklists/el.json").write_bytes(_checklist("EL", name="el"))
    (folder / "layers/hydrant.geojson").write_bytes(_geojson(7.7))
    await push(client, folder, BASE)
    await _change(client, put_config, "doctrine", alarmBar=90)
    await _put(client, "geo:hydrant", _geojson(7.8))

    left = await undo(client, folder, BASE)

    assert left == ["layers/hydrant.geojson: changed on the station since"]
    doctrine = (await _config(client))["doctrine"]
    assert (doctrine["contactIntervalMin"], doctrine["alarmBar"]) == (5, 90)
    assert (await client.get("/api/reference/checklists:fu")).json()["title"] == "FU"
    assert (await client.get("/api/reference/checklists:el")).status_code == 404
    with pytest.raises(StationError, match="no push"):
        await undo(client, folder, BASE)


async def test_objects_are_edited_in_one_file(client, folder):
    _edit(folder, "name: Schulhaus", "name: Schulhaus Dorf", file="objects.yaml")
    plan = await push(client, folder, BASE)
    assert [o["name"] for o in plan.objects.values()] == ["Schulhaus Dorf"]
    [stored] = (await client.get("/api/objects")).json()
    assert (stored["name"], stored["lat"]) == ("Schulhaus Dorf", 47.5)


async def test_what_a_connection_delivers_is_not_in_the_folder(client, folder, db_session):
    from app.models import ReferenceDataset

    row = await db_session.get(ReferenceDataset, "checklists:fu")
    row.source_type = "sharepoint"
    await db_session.commit()
    result = await pull(client, folder, BASE)
    assert result["delivered"] == {"sharepoint": 1}
    assert not (folder / "checklists/fu.json").exists()
    assert "1 files come from sharepoint" in (folder / "station.yaml").read_text(encoding="utf-8")


async def test_a_first_push_fills_an_empty_station_and_stops_at_a_used_one(
    client, folder, tmp_path_factory, put_config
):
    fresh = tmp_path_factory.mktemp("fresh")
    (fresh / "station.yaml").write_text("identity:\n  appName: Feuerwehr Neudorf\n", encoding="utf-8")
    with pytest.raises(StationError, match=r"identity\.appName"):
        await push(client, fresh, BASE)
    r = await put_config(client, {"referenceLayers": []}, force=True)
    assert r.status_code == 200, r.text
    await push(client, fresh, BASE)
    assert (await _config(client))["identity"]["appName"] == "Feuerwehr Neudorf"


async def test_status_names_the_open_steps(client, folder):
    found = await status(client)
    assert "fleet" not in found["open"]
    assert "users" in found["open"]


async def test_a_key_is_set_from_stdin_and_never_comes_back(client, admin_login, monkeypatch):
    await admin_login(client)
    monkeypatch.setattr("sys.stdin", io.StringIO("geheim-123\n"))
    args = argparse.Namespace(action="set", name="stt_api_key")
    assert await _key_command(client, args) == {"stt_api_key": "stored"}
    listed = await _key_command(client, argparse.Namespace(action="list", name=None))
    assert listed["stt_api_key"] == "stored"
    assert "geheim" not in json.dumps(listed)


HOOK = "https://status.example.ch/api/hook?secret=sehr-geheim-123"


async def test_a_webhook_secret_never_reaches_the_folder_and_survives_a_push(client, folder, put_config):
    await _change(client, put_config, "alarms", webhooks=[HOOK])
    await pull(client, folder, BASE)
    for file in folder.rglob("*"):
        assert not file.is_file() or b"sehr-geheim" not in file.read_bytes(), file
    assert "https://status.example.ch/…#" in (folder / "station.yaml").read_text(encoding="utf-8")
    assert (await diff(client, folder))[0].empty

    _edit(folder, "contactIntervalMin: 5", "contactIntervalMin: 4")
    await push(client, folder, BASE)
    assert (await _config(client))["alarms"]["webhooks"] == [HOOK]
    assert "sehr-geheim" not in (await client.get("/api/admin/changes")).text


async def test_a_new_webhook_is_written_in_full_and_an_undo_brings_a_removed_one_back(client, folder, put_config):
    await _change(client, put_config, "alarms", webhooks=[HOOK])
    await pull(client, folder, BASE)
    text = (folder / "station.yaml").read_text(encoding="utf-8")
    line = next(x for x in text.split("\n") if "status.example.ch/…#" in x)
    _edit(
        folder,
        line,
        line.split("webhooks:")[0] + "webhooks: ['https://neu.example.ch/h?token=x']"
        if "webhooks:" in line
        else "    - https://neu.example.ch/h?token=x",
    )
    await push(client, folder, BASE)
    assert (await _config(client))["alarms"]["webhooks"] == ["https://neu.example.ch/h?token=x"]
    assert "token=x" not in (folder / "station.yaml").read_text(encoding="utf-8")
    await undo(client, folder, BASE)
    assert (await _config(client))["alarms"]["webhooks"] == [HOOK]


async def test_a_pull_keeps_a_new_webhook_that_was_not_pushed(client, folder):
    _edit(folder, "  # webhooks: []", f"  webhooks: ['{HOOK}']\n  # webhooks: []")
    await pull(client, folder, BASE)
    await push(client, folder, BASE)
    assert (await _config(client))["alarms"]["webhooks"] == [HOOK]


async def test_a_folder_from_before_the_masking_is_no_change(client, folder, put_config):
    await _change(client, put_config, "alarms", webhooks=[HOOK])
    await pull(client, folder, BASE)
    file = folder / "station.yaml"
    file.write_text(file.read_text(encoding="utf-8").replace(mask_webhook(HOOK), HOOK), encoding="utf-8")
    assert (await diff(client, folder))[0].empty

    await _change(client, put_config, "alarms", webhooks=["https://neu.example.ch/h"])
    assert (await diff(client, folder))[0].empty


@pytest.mark.parametrize(
    "features",
    [7, ["x"], [{"geometry": "x"}], [{"geometry": {"type": "Point", "coordinates": ["7.5", 47.5]}}]],
)
async def test_a_broken_layer_is_a_problem_and_no_crash(features):
    assert _geojson_problem({"type": "FeatureCollection", "features": features})


async def test_a_masked_webhook_of_another_station_stops_the_push(client, folder):
    _edit(folder, "  # webhooks: []", "  webhooks: ['https://fremd.example.ch/…#0a1b2c3d']\n  # webhooks: []")
    with pytest.raises(StationError, match="whole address"):
        await push(client, folder, BASE)


async def test_an_old_plan_in_the_folder_never_replaces_what_sharepoint_delivers(client, folder, db_session):
    from app.models import ReferenceDataset

    [stored] = (await client.get("/api/objects")).json()
    pdf = {"file": ("m.pdf", b"%PDF-1.4 neu", "application/pdf")}
    r = await client.put(f"/api/objects/{stored['id']}/plans/modul1", files=pdf)
    assert r.status_code == 200, r.text
    row = await db_session.get(ReferenceDataset, r.json()["id"])
    row.source_type = "sharepoint"
    await db_session.commit()
    await pull(client, folder, BASE)

    for module in ("modul1", "modul9"):  # the delivered one, and one SharePoint does not have
        old = folder / f"plans/{stored['id']}/{module}.pdf"
        old.parent.mkdir(parents=True, exist_ok=True)
        old.write_bytes(b"%PDF-1.4 alt")
    with pytest.raises(StationError) as stopped:
        await push(client, folder, BASE)
    assert "modul1.pdf: sharepoint delivers this file" in str(stopped.value)
    assert "modul9.pdf: its object is not in objects.yaml" in str(stopped.value)
    assert (await client.get(f"/api/reference/{row.id}")).content == b"%PDF-1.4 neu"


async def test_the_folder_can_be_checked_without_a_station(folder):
    assert check_folder(folder) == []
    (folder / "layers/hydrant.geojson").unlink()
    (folder / "checklists/fu.json").write_bytes(_checklist("FU", name="el"))
    assert check_folder(folder) == [
        "checklists/fu.json: its id is «el», the file name says «fu»",
        "station.yaml: a layer needs layers/hydrant.geojson, which is not there",
    ]
    _edit(folder, "contactIntervalMin: 5", "contactInterval: 5")
    assert check_folder(folder) == ["station.yaml:", "  doctrine.contactInterval: unknown setting"]
