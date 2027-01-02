"""The live link's shared values (app/kp_rueck_link_fields): address, contact, people, vehicles, photos."""

import asyncio
import io
import json
import uuid

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from test_kp_rueck_link import (  # noqa: F401 - fixtures
    ADDRESS,
    ALARM_SECRET,
    CARD,
    SECRET,
    Rueck,
    _from_rueck,
    _open,
    _rows,
    _say,
    _write,
    rueck,
    signed_in,
)

from app import kp_rueck_link_fields
from app.models import Incident, JournalEntry, KpRueckLink, Media, Personnel, PersonnelExternalIdentity

NOW = "2026-12-01T19:10:00+00:00"
EARLIER = "2026-12-01T18:00:00+00:00"


def _mark(*edits: str, **more) -> dict:
    """Of a value of KP Rück that knows these edits."""
    return {"edits": sorted(edits), "when": NOW, **more}


def _anna(*edits: str) -> dict:
    return {"name": "Muster Anna", "phone": "061 111 11 11", "mark": _mark(*(edits or ("r1",)))}


def _there(address: str = ADDRESS, *edits: str, lat: float | None = 47.5, lng: float | None = 7.5) -> dict:
    return {"address": address, "lat": lat, "lng": lng, "mark": _mark(*(edits or ("r1",)))}


def _jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (40, 30), "red").save(out, "JPEG")
    return out.getvalue()


async def _details(client, inc: str) -> dict:
    r = await client.get(f"/api/incidents/{inc}/kp-rueck-link")
    assert r.status_code == 200, r.text
    return r.json()


async def _answer(client, inc: str, field: str, take: bool, rev: str | None = None) -> int:
    shown = (await _details(client, inc))[field]
    body = {"field": field, "rev": rev or shown["rev"], "take": take}
    return (await client.post(f"/api/incidents/{inc}/kp-rueck-link/answer", json=body)).status_code


async def _connected(client, db, rueck: Rueck, **state) -> str:  # noqa: F811
    inc = await _open(client, db)
    await rueck.tick()
    await _say(client, _from_rueck(inc, state={"number": 14, "address": _there(), **state}))
    return inc


async def _meta(db, inc: str) -> dict:
    row = await db.get(Incident, uuid.UUID(inc), populate_existing=True)
    return (row.map_workspace_json or {}).get("reportMeta") or {}


async def _member(db, name: str, external_id: str | None = None) -> Personnel:
    person = Personnel(display_name=name)
    db.add(person)
    await db.flush()
    if external_id:
        db.add(PersonnelExternalIdentity(personnel_id=person.id, provider="divera", external_id=external_id))
    await db.commit()
    return person


async def test_it_says_address_contact_and_who_is_present(signed_in, db_session, rueck):  # noqa: F811
    anna = await _member(db_session, "Muster Anna", "7")
    inc = await _connected(signed_in, db_session, rueck)
    await _write(
        db_session,
        inc,
        reportMeta={"kontaktperson": "Probe Carla", "kontaktpersonTelefon": "061 333 33 33"},
        attendance={
            str(anna.id): {
                "status": "present",
                "displayNameSnapshot": "Muster Anna",
                "checkedInAt": EARLIER,
                "intervals": [{"from": "2026-12-01T17:00:00+00:00", "to": EARLIER}, {"from": NOW}],
            },
            "gast-1": {"status": "present", "displayNameSnapshot": "Gast Gerda"},
            "gast-2": {"status": "left", "displayNameSnapshot": "Weg Walter"},
        },
    )
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.address and said.contact and said.people
    assert (said.address.address, said.contact.name, said.contact.phone) == (ADDRESS, "Probe Carla", "061 333 33 33")
    assert len(said.contact.mark.edits) == 1 and said.contact.mark.when
    assert [(p.name, p.ids, p.stay) for p in said.people] == [("Muster Anna", ["divera:7"], 2), ("Gast Gerda", [], 1)]
    assert said.people[0].since and said.people[0].since.isoformat() == NOW


async def test_a_split_or_corrected_stay_is_no_new_arrival(signed_in, db_session, rueck):  # noqa: F811
    """«Weiterer Block» closes one block and opens the next at the same moment."""
    inc = await _connected(signed_in, db_session, rueck)
    first = "2026-12-01T17:00:00+00:00"
    for tick, blocks, stay in (
        (3, [{"from": first, "to": EARLIER}, {"from": EARLIER}], 1),
        (6, [{"from": first, "to": EARLIER}, {"from": EARLIER, "to": NOW}, {"from": "2026-12-01T19:30:00Z"}], 2),
    ):
        guest = {"status": "present", "displayNameSnapshot": "Gast Gerda", "intervals": blocks}
        await _write(db_session, inc, attendance={"gast-1": guest})
        await rueck.tick(tick)
        assert [person.stay for person in rueck.got[-1].state.people] == [stay]


