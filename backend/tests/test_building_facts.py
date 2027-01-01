"""The Gebäude card (`app/building_facts.py`, `app/api/building.py`) — KP Front card F5.

Decoding is checked against the register's own answer for a real building (Hauptstrasse 10,
Oberwil, EGID 408319, fetched 08.10.2026); the HTTP half runs against an httpx MockTransport —
same technique as tests/test_geo_clients.py — so no test ever leaves the machine.
"""

import asyncio
import inspect
import math
import uuid
from datetime import UTC, date, datetime

import httpx
import pytest

from app import building_facts as bf
from app.models import DeploymentConfig, Incident, ObjectSite, ObjectVisit

PIN = "135790"

#: The GWR attributes of Hauptstrasse 10, Oberwil, trimmed to what the card reads.
GWR_ATTRS = {
    "egid": "408319",
    "strname_deinr": "Hauptstrasse 10",
    "plz_plz6": "4104/410400",
    "ggdename": "Oberwil (BL)",
    "gexpdat": "07.10.2026",
    "gstat": 1004,
    "gbauj": 1926,
    "gbaup": 8012,
    "gastw": 2,
    "ganzwhg": 2,
    "gschutzr": 0,
    "gwaerzh1": 7430,
    "genh1": 7520,
    "gwaerdath1": "29.06.2022",
    "gwaerzh2": 7400,
    "genh2": 7500,
    "genw1": 7520,
    "genw2": 7500,
}
HOME = (47.515297, 7.557682)  # the register's own point for that building

PLANT_ATTRS = {
    "address": "Hauptstrasse 10, 4104 Oberwil BL",
    "egid": 408319,
    "beginning_of_operation": "30.09.2024",
    "total_power": "35.64 kW",
    "sub_category_de": "Photovoltaik",
    "sub_category_fr": "Photovoltaïque",
    "sub_category_en": "Photovoltaic",
    "plant_type_de": "Angebaut",
}


def _feature(attrs: dict, lng: float, lat: float) -> dict:
    return {"geometry": {"type": "Point", "coordinates": [lng, lat]}, "properties": attrs}


@pytest.fixture(autouse=True)
def _fresh_cache():
    bf.clear_cache()
    yield
    bf.clear_cache()


@pytest.fixture
def registers(monkeypatch):
    """Answer GWR identify and BFE find from the given handlers; counts the calls."""
    calls = {"identify": 0, "find": 0}
    orig_init = httpx.AsyncClient.__init__  # the real one, even when a test installs twice

    def install(identify=None, find=None):
        calls.update(identify=0, find=0)

        async def handler(request: httpx.Request) -> httpx.Response:
            answer = None
            if request.url.path.endswith("/identify"):
                calls["identify"] += 1
                answer = identify(request) if identify else httpx.Response(200, json={"results": []})
            elif request.url.path.endswith("/find"):
                calls["find"] += 1
                answer = find(request) if find else httpx.Response(200, json={"results": []})
            else:
                return httpx.Response(404)
            return await answer if inspect.isawaitable(answer) else answer

        transport = httpx.MockTransport(handler)

        def patched_init(self, *args, **kwargs):
            kwargs["transport"] = transport
            orig_init(self, *args, **kwargs)

        monkeypatch.setattr(httpx.AsyncClient, "__init__", patched_init)
        return calls

    return install


def _gwr_ok(request: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"results": [_feature(GWR_ATTRS, HOME[1], HOME[0])]})


def _pv_ok(request: httpx.Request) -> httpx.Response:
    assert request.url.params["searchText"] == "408319"
    assert request.url.params["layer"] == bf.PV_LAYER
    return httpx.Response(200, json={"results": [{"attributes": PLANT_ATTRS}]})


def _down(request: httpx.Request) -> httpx.Response:
    return httpx.Response(503, text="down")


# --- decoding --------------------------------------------------------------------------------


def test_energy_codes_decode_to_keys():
    assert bf.energy_key(7520) == "gas"
    assert bf.energy_key("7530") == "oil"
    assert bf.energy_key(7543) == "wood"
    assert bf.energy_key(7581) == "district"
    assert bf.energy_key(7511) == "geothermal"
    # «keine» and a missing code are nothing — never a chip
    assert bf.energy_key(7500) is None
    assert bf.energy_key(None) is None
    # a code newer than our table is still SOMETHING
    assert bf.energy_key(7577) == "other"


