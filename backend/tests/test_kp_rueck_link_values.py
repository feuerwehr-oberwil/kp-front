"""The live link's shared values (app/kp_rueck_link): address, contact, people, vehicles, photos."""

import io
import json
import uuid

import httpx
import pytest
from PIL import Image
from sqlalchemy import select
from test_kp_rueck_link import (  # noqa: F401 - fixtures
    ADDRESS,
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

from app.models import Incident, KpRueckLink, Media, Personnel, PersonnelExternalIdentity

ANNA = {"name": "Muster Anna", "phone": "061 111 11 11"}
NOW = "2026-12-01T19:10:00+00:00"


def _jpeg() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (40, 30), "red").save(out, "JPEG")
    return out.getvalue()


async def _details(client, inc: str) -> dict:
    r = await client.get(f"/api/incidents/{inc}/kp-rueck-link")
    assert r.status_code == 200, r.text
    return r.json()


async def _answer(client, inc: str, field: str, value: str, take: bool) -> int:
    body = {"field": field, "value": value, "take": take}
    return (await client.post(f"/api/incidents/{inc}/kp-rueck-link/answer", json=body)).status_code


async def _connected(client, db, rueck: Rueck, **state) -> str:  # noqa: F811
    inc = await _open(client, db)
    await rueck.tick()
    await _say(client, _from_rueck(inc, state={"number": 14, "address": {"address": ADDRESS}, **state}))
    return inc


async def test_it_says_address_contact_and_who_is_present(signed_in, db_session, rueck):  # noqa: F811
    anna = Personnel(display_name="Muster Anna")
    db_session.add(anna)
    await db_session.flush()
    db_session.add(PersonnelExternalIdentity(personnel_id=anna.id, provider="divera", external_id="7"))
    inc = await _connected(signed_in, db_session, rueck)
    await _write(
        db_session,
        inc,
        reportMeta={"kontaktperson": "Probe Carla", "kontaktpersonTelefon": "061 333 33 33"},
        attendance={
            str(anna.id): {
                "status": "present",
                "displayNameSnapshot": "Muster Anna",
                "checkedInAt": "2026-12-01T18:00:00+00:00",
                "intervals": [{"from": "2026-12-01T18:00:00+00:00", "to": NOW}, {"from": NOW}],
            },
            "gast-1": {"status": "present", "displayNameSnapshot": "Gast Gerda"},
            "gast-2": {"status": "left", "displayNameSnapshot": "Weg Walter"},
        },
    )
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.address and said.contact and said.people
    assert (said.address.address, said.contact.name, said.contact.phone) == (ADDRESS, "Probe Carla", "061 333 33 33")
    assert [(p.name, p.ids) for p in said.people] == [("Muster Anna", ["divera:7"]), ("Gast Gerda", [])]
    assert said.people[0].since and said.people[0].since.isoformat() == NOW


async def test_who_is_assigned_is_shown_and_not_present(signed_in, db_session, rueck):  # noqa: F811
    anna = Personnel(display_name="Muster Anna")
    db_session.add(anna)
    await db_session.commit()
    inc = await _connected(
        signed_in, db_session, rueck, people=[{"name": "Anna Muster"}, {"name": "Neu Nora"}], vehicles=["TLF"]
    )
    seen = await _details(signed_in, inc)
    assert seen["people"] == [
        {"name": "Anna Muster", "personnel_id": str(anna.id)},
        {"name": "Neu Nora", "personnel_id": None},
    ]
    assert seen["vehicles"] == ["TLF"]
    await rueck.tick(3)
    assert rueck.got[-1].state and rueck.got[-1].state.people == []


async def test_a_contact_waits_for_the_tap_and_a_conflict_says_so(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=ANNA)
    assert (await _details(signed_in, inc))["contact"] == ANNA | {"conflict": False}
    await _write(db_session, inc, reportMeta={"kontaktperson": "Probe Carla"})
    assert (await _details(signed_in, inc))["contact"] == ANNA | {"conflict": True}

    assert await _answer(signed_in, inc, "contact", "Muster Anna|old", True) == 409
    assert await _answer(signed_in, inc, "contact", "Muster Anna|061 111 11 11", False) == 204
    assert (await _details(signed_in, inc))["contact"] is None
    await rueck.tick(3)
    said = rueck.got[-1].state
    assert said and said.refused == {"contact": "muster anna|0611111111"}


async def test_a_taken_contact_says_where_it_is_from(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=ANNA)
    assert await _answer(signed_in, inc, "contact", "Muster Anna|061 111 11 11", True) == 204
    await _write(db_session, inc, reportMeta={"kontaktperson": "Muster Anna", "kontaktpersonTelefon": "061 111 11 11"})
    seen = await _details(signed_in, inc)
    assert seen["contact"] is None and seen["contact_from_rueck_at"]