async def test_a_guest_with_a_members_name_is_not_the_member(signed_in, db_session, rueck):  # noqa: F811
    await _member(db_session, "Muster Anna", "7")
    inc = await _connected(signed_in, db_session, rueck)
    guest = {"gast-1": {"status": "present", "displayNameSnapshot": "Muster Anna"}}
    await _write(db_session, inc, reportMeta={"einsatzleiter": "Muster Anna"}, attendance=guest)
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.people and said.leader
    assert (said.people[0].ids, said.leader.ids) == ([], [])


async def test_who_is_assigned_is_shown_by_id_and_not_present(signed_in, db_session, rueck):  # noqa: F811
    anna = await _member(db_session, "Muster Anna", "7")
    people = [{"name": "A. Muster", "ids": ["divera:7"], "ref": "p7"}, {"name": "Muster Anna"}, {"name": "Neu Nora"}]
    inc = await _connected(signed_in, db_session, rueck, people=people, vehicles=["TLF"])
    seen = await _details(signed_in, inc)
    assert seen["people"] == [
        {"name": "A. Muster", "personnel_id": str(anna.id), "ref": "p7"},
        {"name": "Muster Anna", "personnel_id": None, "ref": ""},
        {"name": "Neu Nora", "personnel_id": None, "ref": ""},
    ]
    assert seen["vehicles"] == ["TLF"]
    await rueck.tick(3)
    assert rueck.got[-1].state and rueck.got[-1].state.people == []


async def test_a_contact_waits_for_the_tap_and_enters_the_rapport_with_it(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=_anna())
    offer = (await _details(signed_in, inc))["contact"]
    assert (offer["name"], offer["conflict"], offer["at"][:16]) == ("Muster Anna", False, NOW[:16])
    assert await _meta(db_session, inc) == {}
    assert await _answer(signed_in, inc, "contact", True) == 204
    assert await _meta(db_session, inc) == {"kontaktperson": "Muster Anna", "kontaktpersonTelefon": "061 111 11 11"}
    seen = await _details(signed_in, inc)
    assert seen["contact"] is None and seen["contact_from_rueck_at"][:16] == NOW[:16]
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.contact and said.contact.mark.edits == ["r1"], "taken, not typed"


async def test_a_contact_changed_in_both_is_a_question_and_the_first_answer_counts(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=_anna())
    await _write(db_session, inc, reportMeta={"kontaktperson": "Probe Carla", "summary": "Keller"})
    offer = (await _details(signed_in, inc))["contact"]
    assert offer["conflict"]
    assert await _answer(signed_in, inc, "contact", True, rev="old") == 409
    body = {"field": "contact", "rev": offer["rev"]}
    url = f"/api/incidents/{inc}/kp-rueck-link/answer"
    two = await asyncio.gather(*(signed_in.post(url, json=body | {"take": take}) for take in (False, True)))
    assert sorted(r.status_code for r in two) == [204, 409]
    meta = await _meta(db_session, inc)
    kept = two[0].status_code == 204
    assert meta == (
        {"kontaktperson": "Probe Carla", "summary": "Keller"}
        if kept
        else {"kontaktperson": "Muster Anna", "kontaktpersonTelefon": "061 111 11 11", "summary": "Keller"}
    )
    shown = (await _details(signed_in, inc))["contact"]
    assert not shown["ask"] if kept else shown is None
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.contact and said.contact.mark.kept == (["r1"] if kept else None)
    assert len(said.contact.mark.edits) == (1 if kept else 3), "the taken one knows both, and the answer"


async def test_a_contact_cleared_in_kp_rueck_is_offered_as_cleared(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=_anna())
    assert await _answer(signed_in, inc, "contact", True) == 204
    await _say(signed_in, _from_rueck(inc, 2, state={"contact": {"mark": _mark("r1", "r2")}}))
    offer = (await _details(signed_in, inc))["contact"]
    assert (offer["name"], offer["phone"], offer["conflict"]) == ("", "", False)
    assert await _answer(signed_in, inc, "contact", True) == 204
    assert await _meta(db_session, inc) == {}