def test_period_labels():
    assert bf.period_label(8012) == "1919–1945"
    assert bf.period_label(8011) == "≤1918"
    assert bf.period_label(8023) == "≥2016"
    assert bf.period_label(None) is None
    assert bf.period_label(1234) is None


def test_decode_gwr_reads_what_a_crew_acts_on():
    facts = bf.decode_gwr(GWR_ATTRS)
    assert facts == {
        "egid": "408319",
        "stand": date(2026, 10, 7),
        "floors": 2,
        "flats": 2,
        "year": 1926,
        "period": None,  # the exact year wins
        "heating": ["gas"],  # the second generator is «kein», so it says nothing
        "heating_date": date(2022, 6, 29),
        "hot_water": ["gas"],
        "shelter": None,  # 0 = no Schutzraum: never drawn
        "status": None,  # «bestehend» says nothing
        "building_class": None,  # not in the trimmed record
        "heaters": [{"generator": "boiler", "energy": "gas", "shared": False}],  # 7400/7500 = none
        "water_heaters": [{"generator": None, "energy": "gas", "shared": False}],
        "flats_by_floor": [],
        "rooms_min": None,
        "rooms_max": None,
    }


#: Amselstrasse 30, Oberwil (EGID 409220) as the register answered on 20.10.2026, trimmed to the
#: class, generator and flat fields – checked against its decoded popup.
AMSEL_ATTRS = {
    "egid": "409220",
    "gklas": 1122,
    "ganzwhg": 9,
    "gwaerzh1": 7431,
    "genh1": 7520,
    "gwaerzh2": 7400,
    "genh2": 7500,
    "gwaerzw1": 7630,
    "genw1": 7520,
    "gwaerzw2": 7600,
    "genw2": 7500,
    "wstwk": [3100, 3100, 3100, 3101, 3101, 3101, 3101, 3101, 3101],
    "wmehrg": [0, 0, 0, 1, 1, 1, 1, 1, 1],
    "wstat": [3004] * 9,
    "wazim": [2, 3, 3, 3, 3, 3, 3, 4, 4],
}


def test_decode_gwr_reads_class_generators_and_flats_per_storey():
    facts = bf.decode_gwr(AMSEL_ATTRS)
    assert facts["building_class"] == "multi_family"
    # «Heizkessel (generisch) für mehrere Gebäude» + Gas; system 2 is «kein Wärmeerzeuger / keine»
    assert facts["heaters"] == [{"generator": "boiler", "energy": "gas", "shared": True}]
    assert facts["water_heaters"] == [{"generator": "boiler", "energy": "gas", "shared": False}]
    assert facts["flats_by_floor"] == [
        {"level": 0, "flats": 3, "maisonettes": 0},
        {"level": 1, "flats": 6, "maisonettes": 6},
    ]
    assert (facts["rooms_min"], facts["rooms_max"]) == (2, 4)


def test_flats_per_storey_counts_only_existing_flats_and_never_half_a_picture():
    projected = {
        **AMSEL_ATTRS,
        "wstat": [3004] * 8 + [3001],
        "wstwk": [3401, *AMSEL_ATTRS["wstwk"][1:]],
        "wazim": [2, 3, 3, 3, 3, 3, 3, 4, 5],
    }
    facts = bf.decode_gwr(projected)
    assert facts["flats_by_floor"] == [
        {"level": -1, "flats": 1, "maisonettes": 0},
        {"level": 0, "flats": 2, "maisonettes": 0},
        {"level": 1, "flats": 5, "maisonettes": 5},
    ]
    assert facts["rooms_max"] == 4  # the projected 5-Zimmer flat is nobody's yet
    unknown_floor = {**AMSEL_ATTRS, "wstwk": [None, *AMSEL_ATTRS["wstwk"][1:]]}
    assert bf.decode_gwr(unknown_floor)["flats_by_floor"] == []


def test_unknown_class_and_generator_codes_say_nothing():
    facts = bf.decode_gwr({**AMSEL_ATTRS, "gklas": 1274, "gwaerzh1": 7499})
    assert facts["building_class"] is None
    assert facts["heaters"] == [{"generator": None, "energy": "gas", "shared": False}]


