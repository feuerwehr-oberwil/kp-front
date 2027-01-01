"""Crew photos (app/api/personnel_photos): who may set one, who may see one, and when it goes."""

import base64
import io
import json
import uuid

import pypdfium2 as pdfium
import pytest
from PIL import Image
from sqlalchemy import func, select
from test_incident_link import (
    ACCESS_COOKIE,
    _mint_view_link,
    _open_atemschutz,
    _open_link,
    incident,
    link_key,
)
from test_monitor import KEY as TERMINAL_KEY
from test_standing_links import STANDING_AS_KEY, _exchange, standing_as_key

from app.auth.agent_keys import ALLOWED
from app.auth.incident_link import ATEMSCHUTZ_LINK_ALLOWED, LINK_ALLOWED, VIEW_LINK_ALLOWED
from app.models import DeploymentConfig, Personnel, PersonnelPhoto

pytestmark = pytest.mark.asyncio
__all__ = ["incident", "link_key", "standing_as_key"]  # fixtures

PHOTOS = "/api/personnel/photos"
#: what the ordinary app and the Verwaltung say with every request (src/lib/linkMode)
APP = {"X-Incident-Link": "off"}


def _picture(size=(600, 800), fmt="JPEG") -> bytes:
    """A drawn head, with a position in its metadata as a phone writes it."""
    im = Image.new("RGB", size, (90, 130, 170))
    im.paste((230, 190, 160), (size[0] // 3, size[1] // 5, size[0] * 2 // 3, size[1] // 2))
    exif = Image.Exif()
    exif[0x010E] = "GEHEIM"
    out = io.BytesIO()
    im.save(out, fmt, exif=exif, **({"comment": b"GEHEIM"} if fmt == "JPEG" else {}))
    return out.getvalue()


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _put(client, person_id, data: bytes | None = None):
    return await client.put(
        f"/api/personnel/{person_id}/photo", files={"file": ("x.jpg", data or _picture(), "image/jpeg")}
    )


@pytest.fixture
async def person(db_session):
    row = Personnel(display_name="Muster Max", is_active=True)
    db_session.add(row)
    await db_session.commit()
    return row


@pytest.fixture
async def photo(client, admin_login, person) -> str:
    """The person has a photo; nobody is signed in any more. Its base64."""
    await admin_login(client)
    assert (await _put(client, person.id)).status_code == 204
    jpeg = (await client.get(PHOTOS, headers=APP)).json()["photos"][str(person.id)]
    client.cookies.clear()
    return jpeg


async def _count(db_session) -> int:
    return await db_session.scalar(select(func.count()).select_from(PersonnelPhoto))


# --- who sets one, and what is kept of it -------------------------------------------------


async def test_the_stored_picture_is_small_square_and_without_metadata(photo):
    data = base64.b64decode(photo)
    with Image.open(io.BytesIO(data)) as im:
        assert (im.format, im.size, len(im.getexif())) == ("JPEG", (132, 132), 0)
    assert b"GEHEIM" not in data
    assert len(data) < 15_000


async def test_only_the_verwaltung_sets_and_removes_one(client, editor, person, db_session):
    assert (await _put(client, person.id)).status_code in (401, 403)
    await _login(client, editor)
    assert (await _put(client, person.id)).status_code in (401, 403)
    assert (await client.delete(f"/api/personnel/{person.id}/photo")).status_code in (401, 403)
    assert await _count(db_session) == 0


async def test_what_is_no_picture_or_nobody_is_refused(client, admin_login, person, db_session):
    await admin_login(client)
    assert (await _put(client, person.id, b"no picture")).status_code == 415
    assert (await _put(client, uuid.uuid4())).status_code == 404
    person.is_active = False
    await db_session.commit()
    assert (await _put(client, person.id)).status_code == 409
    assert await _count(db_session) == 0


# --- when it goes -------------------------------------------------------------------------


async def test_a_removed_photo_is_gone_and_the_answer_says_so(client, admin_login, person, photo, db_session):
    await admin_login(client)
    first = await client.get(PHOTOS, headers=APP)
    assert first.headers["cache-control"] == "private, no-store"
    same = {**APP, "If-None-Match": first.headers["etag"]}
    assert (await client.get(PHOTOS, headers=same)).status_code == 304
    assert (await client.delete(f"/api/personnel/{person.id}/photo")).status_code == 204
    after = await client.get(PHOTOS, headers=same)
    assert (after.status_code, after.json()) == (200, {"photos": {}})
    assert await _count(db_session) == 0


async def test_a_new_photo_changes_the_answer(client, admin_login, person, photo):
    await admin_login(client)
    etag = (await client.get(PHOTOS, headers=APP)).headers["etag"]
    assert (await _put(client, person.id, _picture((500, 500), "PNG"))).status_code == 204
    after = await client.get(PHOTOS, headers={**APP, "If-None-Match": etag})
    assert after.status_code == 200
    assert after.json()["photos"][str(person.id)] != photo


@pytest.mark.parametrize("how", ["delete", "patch", "provider"])
async def test_it_goes_when_the_person_leaves_and_does_not_come_back(client, editor, person, photo, db_session, how):
    await _login(client, editor)
    url = f"/api/personnel/{person.id}"
    if how == "delete":
        assert (await client.delete(url)).status_code == 200
    elif how == "patch":
        assert (await client.patch(url, json={"is_active": False})).status_code == 200
    else:  # the Divera, snapshot and workbook runs set the flag on the row
        person.is_active = False
        await db_session.commit()
    assert await _count(db_session) == 0
    assert (await client.patch(url, json={"is_active": True})).status_code == 200
    assert (await client.get(PHOTOS, headers=APP)).json() == {"photos": {}}


async def test_an_edit_that_still_reads_inactive_keeps_the_new_photo(client, editor, admin_login, person, db_session):
    person.is_active = False
    await db_session.commit()
    await db_session.refresh(person)
    await db_session.commit()
    await _login(client, editor)
    assert (await client.patch(f"/api/personnel/{person.id}", json={"is_active": True})).status_code == 200
    await admin_login(client)
    assert (await _put(client, person.id)).status_code == 204
    person.display_name = "Muster Moritz"  # a run that read the row before all that
    await db_session.commit()
    assert await _count(db_session) == 1


# --- who sees one -------------------------------------------------------------------------


async def test_every_signed_in_account_sees_it(client, photo, person, editor, viewer):
    for account in (editor, viewer):
        await _login(client, account)
        assert (await client.get(PHOTOS, headers=APP)).json() == {"photos": {str(person.id): photo}}


async def test_nobody_signed_in_sees_nothing(client, photo):
    assert (await client.get(PHOTOS, headers=APP)).status_code == 401
    assert (await client.get(PHOTOS, headers={**APP, "X-Capture-Token": "x"})).status_code in (401, 403)


async def test_an_alarm_link_does_not_see_it(client, photo, link_key, incident):
    await _open_link(client)
    await _closed(client, photo)


async def test_a_rapport_link_does_not_see_it(client, photo, editor, incident):
    token = await _mint_view_link(client, editor, incident)
    client.cookies.clear()
    assert (await client.post("/api/incident-link/session", json={"token": token})).status_code == 200
    await _closed(client, photo)


async def test_an_atemschutz_link_does_not_see_it(client, photo, editor, incident):
    await _open_atemschutz(client, editor, incident)
    await _closed(client, photo)


async def test_an_atemschutz_page_on_a_signed_in_phone_does_not_see_it(client, photo, editor, incident):
    await _open_atemschutz(client, editor, incident)
    await _login(client, editor)
    assert client.cookies.get(ACCESS_COOKIE)
    await _closed(client, photo, {"X-Incident-Link": "use"})


async def test_a_standing_atemschutz_link_does_not_see_it(client, photo, standing_as_key, incident):
    assert (await _exchange(client, f"s{STANDING_AS_KEY}")).status_code == 200
    await _closed(client, photo)


@pytest.mark.parametrize("kind", ["alarm", "rapport"])
async def test_a_link_opened_on_a_signed_in_phone_does_not_see_it(client, photo, editor, link_key, incident, kind):
    """Such a page answers as the phone's account, and says so by sending no mode at all."""
    token = None if kind == "alarm" else await _mint_view_link(client, editor, incident)
    await _login(client, editor)
    await _open_link(client, token)
    assert (await client.get("/api/auth/me")).json()["username"] == editor.username
    assert (await client.get(PHOTOS)).status_code == 403


async def test_the_poster_on_a_signed_in_device_does_not_see_it(client, photo, editor):
    await _login(client, editor)
    assert (await client.get(PHOTOS, headers={**APP, "X-Capture-Token": "x"})).status_code == 403


async def test_the_rapport_pdf_prints_none(client, photo, person, editor, incident):
    """The same Rapport with and without the photo in the database: no picture more, and not this one."""
    await _login(client, editor)
    payload = {
        "incident": {"title": "Brand", "id": str(incident.id)},
        "generatedAt": "01.01.2027 03:00",
        "personal": [{"name": person.display_name, "erfasst": True}],
    }
    url = f"/api/incidents/{incident.id}/report/pdf"
    pdf = await client.post(url, data={"payload": json.dumps(payload)})
    assert pdf.status_code == 200, pdf.text
    pages = pdfium.PdfDocument(pdf.content)
    assert any(person.display_name in page.get_textpage().get_text_range() for page in pages)
    assert base64.b64decode(photo) not in pdf.content
    assert (await client.delete(f"/api/personnel/{person.id}")).status_code == 200
    without = await client.post(url, data={"payload": json.dumps(payload)})
    assert pdf.content.count(b"/Subtype /Image") == without.content.count(b"/Subtype /Image")


async def test_the_wall_monitor_does_not_see_it(client, photo, db_session):
    db_session.add(DeploymentConfig(id=1, terminal_link_key=TERMINAL_KEY))
    await db_session.commit()
    assert (await client.post("/api/incident-link/session", json={"token": f"t{TERMINAL_KEY}"})).status_code == 200
    assert (await client.get(PHOTOS, headers=APP)).status_code in (401, 403)
    shown = await client.get("/api/monitor")
    assert shown.status_code == 200 and photo not in shown.text


async def _closed(client, photo: str, headers: dict | None = None) -> None:
    """The session is refused the photos, and the roster it may read carries none."""
    assert (await client.get(PHOTOS, headers=headers)).status_code == 403
    roster = await client.get("/api/personnel", headers=headers)
    assert roster.status_code == 200 and photo not in roster.text


async def test_no_link_list_names_a_photo_route():
    for allowed in (LINK_ALLOWED, VIEW_LINK_ALLOWED, ATEMSCHUTZ_LINK_ALLOWED, *ALLOWED.values()):
        assert not [path for _, path in allowed if "photo" in path]


@pytest.mark.parametrize("scope", ["read", "change"])
async def test_an_agent_key_neither_sees_nor_sets_one(client, admin_login, photo, person, db_session, scope):
    await admin_login(client)
    key = (await client.post("/api/admin/agent-keys", json={"name": "Werkzeug", "scope": scope})).json()["key"]
    client.cookies.clear()
    assert (await client.post("/api/admin/login", json={"secret": key})).status_code == 200
    assert (await client.get(PHOTOS, headers=APP)).status_code == 403
    assert (await _put(client, person.id)).status_code == 403
    assert (await client.delete(f"/api/personnel/{person.id}/photo")).status_code == 403
    assert await _count(db_session) == 1


async def test_the_poster_and_the_exports_carry_none(client, admin_login, photo, person, editor, db_session):
    """The poster's roster, the roster the app and the PDF read, the workbook, the statistics."""
    row = DeploymentConfig(
        id=1, capture_secret="poster-token-0123456789", stats_secret="stats-token-0123456789"
    )  # gitleaks:allow
    db_session.add(row)
    await db_session.commit()
    poster = await client.get("/api/capture/roster", headers={"X-Capture-Token": "poster-token-0123456789"})
    assert poster.status_code == 200 and person.display_name in poster.text
    stats = await client.get("/api/stats/incidents", headers={"X-Stats-Token": "stats-token-0123456789"})
    assert stats.status_code == 200
    await _login(client, editor)
    roster = await client.get("/api/personnel")
    await admin_login(client)
    workbook = await client.get("/api/station-workbook/export")
    assert workbook.status_code == 200
    raw = base64.b64decode(photo)
    for answer in (poster, stats, roster):
        assert photo not in answer.text and "photo" not in json.dumps(answer.json())
    import zipfile

    with zipfile.ZipFile(io.BytesIO(workbook.content)) as book:
        assert not [n for n in book.namelist() if "media" in n]
        assert all(raw not in book.read(n) for n in book.namelist())