async def test_cleared_or_none_here_is_said_and_against_a_change_it_is_a_question(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=_anna())
    assert await _answer(signed_in, inc, "contact", True) == 204
    await _write(db_session, inc, reportMeta={"kontaktpersonNone": True})
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.contact and said.contact.none and len(said.contact.mark.edits) == 2
    assert (await _details(signed_in, inc))["contact"] is None
    beat = {"name": "Beispiel Beat", "mark": _mark("r1", "r2")}
    await _say(signed_in, _from_rueck(inc, 2, state={"contact": beat}))
    assert (await _details(signed_in, inc))["contact"]["conflict"]


async def test_an_own_value_that_comes_back_is_no_news(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    await _write(db_session, inc, reportMeta={"kontaktperson": "Probe Carla"})
    await rueck.tick(3)
    (first,) = rueck.got[-1].state.contact.mark.edits
    await _write(db_session, inc, reportMeta={"kontaktperson": "Probe Dora"})
    echo = {"name": "Probe Carla", "mark": _mark(first)}
    await _say(signed_in, _from_rueck(inc, 2, state={"contact": echo}))
    assert (await _details(signed_in, inc))["contact"] is None
    typed = {"name": "Probe Carla", "mark": _mark(first, "r3")}
    await _say(signed_in, _from_rueck(inc, 3, state={"contact": typed}))
    assert (await _details(signed_in, inc))["contact"]["conflict"], "typed there, without knowing of Dora"


async def test_after_a_restored_backup_another_value_there_is_a_question(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    await _write(db_session, inc, reportMeta={"kontaktperson": "Probe Carla"})
    rueck.holds = (40, "of the lost weeks")
    await rueck.tick(3)
    rueck.holds = None
    await rueck.tick(6)
    said = rueck.got[-1].state
    assert said and said.contact and rueck.got[-1].version > 40
    await _say(
        signed_in,
        _from_rueck(inc, 2, state={"contact": {"name": "Probe Dora", "mark": _mark("typed in the lost weeks")}}),
    )
    assert (await _details(signed_in, inc))["contact"]["conflict"]


@pytest.mark.parametrize("take", [True, False])
async def test_another_address_is_a_question(signed_in, db_session, rueck, take):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    assert (await _details(signed_in, inc))["address"] is None
    there = _there("Teststrasse 21, 9999 Musterdorf", "r1", "r2", lat=47.51, lng=7.51)
    await _say(signed_in, _from_rueck(inc, 2, state={"address": there}))
    asked = (await _details(signed_in, inc))["address"]
    assert asked["ask"] and asked["address"] == there["address"] and asked["moved_m"] is None
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    assert row.address == ADDRESS, "nothing changes before the answer"

    assert await _answer(signed_in, inc, "address", take) == 204
    assert await _answer(signed_in, inc, "address", not take, rev=asked["rev"]) == 409
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    shown = (await _details(signed_in, inc))["address"]
    if take:
        assert (row.address, float(row.lat)) == (there["address"], 47.51)
        assert shown is None
        assert any("Teststrasse 21" in text for text in await _rows(db_session))
    else:
        assert row.address == ADDRESS
        assert shown["address"] == there["address"] and not shown["ask"]


async def test_a_moved_pin_is_a_question_and_it_shows_the_newest_position(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    await _say(signed_in, _from_rueck(inc, 2, state={"address": _there(ADDRESS, "r1", "r2", lat=47.5001)}))
    assert (await _details(signed_in, inc))["address"] is None, "11 m are the same place"
    await _say(signed_in, _from_rueck(inc, 3, state={"address": _there(ADDRESS, "r1", "r3", lat=47.501)}))
    asked = (await _details(signed_in, inc))["address"]
    assert asked["ask"] and asked["moved_m"] == 111
    await _say(signed_in, _from_rueck(inc, 4, state={"address": _there(ADDRESS, "r1", "r4", lat=47.502)}))
    assert await _answer(signed_in, inc, "address", True, rev=asked["rev"]) == 409
    assert await _answer(signed_in, inc, "address", True) == 204
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    assert float(row.lat) == 47.502


async def test_an_address_kept_in_kp_rueck_is_shown_as_different(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    r = await signed_in.patch(f"/api/incidents/{inc}", json={"address": "Beispielgasse 5"})
    assert r.status_code == 200, r.text
    assert (await _details(signed_in, inc))["address"] is None, "only this app changed it"
    await rueck.tick(3)
    kept = _there()
    kept["mark"]["kept"] = rueck.got[-1].state.address.mark.edits
    await _say(signed_in, _from_rueck(inc, 2, state={"address": kept}))
    for _ in range(2):
        shown = (await _details(signed_in, inc))["address"]
        assert shown["address"] == ADDRESS and not shown["ask"]
    assert await _answer(signed_in, inc, "address", False) == 409, "nothing is left to keep"
    assert await _answer(signed_in, inc, "address", True) == 204
    assert (await _details(signed_in, inc))["address"] is None
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    assert row.address == ADDRESS


async def test_an_address_removed_here_is_offered_again(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    await _details(signed_in, inc)
    r = await signed_in.patch(f"/api/incidents/{inc}", json={"address": None, "lat": None, "lng": None})
    assert r.status_code == 200, r.text
    assert (await _details(signed_in, inc))["address"]["ask"]


async def test_a_contact_typed_without_a_connection_says_no_time(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    for name, edited_at, known in (("Probe Carla", EARLIER, False), ("Probe Dora", None, True)):
        rev = (await signed_in.get(f"/api/incidents/{inc}/workspace")).json()["workspace_rev"]
        body = {"workspace": {"reportMeta": {"kontaktperson": name}}, "base_rev": rev, "edited_at": edited_at}
        r = await signed_in.put(f"/api/incidents/{inc}/workspace", json=body)
        assert r.status_code == 200, r.text
        await rueck.tick(3 if known else 6)
        said = rueck.got[-1].state.contact
        assert said.name == name and bool(said.mark.when) is known


def _serve(rueck: Rueck, asked: list[str]) -> None:  # noqa: F811
    def serve(request: httpx.Request) -> httpx.Response:
        assert request.headers["X-Webhook-Secret"] == SECRET
        asked.append(request.url.path)
        return httpx.Response(200, content=_jpeg())

    rueck.photos = httpx.MockTransport(serve)


async def _photos(rueck: Rueck, **more) -> None:  # noqa: F811
    await kp_rueck_link_fields.photo_tick(rueck.factory, transport=rueck.photos, **more)


async def test_a_photo_comes_once_and_stays_only_when_it_is_used(signed_in, db_session, rueck):  # noqa: F811
    used, unused, asked = uuid.uuid4(), uuid.uuid4(), []
    _serve(rueck, asked)
    named = [{"id": str(used), "at": EARLIER}, {"id": str(unused)}]
    inc = await _connected(signed_in, db_session, rueck, photos=named)
    await asyncio.gather(_photos(rueck), _photos(rueck))
    await _photos(rueck)
    shown = (await _details(signed_in, inc))["photos"]
    assert len(shown) == 2 and shown[0]["at"][:16] == EARLIER[:16], "when it was taken, not when it came"
    assert shown[1]["at"] is None, "nobody knows"
    assert set(asked) == {f"/api/alarms/link/{CARD}/photos/{photo}" for photo in (used, unused)}
    media = str(await db_session.scalar(select(Media.id).where(Media.upload_id == f"rueck-{used}")))

    url = f"/api/incidents/{inc}/kp-rueck-link/photos/{media}"
    two = await asyncio.gather(signed_in.post(url), signed_in.post(url))
    assert [r.status_code for r in two] == [204, 204]
    rows = (await db_session.scalars(select(JournalEntry.row_json))).all()
    (row,) = [row for row in rows if row.get("photoUrls")]
    assert row["photoUrls"] == [f"/api/media/{media}"] and row["at"][:16] == EARLIER[:16]
    assert len((await _details(signed_in, inc))["photos"]) == 1

    await _say(signed_in, _from_rueck(inc, 2, state={"photos": []}))
    await _photos(rueck)
    await rueck.tick(9)
    assert rueck.got[-1].state and rueck.got[-1].state.photos == [], "never offered back"
    assert [str(one) for one in (await db_session.scalars(select(Media.id))).all()] == [media]


async def test_a_photo_that_is_gone_or_too_large_is_refused(signed_in, db_session, rueck, monkeypatch):  # noqa: F811
    _serve(rueck, [])
    inc = await _connected(signed_in, db_session, rueck, photos=[{"id": str(uuid.uuid4())}])
    monkeypatch.setattr(kp_rueck_link_fields, "PHOTO_MAX_BYTES", 100)
    await _photos(rueck)
    assert (await _details(signed_in, inc))["photos"] == []
    gone = await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link/photos/{uuid.uuid4()}")
    assert gone.status_code == 409


async def test_kp_rueck_reads_only_a_photo_the_verlauf_shows(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    files = {"file": ("a.jpg", _jpeg(), "image/jpeg")}
    photo = (await signed_in.post(f"/api/incidents/{inc}/media", files=files, data={"kind": "photo"})).json()["id"]
    url, secret = f"/api/alarms/link/{inc}/photos/{photo}", {"X-Webhook-Secret": SECRET}
    assert (await signed_in.get(url, headers=secret)).status_code == 404

    async def append(**row) -> None:
        body = {"entries": [{"t": "", "text": "", "icon": "photo", "at": EARLIER} | row]}
        r = await signed_in.post(f"/api/incidents/{inc}/journal", json=body)
        assert r.status_code < 300, r.text

    await append(id="j1", photoUrls=[f"/api/media/{photo}"])
    for refused in ({}, {"X-Webhook-Secret": ALARM_SECRET}):
        assert (await signed_in.get(url, headers=refused)).status_code in (401, 403)
    got = await signed_in.get(url, headers=secret)
    assert got.status_code == 200 and got.content[:3] == b"\xff\xd8\xff"
    await rueck.tick(3)
    (said,) = rueck.got[-1].state.photos
    assert str(said.id) == photo and said.at and said.at.isoformat() == EARLIER

    # a tablet whose Verlauf is older says what it derives, and takes nothing away
    derived = {"report_open": 0, "photos": []}
    assert (await signed_in.put(f"/api/incidents/{inc}/kp-rueck-link/derived", json=derived)).status_code == 204
    await rueck.tick(40)
    assert len(rueck.got[-1].state.photos) == 1
    await append(id="tp1", patchOf="j1", retracted=True)
    await rueck.tick(43)
    assert rueck.got[-1].state.photos == []


async def test_a_photo_of_the_camera_goes_as_the_app_sends_it(signed_in, db_session, rueck):  # noqa: F811
    """The row comes first and without an address; the upload patches it in, and the time can be corrected."""
    inc = await _connected(signed_in, db_session, rueck)

    async def append(**row) -> None:
        body = {"entries": [{"t": "", "text": "", "icon": "photo", "at": EARLIER} | row]}
        assert (await signed_in.post(f"/api/incidents/{inc}/journal", json=body)).status_code < 300

    async def said(after: int) -> list[tuple[str, str]]:
        await rueck.tick(after)
        return [(str(one.id), one.at.isoformat()) for one in rueck.got[-1].state.photos]

    await append(id="j1", kind="photo", text="Foto")
    photos = []
    for _ in range(2):
        files = {"file": ("a.jpg", _jpeg(), "image/jpeg")}
        r = await signed_in.post(f"/api/incidents/{inc}/media", files=files, data={"kind": "photo"})
        photos.append(r.json()["id"])
        await append(id=f"p{len(photos)}", patchOf="j1", photoUrls=[f"/api/media/{photo}" for photo in photos])
    assert sorted(await said(3)) == sorted((photo, EARLIER) for photo in photos)
    later = "2026-12-01T18:30:00+00:00"
    await append(id="p3", patchOf="j1", atEdit=later)
    await append(id="p4", patchOf="j1", atEdit="bald")
    assert sorted(await said(40)) == sorted((photo, later) for photo in photos)
    await append(id="p5", patchOf="j1", retracted=True)
    assert await said(80) == []


async def test_released_nothing_of_kp_rueck_is_left(signed_in, db_session, rueck):  # noqa: F811
    _serve(rueck, [])
    inc = await _connected(
        signed_in, db_session, rueck, contact=_anna(), people=[{"name": "Muster Anna"}], photos=[{"id": CARD}]
    )
    await _photos(rueck)
    await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link", json={"released": True})
    assert await _details(signed_in, inc) is None
    link = await db_session.get(KpRueckLink, uuid.UUID(inc), populate_existing=True)
    assert "Muster Anna" not in json.dumps([link.in_state, link.tracks])
    await _photos(rueck)
    assert await db_session.scalar(select(Media.id)) is None


async def test_what_was_taken_stays_after_released(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=_anna())
    assert await _answer(signed_in, inc, "contact", True) == 204
    await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link", json={"released": True})
    assert (await _meta(db_session, inc))["kontaktperson"] == "Muster Anna"