def test_decode_gwr_falls_back_to_the_period_and_keeps_two_sources_once():
    facts = bf.decode_gwr({**GWR_ATTRS, "gbauj": None, "genh2": 7530, "genw2": 7520, "gschutzr": 1, "gstat": 1003})
    assert facts["year"] is None and facts["period"] == "1919–1945"
    assert facts["heating"] == ["gas", "oil"]
    assert facts["hot_water"] == ["gas"]
    assert facts["shelter"] is True
    assert facts["status"] == "under_construction"


def test_decode_plant_and_power():
    plant = bf.decode_plant(PLANT_ATTRS, "fr")
    assert plant == {"kind": "pv", "label": "Photovoltaïque", "power_kw": 35.64, "since": date(2024, 9, 30)}
    assert bf.parse_power_kw("1.2 MW") == 1200.0
    assert bf.parse_power_kw("800 W") == 0.8
    assert bf.parse_power_kw("") is None
    other = bf.decode_plant({"sub_category_de": "Biomasse", "sub_category_en": "Biomass"}, "it")
    assert other["kind"] == "other" and other["label"] == "Biomasse"  # falls back to German


def test_clean_measures():
    assert bf.clean_measures("  Gas zu \r\n\r\n  Abwart   rufen \n") == "Gas zu\nAbwart rufen"
    assert bf.clean_measures(" \n ") is None
    assert bf.clean_measures(None) is None


def test_pick_building_prefers_the_address_then_the_nearest():
    lat, lng = HOME
    neighbour = _feature({**GWR_ATTRS, "egid": "1", "strname_deinr": "Wehrlingasse 4"}, lng, lat)
    ours = _feature(GWR_ATTRS, lng + 0.0002, lat)  # ~15 m off, but it IS the address
    assert bf.pick_building([neighbour, ours], lat, lng, "Hauptstrasse 10, 4104 Oberwil")["egid"] == "408319"
    # Divera puts the Ort first: the street is any comma part, not the first one
    assert bf.pick_building([neighbour, ours], lat, lng, "Oberwil (BL), Hauptstrasse 10, Zentrum")["egid"] == "408319"
    # no address to go by: the nearest one
    assert bf.pick_building([ours, neighbour], lat, lng, None)["egid"] == "1"
    # nothing within reach: no building rather than somebody else's
    far = _feature({**GWR_ATTRS, "egid": "2", "strname_deinr": "Weit weg 1"}, lng + 0.01, lat)
    assert bf.pick_building([far], lat, lng, None) is None
    # …not even when it carries the incident's address: a matching street 700 m away is a
    # different building with the same name, and an entry without a point is no «here» at all
    far_same_address = _feature(GWR_ATTRS, lng + 0.01, lat)
    no_point = {"properties": GWR_ATTRS}
    assert bf.pick_building([far_same_address, no_point], lat, lng, "Hauptstrasse 10") is None


def test_the_identify_radius_reaches_max_distance_east_west():
    """identify's tolerance is in pixels of a pretend image; with 40 px over a 500 px image it
    covered only ~18–27 m, so a building 40 m away was never even returned to be picked."""
    for lat in (45.82, 46.9, 47.8):
        m_per_px = (2 * bf._IDENTIFY_HALF_DEG / bf._IDENTIFY_PX) * 111_320 * math.cos(math.radians(lat))
        assert bf.identify_tolerance_px(lat) * m_per_px >= bf.MAX_DISTANCE_M


async def test_identify_asks_wide_enough_and_never_cuts_the_answer(registers):
    seen = {}

    def identify(request: httpx.Request) -> httpx.Response:
        seen.update(request.url.params)
        return _gwr_ok(request)

    registers(identify=identify, find=_pv_ok)
    await bf.ask_registers(*HOME, None)
    assert int(seen["tolerance"]) == bf.identify_tolerance_px(HOME[0])
    assert seen["imageDisplay"].startswith(f"{bf._IDENTIFY_PX},")
    assert int(seen["limit"]) >= 200