@pytest.mark.parametrize("take", [True, False])
async def test_another_address_is_a_question(signed_in, db_session, rueck, take):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    assert (await _details(signed_in, inc))["address"] is None
    there = {"address": "Teststrasse 21, 9999 Musterdorf", "lat": 47.51, "lng": 7.51}
    await _say(signed_in, _from_rueck(inc, 2, state={"address": there}))
    asked = (await _details(signed_in, inc))["address"]
    assert asked["ask"] and asked["address"] == there["address"]
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    assert row.address == ADDRESS, "nothing changes before the answer"

    assert await _answer(signed_in, inc, "address", there["address"], take) == 204
    row = await db_session.get(Incident, uuid.UUID(inc), populate_existing=True)
    shown = (await _details(signed_in, inc))["address"]
    if take:
        assert (row.address, float(row.lat)) == (there["address"], 47.51)
        assert shown is None
        assert any("Teststrasse 21" in text for text in await _rows(db_session))
    else:
        assert row.address == ADDRESS
        assert shown["address"] == there["address"] and not shown["ask"]


async def test_an_address_kept_in_kp_rueck_is_shown_as_different(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    r = await signed_in.patch(f"/api/incidents/{inc}", json={"address": "Beispielgasse 5"})
    assert r.status_code == 200, r.text
    assert (await _details(signed_in, inc))["address"] is None, "only this app changed it"
    state = {"address": {"address": ADDRESS}, "refused": {"address": "beispielgasse 5"}}
    await _say(signed_in, _from_rueck(inc, 2, state=state))
    for _ in range(2):
        shown = (await _details(signed_in, inc))["address"]
        assert shown["address"] == ADDRESS and not shown["ask"]


async def test_a_photo_comes_once_and_stays_only_when_it_was_taken(signed_in, db_session, rueck):  # noqa: F811
    used, unused, asked = uuid.uuid4(), uuid.uuid4(), []
    say = rueck._answer

    def serve(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            assert request.headers["X-Webhook-Secret"] == "s" * 32
            asked.append(request.url.path)
            return httpx.Response(200, content=_jpeg())
        return say(request)

    rueck._answer = serve
    inc = await _connected(signed_in, db_session, rueck, photos=[{"id": str(used)}, {"id": str(unused)}])
    await rueck.tick(3)
    await rueck.tick(6)
    assert sorted(asked) == sorted(f"/api/alarms/link/{CARD}/photos/{photo}" for photo in (used, unused))
    shown = (await _details(signed_in, inc))["photos"]
    assert len(shown) == 2
    media = await db_session.scalar(select(Media.id).where(Media.upload_id == f"rueck-{used}"))
    row = {"id": "j1", "t": "", "icon": "photo", "text": "", "photoUrls": [f"/api/media/{media}"]}
    r = await signed_in.post(f"/api/incidents/{inc}/journal", json={"entries": [row]})
    assert r.status_code < 300, r.text
    assert len((await _details(signed_in, inc))["photos"]) == 1

    derived = {"report_open": 1, "photos": [str(media)]}
    assert (await signed_in.put(f"/api/incidents/{inc}/kp-rueck-link/derived", json=derived)).status_code == 204
    await _say(signed_in, _from_rueck(inc, 2, state={"photos": []}))
    await rueck.tick(9)
    assert rueck.got[-1].state and rueck.got[-1].state.photos == [], "never offered back"
    assert (await db_session.scalars(select(Media.id))).all() == [media]


async def test_kp_rueck_reads_only_a_photo_the_verlauf_shows(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck)
    files = {"file": ("a.jpg", _jpeg(), "image/jpeg")}
    r = await signed_in.post(f"/api/incidents/{inc}/media", files=files, data={"kind": "photo"})
    photo = r.json()["id"]
    url, secret = f"/api/alarms/link/{inc}/photos/{photo}", {"X-Webhook-Secret": SECRET}
    assert (await signed_in.get(url, headers=secret)).status_code == 404
    await signed_in.put(f"/api/incidents/{inc}/kp-rueck-link/derived", json={"report_open": 0, "photos": [photo]})
    assert (await signed_in.get(url)).status_code in (401, 403)
    got = await signed_in.get(url, headers=secret)
    assert got.status_code == 200 and got.content[:3] == b"\xff\xd8\xff"
    await rueck.tick(3)
    assert [str(p.id) for p in rueck.got[-1].state.photos] == [photo]


async def test_released_nothing_of_kp_rueck_is_left(signed_in, db_session, rueck):  # noqa: F811
    inc = await _connected(signed_in, db_session, rueck, contact=ANNA, people=[{"name": "Muster Anna"}])
    await signed_in.post(f"/api/incidents/{inc}/kp-rueck-link", json={"released": True})
    assert await _details(signed_in, inc) is None
    link = await db_session.get(KpRueckLink, uuid.UUID(inc), populate_existing=True)
    assert json.dumps([link.in_state, link.tracks]) == "[null, null]"
