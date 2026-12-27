"""``station.yaml`` (app/station_file): it round-trips, explains every setting, and names a mistake."""

import json
import pathlib

import pytest

from app.schemas import DeploymentConfigIn
from app.station_file import CHAPTERS, HIDDEN, StationFileError, changes, comparable, merge, parse, render

DEMO = pathlib.Path(__file__).resolve().parents[2] / "examples" / "demo-data" / "config.json"


def _document(**sections) -> dict:
    return DeploymentConfigIn.model_validate(sections).model_dump(mode="json")


def test_every_section_stands_in_exactly_one_chapter():
    placed = [section for _, sections in CHAPTERS for section in sections]
    assert sorted([*placed, *HIDDEN]) == sorted(DeploymentConfigIn.model_fields)


def test_an_empty_station_reads_back_as_an_empty_station():
    assert parse(render({})) == comparable(_document())


@pytest.mark.skipif(not DEMO.exists(), reason="examples/ is not in the image")
def test_a_full_station_reads_back_unchanged():
    document = _document(**json.loads(DEMO.read_text(encoding="utf-8")))
    document["referenceLayers"] = [
        {"id": "h", "kind": "geojson", "geojson": "/api/reference/geo:hydrant", "label": "Nein: «#1»"}
    ]
    document["alarmKeywords"] = {
        "schema_version": 1,
        "keyword_to_category": {"pairs": [["BRAND", "brandbekaempfung"]]},
        "fallback_category": "diverse_einsaetze",
    }
    document = DeploymentConfigIn.model_validate(document).model_dump(mode="json")
    text = render(document)
    assert "geojson: layers/hydrant.geojson" in text
    assert parse(text) == comparable(document)


def test_an_unset_value_shows_what_the_app_uses_instead():
    text = render(_document(doctrine={"contactIntervalMin": 4}))
    assert "\n  contactIntervalMin: 4 " in text
    assert "\n  # contactGraceSec: 60 " in text


@pytest.mark.parametrize(
    ("text", "names"),
    [
        ("doctrin:\n  alarmBar: 90\n", "doctrin: unknown setting"),
        ("fleet:\n  vehicles:\n    - {id: tlf, label: TLF, colour: red}\n", "fleet.vehicles[1].colour"),
        ("doctrine:\n  alarmBar: 90\n  alarmBar: 80\n", "line 3: 'alarmBar' is there twice"),
        ("doctrine:\n  contactIntervalMin: viel\n", "doctrine.contactIntervalMin"),
        ("identity:\n  assets: {logo: /x.png}\n", "branding/"),
        ("setup:\n  acknowledged: [fleet]\n", "setup"),
        ("a: [1\n", "not valid YAML"),
    ],
)
def test_a_mistake_is_named(text, names):
    with pytest.raises(StationFileError, match=r"\S") as error:
        parse(text)
    assert names in str(error.value)


def test_a_date_stays_text():
    assert parse("identity:\n  demoNote: 2026-12-27\n")["identity"]["demoNote"] == "2026-12-27"


def test_the_merge_keeps_what_only_the_station_changed():
    base = {"doctrine": {"alarmBar": 100, "contactIntervalMin": 5}, "report": {"partnerOrgs": ["Polizei"]}}
    ours = {"doctrine": {"alarmBar": 100, "contactIntervalMin": 4}, "report": {"partnerOrgs": ["Polizei"]}}
    live = {"doctrine": {"alarmBar": 90, "contactIntervalMin": 5}, "report": {"partnerOrgs": ["Polizei", "Rega"]}}
    merged, conflicts = merge(base, ours, live)
    assert conflicts == []
    assert merged == {"doctrine": {"alarmBar": 90, "contactIntervalMin": 4}, "report": live["report"]}


def test_the_merge_names_a_setting_both_sides_changed():
    merged, conflicts = merge({"d": {"a": 1}}, {"d": {"a": 2}}, {"d": {"a": 3}})
    assert conflicts == ["d.a"]
    assert merged == {"d": {"a": 3}}
    # the same change on both sides is no conflict
    assert merge({"d": {"a": 1}}, {"d": {"a": 2}}, {"d": {"a": 2}}) == ({"d": {"a": 2}}, [])


def test_a_list_entry_reads_as_its_german_name_or_as_the_word():
    category = {"id": "pv", "label": {"en": "Photovoltaics", "de": "Photovoltaik"}}
    assert changes({"c": []}, {"c": [category]}) == ["c: + «Photovoltaik»"]
    assert changes({"o": ["Rega"]}, {"o": ["Polizei"]}) == ["o: + «Polizei»", "o: − «Rega»"]


def test_a_change_in_a_list_names_the_entry():
    old = {"fleet": {"vehicles": [{"id": "tlf", "label": "TLF"}, {"id": "mtf", "label": "MTF"}]}}
    new = {"fleet": {"vehicles": [{"id": "tlf", "label": "TLF 1"}, {"id": "adl", "label": "ADL"}]}}
    assert changes(old, new) == [
        "fleet.vehicles: + «ADL»",
        "fleet.vehicles: − «MTF»",
        "fleet.vehicles: «TLF 1» changed",
    ]