def test_switzerland_box():
    assert bf.in_switzerland(*HOME)
    assert not bf.in_switzerland(48.137, 11.575)  # München
    assert not bf.in_switzerland(0.0, 0.0)


# --- the registers, each failing on its own ---------------------------------------------------


async def test_registers_answer_gwr_and_pv(registers):
    calls = registers(identify=_gwr_ok, find=_pv_ok)
    ans = await bf.ask_registers(*HOME, "Hauptstrasse 10")
    assert ans.gwr_ok and ans.pv_ok and ans.pv_asked
    assert ans.egid == "408319"
    assert ans.address == "Hauptstrasse 10, 4104 Oberwil"
    assert ans.gwr["heating"] == ["gas"]
    assert ans.plants("de") == [{"kind": "pv", "label": "Photovoltaik", "power_kw": 35.64, "since": date(2024, 9, 30)}]
    # one answer, every language: the label is decoded per request, not cached per language
    assert ans.plants("fr")[0]["label"] == "Photovoltaïque"
    assert calls == {"identify": 1, "find": 1}


async def test_a_pv_outage_keeps_the_gwr_facts(registers):
    registers(identify=_gwr_ok, find=_down)
    ans = await bf.ask_registers(*HOME, None)
    assert ans.gwr_ok and ans.gwr["floors"] == 2
    assert ans.pv_asked and not ans.pv_ok and ans.plants() == []


async def test_a_gwr_outage_asks_nothing_else(registers):
    calls = registers(identify=_down, find=_pv_ok)
    ans = await bf.ask_registers(*HOME, None)
    assert not ans.gwr_ok and ans.gwr is None
    assert calls["find"] == 0  # no EGID, no join


async def test_no_building_at_the_point_is_not_an_error(registers):
    calls = registers()
    ans = await bf.ask_registers(*HOME, None)
    assert ans.gwr_ok and ans.gwr is None and ans.egid is None and not ans.pv_asked
    assert calls["find"] == 0


async def test_concurrent_lookups_for_one_building_ask_once(registers):
    """Three devices open the Einsatz in the same second: one lookup, three answers."""
    gate = asyncio.Event()

    async def slow_identify(request):  # MockTransport takes an async handler too
        await gate.wait()
        return _gwr_ok(request)

    calls = registers(identify=slow_identify, find=_pv_ok)
    tasks = [asyncio.create_task(bf.registers_cached(*HOME, "Hauptstrasse 10")) for _ in range(3)]
    await asyncio.sleep(0.05)
    gate.set()
    answers = await asyncio.gather(*tasks)
    assert calls["identify"] == 1 and calls["find"] == 1
    assert {a.egid for a in answers} == {"408319"}
    assert not bf._inflight, "a finished lookup stayed registered as in flight"


async def test_a_clean_answer_is_cached_and_a_failed_one_heals(registers, monkeypatch):
    calls = registers(identify=_gwr_ok, find=_pv_ok)
    await bf.registers_cached(*HOME, "Hauptstrasse 10")
    await bf.registers_cached(*HOME, "Hauptstrasse 10")
    assert calls["identify"] == 1
    # another street at the same point is another question
    await bf.registers_cached(*HOME, "Wehrlingasse 4")
    assert calls["identify"] == 2

    bf.clear_cache()
    calls = registers(identify=_gwr_ok, find=_down)
    clock = [1000.0]
    monkeypatch.setattr(bf.time, "monotonic", lambda: clock[0])
    await bf.registers_cached(*HOME, None)
    clock[0] += bf._ERROR_TTL_S - 1
    await bf.registers_cached(*HOME, None)
    assert calls["find"] == 1  # still the cached failure…
    clock[0] += 2
    await bf.registers_cached(*HOME, None)
    assert calls["find"] == 2  # …and asked again two minutes later


# --- the endpoint ----------------------------------------------------------------------------


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": PIN})
    assert r.status_code == 200, r.text


async def _incident(db, **kw) -> Incident:
    base = {"title": "Brand", "source": "manual", "status": "offen", "address": "Hauptstrasse 10, 4104 Oberwil"}
    inc = Incident(**{**base, "lat": HOME[0], "lng": HOME[1], **kw})
    db.add(inc)
    await db.commit()
    return inc


async def _object(db, **kw) -> ObjectSite:
    o = ObjectSite(
        **{"name": "Wohnhaus Hauptstrasse", "address": "Hauptstrasse 10", "lat": HOME[0], "lng": HOME[1], **kw}
    )
    db.add(o)
    await db.commit()
    return o


async def _config(db, doc: dict) -> None:
    db.add(DeploymentConfig(id=1, config_json=doc))
    await db.commit()


async def test_the_card_carries_all_four_halves(client, editor, db_session, registers):
    registers(identify=_gwr_ok, find=_pv_ok)
    await _config(db_session, {"objectVisits": {"enabled": True}})
    inc = await _incident(db_session)
    obj = await _object(
        db_session,
        measures="Gashaupthahn im Keller schliessen",
        remarks="PV-Anlage auf dem Dach",
        measures_source="Modul 1",
    )
    db_session.add_all(
        [
            ObjectVisit(
                id="ov-old",
                object_id=obj.id,
                lifecycle="completed",
                revision=1,
                doc={},
                visited_at=datetime(2025, 5, 1, tzinfo=UTC),
                findings=0,
            ),
            ObjectVisit(
                id="ov-new",
                object_id=obj.id,
                lifecycle="completed",
                revision=1,
                doc={},
                visited_at=datetime(2026, 5, 12, tzinfo=UTC),
                findings=2,
            ),
            # a draft is not a visit that happened
            ObjectVisit(
                id="ov-draft",
                object_id=obj.id,
                lifecycle="draft",
                revision=1,
                doc={},
                visited_at=datetime(2026, 9, 1, tzinfo=UTC),
                findings=5,
            ),
        ]
    )
    await db_session.commit()
    await _login(client, editor)

    r = await client.get(f"/api/incidents/{inc.id}/building")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["registers"] == "on"
    assert body["egid"] == "408319"
    assert body["gwr_status"] == "ok" and body["pv_status"] == "ok"
    assert body["gwr"]["floors"] == 2 and body["gwr"]["heating"] == ["gas"] and body["gwr"]["stand"] == "2026-10-07"
    assert body["plants"][0]["kind"] == "pv" and body["plants"][0]["power_kw"] == 35.64
    assert body["object"]["name"] == "Wohnhaus Hauptstrasse" and body["object"]["address_match"] is True
    assert body["object"]["measures"] == "Gashaupthahn im Keller schliessen"
    assert body["object"]["remarks"] == "PV-Anlage auf dem Dach"
    assert body["object"]["measures_source"] == "Modul 1"
    assert body["visit"]["id"] == "ov-new" and body["visit"]["findings"] == 2


async def test_a_register_outage_still_brings_the_measures(client, editor, db_session, registers):
    registers(identify=_down)
    inc = await _incident(db_session)
    await _object(db_session, measures="Abwart alarmieren")
    await _login(client, editor)

    body = (await client.get(f"/api/incidents/{inc.id}/building")).json()
    assert body["gwr_status"] == "error" and body["gwr"] is None
    assert body["pv_status"] == "skipped"
    assert body["object"]["measures"] == "Abwart alarmieren"
    assert body["visit"] is None  # the Objektbesuche module is off by default


async def test_no_object_and_no_building(client, editor, db_session, registers):
    registers()
    inc = await _incident(db_session)
    await _login(client, editor)

    body = (await client.get(f"/api/incidents/{inc.id}/building")).json()
    assert body["gwr_status"] == "none" and body["egid"] is None
    assert body["object"] is None and body["visit"] is None


async def test_the_registers_switch_off_and_stay_home(client, editor, db_session, registers):
    calls = registers(identify=_gwr_ok, find=_pv_ok)
    await _config(db_session, {"map": {"buildingRegister": False}})
    inc = await _incident(db_session)
    await _login(client, editor)
    body = (await client.get(f"/api/incidents/{inc.id}/building")).json()
    assert body["registers"] == "off" and body["gwr_status"] == "skipped"
    assert calls == {"identify": 0, "find": 0}


async def test_outside_switzerland_and_without_a_location(client, editor, db_session, registers):
    calls = registers(identify=_gwr_ok, find=_pv_ok)
    abroad = await _incident(db_session, lat=48.137, lng=11.575, address="Marienplatz 1, München")
    nowhere = await _incident(db_session, lat=None, lng=None)
    await _login(client, editor)
    assert (await client.get(f"/api/incidents/{abroad.id}/building")).json()["registers"] == "outside_ch"
    assert (await client.get(f"/api/incidents/{nowhere.id}/building")).json()["registers"] == "no_location"
    assert calls["identify"] == 0


async def test_the_operators_pick_wins(client, editor, db_session, registers):
    registers()
    inc = await _incident(db_session)
    await _object(db_session, measures="vom Plan")
    picked = await _object(db_session, name="Anderes", address="Nebenweg 1", measures="gewählt")
    await _login(client, editor)
    body = (await client.get(f"/api/incidents/{inc.id}/building", params={"object": str(picked.id)})).json()
    assert body["object"]["name"] == "Anderes" and body["object"]["measures"] == "gewählt"
    assert body["object"]["address_match"] is False
    # an unknown pick falls back to the plan rail's object
    body = (await client.get(f"/api/incidents/{inc.id}/building", params={"object": str(uuid.uuid4())})).json()
    assert body["object"]["measures"] == "vom Plan"


async def test_unknown_incident_and_no_session(client, editor):
    assert (await client.get(f"/api/incidents/{uuid.uuid4()}/building")).status_code == 401
    await _login(client, editor)
    assert (await client.get(f"/api/incidents/{uuid.uuid4()}/building")).status_code == 404


# --- the object's measures, written by the admin door ------------------------------------------


async def test_upsert_writes_measures_only_when_sent(client, db_session, admin_login):
    await admin_login(client)
    oid = uuid.uuid4()
    r = await client.put(
        f"/api/objects/{oid}",
        json={
            "name": "Werkhof",
            "measures": " Gas zu \n\n Strom aus ",
            "remarks": "Hunde",
            "measures_source": "Modul 1",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["remarks"] == "Hunde"
    assert r.json()["measures"] == "Gas zu\nStrom aus" and r.json()["measures_source"] == "Modul 1"
    # a write that does not name them (an older client, a manifest without the key) keeps them
    r = await client.put(f"/api/objects/{oid}", json={"name": "Werkhof Ost"})
    assert r.json()["measures"] == "Gas zu\nStrom aus"
    # an empty string clears
    r = await client.put(f"/api/objects/{oid}", json={"name": "Werkhof Ost", "measures": "", "measures_source": ""})
    assert r.json()["measures"] is None and r.json()["measures_source"] is None


# --- «Hier schon im Einsatz» -----------------------------------------------------------------

PAST = datetime(2026, 8, 18, 20, 0, tzinfo=UTC)
NOW = datetime(2026, 12, 30, 2, 0, tzinfo=UTC)


async def _past(db, **kw) -> Incident:
    base = {
        "title": "Brand Keller",
        "status": "abgeschlossen",
        "started_at": PAST,
        "map_workspace_json": {"reportMeta": {"summary": "Elektrogerät gelöscht, belüftet."}},
    }
    return await _incident(db, **{**base, **kw})


async def _earlier(client, inc, **params):
    r = await client.get(f"/api/incidents/{inc.id}/building", params=params)
    assert r.status_code == 200, r.text
    return r.json()["earlier"]


async def test_the_latest_earlier_einsatz_with_its_kurzbericht(client, editor, db_session, registers):
    registers()
    inc = await _incident(db_session, started_at=NOW)
    await _past(db_session, title="Ölspur", started_at=datetime(2025, 1, 1, tzinfo=UTC))
    await _past(db_session)
    await _login(client, editor)
    got = await _earlier(client, inc)
    assert (got["title"], got["match"]) == ("Brand Keller", "address")
    assert got["started_at"].startswith("2026-08-18")
    assert got["summary"] == "Elektrogerät gelöscht, belüftet."


async def test_the_same_object_is_the_same_pick_by_hand(client, editor, db_session, registers):
    """Nothing is inferred: neither an object the address names nor this alarm's address counts."""
    registers()
    inc = await _incident(db_session, started_at=NOW)
    ours = await _object(db_session, name="Vorderhaus")
    other = await _object(db_session, name="Hinterhaus")
    later = datetime(2026, 10, 1, tzinfo=UTC)
    await _past(db_session, title="Ohne Wahl", started_at=later)
    await _past(db_session, title="Hinten", started_at=later, map_workspace_json={"pickedObjectId": str(other.id)})
    await _login(client, editor)
    assert await _earlier(client, inc, object=str(ours.id)) is None
    # the address of that alarm says something else: the pick decides
    picked = {"pickedObjectId": str(ours.id)}
    await _past(db_session, title="Vorn", address="Nebenweg 1", map_workspace_json=picked)
    got = await _earlier(client, inc, object=str(ours.id))
    assert (got["title"], got["match"], got["summary"]) == ("Vorn", "object", None)
    # the object is gone: the card shows another one
    await db_session.delete(ours)
    await db_session.commit()
    assert await _earlier(client, inc, object=picked["pickedObjectId"]) is None


@pytest.mark.parametrize(
    ("ours", "theirs", "same"),
    [
        ("Hauptstrasse 10, 4104 Oberwil", "Hauptstr. 10 4104 Oberwil", True),
        ("Oberwil (BL), Hauptstrasse 10, Zentrum", "Oberwil (BL), Hauptstr. 10", True),
        ("Zentrum AG, Hauptstrasse 10, 4104 Oberwil", "Zentrum AG, Hauptstrasse 10, 4106 Therwil", False),
        ("Zentrum AG, Hauptstrasse 10", "Zentrum AG, Hauptstrasse 10", False),  # no place
        ("Hauptstrasse 10, 4104 Oberwil", "Hauptstrasse 10, 8942 Oberwil", False),  # one name, two towns
        ("Oberwil (BL), Hauptstrasse 10", "Oberwil (ZG), Hauptstrasse 10", False),
        ("Hauptstrasse 10, 4104 Oberwil", "Hauptstrasse 10a, 4104 Oberwil", False),
        ("Hauptstrasse 10, 4104 Oberwil", "Hauptstrasse 100, 4104 Oberwil", False),
        ("Hauptstrasse 10, 4104 Oberwil", "Oberwil (BL), Hauptstrasse 10", False),  # a postcode on one only
        ("Hauptstrasse 10, 4104 Oberwil", "Hauptstrasse 10, Oberwil", False),
        ("Hauptstrasse 10, 4104 Oberwil", "Therwil (BL), Hauptstrasse 10, Halle 4104 West", False),
        ("Hauptstrasse 10, 4104 Oberwil", "Therwil (BL), Hauptstrasse 10, 4104 Oberwil", False),  # two places
        ("Am Rain 8, 4104 Oberwil", "Amrain 8, 4104 Oberwil", False),
        ("Halle 3, Hauptstrasse 10, 4104 Oberwil", "Halle 3, Nebenweg 1, 4104 Oberwil", False),  # two houses
    ],
)
@pytest.mark.parametrize("pin", [True, False])
async def test_the_same_address_is_street_number_and_place(
    client, editor, db_session, registers, ours, theirs, same, pin
):
    registers()
    at = {} if pin else {"lat": None, "lng": None}
    inc = await _incident(db_session, started_at=NOW, address=ours, **at)
    await _object(db_session)
    await _past(db_session, address=theirs, **at)
    await _login(client, editor)
    assert ((got := await _earlier(client, inc)) is not None) is same
    assert not got or got["match"] == "address"


async def test_an_uebung_an_open_and_a_later_one_do_not_count(client, editor, db_session, registers):
    registers()
    inc = await _incident(db_session, started_at=NOW)
    await _past(db_session, is_exercise=True)
    await _past(db_session, status="offen")
    await _past(db_session, started_at=datetime(2026, 12, 31, tzinfo=UTC))
    await _login(client, editor)
    assert await _earlier(client, inc) is None


@pytest.mark.parametrize(("role", "sees"), [("editor", True), ("el", True), ("viewer", False)])
async def test_who_reads_an_earlier_einsatz(client, editor, db_session, registers, role, sees):
    registers()
    inc = await _incident(db_session, started_at=NOW)
    await _past(db_session)
    editor.role = role
    await db_session.commit()
    await _login(client, editor)
    assert (await _earlier(client, inc) is not None) is sees
