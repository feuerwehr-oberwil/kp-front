"""The original of an offline Einsatz becomes a Beilage of the Einsatz it belongs to.

`POST /api/incidents/{id}/offline-attachment` (app/api/offline_attachment): one system Verlauf
row links a PDF and a ZIP of the original, and nothing merges. The same original again gets the
first answer. One id is an Einsatz or a Beilage, never both. A target that is closed or no
longer matches is refused, and a refusal leaves no row and no file.
"""

import hashlib
import io
import json
import pathlib
import uuid
import zipfile
from datetime import UTC, datetime, timedelta

import anyio
import pypdfium2 as pdfium
import pytest
from PIL import Image
from sqlalchemy import func, select

import app.storage as storage_mod
from app import image_safety, offline_pdf
from app.api import media as media_mod
from app.api import offline_attachment
from app.models import Incident, Media
from tests.conftest import _make_user

ALARM_AT = datetime(2026, 12, 21, 13, 3, tzinfo=UTC)
OPENED_AT = (ALARM_AT - timedelta(minutes=2)).isoformat()
PLACE = {"address": "Teststrasse 2", "lat": 47.5, "lng": 7.6}
OFFLINE = {"X-Create-Offline": "1"}
PDF = b"%PDF-1.4 Beilage"
RENDER = offline_pdf.render_offline_pdf


def _jpeg() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (16, 8), "red").save(buf, "JPEG")
    return buf.getvalue()


JPEG = _jpeg()


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch) -> pathlib.Path:
    """Point the storage root at a per-test tmp dir so tests never touch data/storage."""
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))
    return tmp_path


@pytest.fixture(autouse=True)
def rendered(monkeypatch) -> list[tuple[dict, list[bytes]]]:
    """Every call of the PDF renderer. The PDF itself is tests/test_offline_pdf.py's subject:
    a stand-in keeps these tests off the map tiles."""
    calls: list[tuple[dict, list[bytes]]] = []

    def render(payload: dict, files: list[bytes]) -> bytes:
        calls.append((payload, files))
        return PDF

    monkeypatch.setattr(offline_pdf, "render_offline_pdf", render)
    return calls


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200
    client.headers["X-Create-Owner"] = str(user.id)  # as the tablet sends it with every create


async def _alarm(db, **over) -> Incident:
    """The Einsatz an alarm opened on the server while the tablet was offline."""
    inc = Incident(
        **{
            "source": "divera",
            "divera_id": 142,
            "title": "Brand Dachstock",
            "started_at": ALARM_AT,
            "status": "offen",
            "auto_opened": True,
            **PLACE,
            **over,
        }
    )
    db.add(inc)
    await db.commit()
    return inc


def _original(owner, *, source: dict | None = None, **over) -> dict:
    """What the tablet kept of its offline Einsatz: one Verlauf row with one photo."""
    return {
        "source": {"id": str(uuid.uuid4()), "title": "Brand Dachstock", "started_at": OPENED_AT, **PLACE}
        | (source or {}),
        "owner": str(owner.id),
        "started_at": OPENED_AT,
        "workspace": {"schemaVersion": 3, "entities": [{"id": "e1", "coord": [7.6, 47.5]}]},
        "journal": [{"id": "r1", "t": "14:01", "at": OPENED_AT, "icon": "note", "text": "Wasserbezug ab Hydrant 12"}],
        "audit": {"pending": [{"client_id": "op1"}]},
        # a name that would leave the ZIP if it were used as a path
        "media": [{"rowId": "r1", "kind": "photo", "filename": "../../foto.jpg", "createdAt": OPENED_AT, "rev": "1"}],
        "lines": [{"id": "r1", "at": OPENED_AT, "text": "Wasserbezug ab Hydrant 12"}],
        "kroki": None,
        **over,
    }


async def _file(client, target, body: dict, *files: bytes | tuple[bytes, str]):
    """Send the original the way the tablet does: the files in `media` order, then the JSON."""
    parts = [
        ("files", (f"datei-{n}", *(part if isinstance(part, tuple) else (part, "image/jpeg"))))
        for n, part in enumerate(files)
    ]
    return await client.post(
        f"/api/incidents/{target}/offline-attachment", files=[*parts, ("payload", (None, json.dumps(body)))]
    )


async def _publish(client, body: dict, target):
    """«Als eigenen Einsatz synchronisieren»: the publish that names the match it compared."""
    return await client.post(
        "/api/incidents", json=body["source"], headers=OFFLINE | {"X-Create-Reviewed": str(target)}
    )


async def _beilagen(client, target) -> list[dict]:
    """The Verlauf rows of `target` that link files."""
    rows = (await client.get(f"/api/incidents/{target}/journal")).json()["entries"]
    return [entry["row"] for entry in rows if entry["row"].get("files")]


async def _stored(db, root: pathlib.Path) -> tuple[int, int]:
    """(Media rows, files in storage) – what a refusal must leave at zero."""
    rows = await db.scalar(select(func.count()).select_from(Media))
    return rows, len([p for p in root.rglob("*") if p.is_file() and ".kp-backup" not in p.parts])


async def _ids(db) -> set[str]:
    return {str(i) for i in (await db.execute(select(Incident.id))).scalars()}


async def test_original_becomes_one_verlauf_row_with_a_pdf_and_a_zip(client, editor, db_session, rendered):
    await _login(client, editor)
    target = await _alarm(db_session)
    untouched = select(Incident.workspace_rev, Incident.map_workspace_json, Incident.updated_at)
    before = (await db_session.execute(untouched)).one()
    body = _original(editor)

    r = await _file(client, target.id, body, JPEG)

    assert r.status_code == 201, r.text
    assert r.json() == {"source_id": body["source"]["id"], "incident_id": str(target.id)}
    journal = (await client.get(f"/api/incidents/{target.id}/journal")).json()["entries"]
    assert len(journal) == 1, "ONE Verlauf row, and no row of the original merged in"
    row = journal[0]["row"]
    assert row["text"] == "Original des offline erfassten Einsatzes «Brand Dachstock» als Beilage gesichert"
    pdf, archive = row["files"]
    assert (pdf["name"], archive["name"]) == ("Original Brand Dachstock.pdf", "Original Brand Dachstock.zip")
    assert archive["url"] == f"/api/media/{body['source']['id']}"

    served = await client.get(pdf["url"])
    assert (served.content, served.headers["content-type"]) == (PDF, "application/pdf")
    assert served.headers["content-disposition"].startswith("attachment")
    with zipfile.ZipFile(io.BytesIO((await client.get(archive["url"])).content)) as zipped:
        assert sorted(zipped.namelist()) == ["dateien/001.jpg", "manifest.json", "original.json"]
        assert zipped.read("dateien/001.jpg") == JPEG
        # the device's record as it came, without what the device only displayed
        assert json.loads(zipped.read("original.json")) == {
            k: v for k, v in body.items() if k not in ("lines", "kroki")
        }
        assert json.loads(zipped.read("manifest.json"))["files"] == [
            {
                "file": "dateien/001.jpg",
                "content_type": "image/jpeg",
                "bytes": len(JPEG),
                "sha256": hashlib.sha256(JPEG).hexdigest(),
                "media": body["media"][0],
            }
        ]
    assert rendered == [(body, [JPEG])], "the PDF gets the JSON as it came and the media bytes"

    # nothing merged: no second Einsatz, the target's workspace as it was
    assert await _ids(db_session) == {str(target.id)}
    assert (await db_session.execute(untouched)).one() == before
    events = (await client.get(f"/api/incidents/{target.id}/events")).json()
    assert [(e["op_type"], e["payload_json"]["source_id"]) for e in events] == [
        ("incident.attach", body["source"]["id"])
    ]
    # read-only: no device can correct the row
    patch = {"id": "p1", "t": "", "icon": "note", "text": "", "patchOf": row["id"], "textEdit": "anders"}
    assert (await client.post(f"/api/incidents/{target.id}/journal", json={"entries": [patch]})).status_code == 422


async def test_a_title_the_database_cannot_store_is_filed_without_the_character(client, editor, db_session, rendered):
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor, source={"title": "Brand\x00 \ud83dDachstock"})
    r = await _file(client, target.id, body, JPEG)
    assert r.status_code == 201, r.text
    [row] = await _beilagen(client, target.id)
    assert row["text"] == "Original des offline erfassten Einsatzes «Brand Dachstock» als Beilage gesichert"
    kept = zipfile.ZipFile(io.BytesIO((await client.get(row["files"][1]["url"])).content))
    assert any(json.dumps(body["source"]["title"])[1:-1].encode() in kept.read(name) for name in kept.namelist())


async def test_the_same_original_again_gets_the_first_answer(client, editor, db_session, rendered, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor)
    first = await _file(client, target.id, body, JPEG)
    assert first.status_code == 201, first.text

    # The answer comes before the match: the Einsatz was closed meanwhile.
    assert (await client.patch(f"/api/incidents/{target.id}", json={"is_archived": True})).status_code == 200
    # The device renders the display rows and the Kroki again: they are not the original.
    redrawn = body | {"lines": [{"id": "r1", "at": "14:01", "text": "anders dargestellt"}], "kroki": {"zoom": 17}}
    for retry in (body, redrawn):
        again = await _file(client, target.id, retry, JPEG)
        assert (again.status_code, again.json()) == (201, first.json())

    assert len(rendered) == 1
    assert len(await _beilagen(client, target.id)) == 1
    assert await _stored(db_session, isolated_storage) == (2, 2)


async def test_another_original_under_the_same_id_is_refused(client, editor, db_session, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)
    elsewhere = await _alarm(db_session, divera_id=143)
    body = _original(editor)
    assert (await _file(client, target.id, body, JPEG)).status_code == 201

    more_rows = body | {"journal": [*body["journal"], {"id": "r2", "t": "14:09", "icon": "note", "text": "Später"}]}
    for goal, retry, photo in (
        (target, more_rows, JPEG),  # the tablet kept writing
        (target, body, JPEG + b"another picture"),
        (elsewhere, body, JPEG),  # the same original for another Einsatz
    ):
        refused = await _file(client, goal.id, retry, photo)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"] | {"message": ""} == {
            "code": "offline_attached",
            "message": "",
            "incident_id": str(target.id),
        }

    # another editor who sends the same original as their own
    other = await _make_user(db_session, username="cmd2", role="editor")
    await _login(client, other)
    assert (await _file(client, target.id, body | {"owner": str(other.id)}, JPEG)).status_code == 409
    assert await _beilagen(client, elsewhere.id) == []
    assert await _stored(db_session, isolated_storage) == (2, 2)


async def test_only_the_editor_who_opened_it_files_the_original(
    client, editor, viewer, db_session, rendered, isolated_storage
):
    target = await _alarm(db_session)
    body = _original(editor)
    assert (await _file(client, target.id, body, JPEG)).status_code == 401

    el = await _make_user(db_session, username="el", role="el")
    for reader in (viewer, el):
        await _login(client, reader)
        assert (await _file(client, target.id, body | {"owner": str(reader.id)}, JPEG)).status_code == 403
    # another editor signed in on the tablet that holds the original
    await _login(client, await _make_user(db_session, username="cmd2", role="editor"))
    assert (await _file(client, target.id, body, JPEG)).status_code == 403

    assert rendered == []
    assert await _stored(db_session, isolated_storage) == (0, 0)


async def test_a_target_that_no_longer_matches_is_refused_with_the_current_matches(
    client, editor, db_session, rendered, isolated_storage
):
    await _login(client, editor)
    stale = [
        await _alarm(db_session, is_archived=True),
        await _alarm(db_session, divera_id=143, lat=47.503, lng=7.6),  # ~330 m north
        await _alarm(db_session, divera_id=144, started_at=ALARM_AT - timedelta(hours=5)),
        await _alarm(db_session, divera_id=145, is_exercise=True),
    ]
    running = await _alarm(db_session, divera_id=146)
    body = _original(editor)

    for target in stale:
        refused = await _file(client, target.id, body, JPEG)
        assert refused.status_code == 409, refused.text
        detail = refused.json()["detail"]
        assert (detail["code"], [m["id"] for m in detail["matches"]]) == ("stale_match", [str(running.id)])
    missing = await _file(client, uuid.uuid4(), body, JPEG)
    assert missing.status_code == 409
    assert missing.json()["detail"]["code"] == "stale_match"

    assert rendered == [], "refused before the PDF is rendered"
    assert await _stored(db_session, isolated_storage) == (0, 0)


async def test_retry_after_the_kp_deletes_the_exercise_returns_the_choice(client, editor, db_session):
    await _login(client, editor)
    target = await _alarm(db_session, is_exercise=True, exercise_since_creation=True)
    body = _original(editor, source={"is_exercise": True})
    assert (await _file(client, target.id, body, JPEG)).status_code == 201
    assert (await client.delete(f"/api/incidents/{target.id}")).status_code == 204
    retry = await _file(client, target.id, body, JPEG)
    assert retry.status_code == 409, retry.text
    assert retry.json()["detail"]["code"] == "stale_match"
    assert retry.json()["detail"]["matches"] == []


async def test_an_address_without_a_coordinate_is_geocoded_like_a_publish(client, editor, db_session, monkeypatch):
    places = {"Teststrasse 2": (47.5, 7.6), "Fernweg 9": (47.6, 7.7)}

    async def geocoder(address: str) -> tuple[float, float] | None:
        return places.get(address)

    monkeypatch.setattr(offline_attachment, "geocode", geocoder)
    await _login(client, editor)
    # another street line at the alarm's coordinate: only the geocoded position can match
    target = await _alarm(db_session, address="Hauptstrasse 1")

    far = _original(editor, source={"address": "Fernweg 9", "lat": None, "lng": None})
    assert (await _file(client, target.id, far, JPEG)).json()["detail"]["code"] == "stale_match"
    near = _original(editor, source={"address": "Teststrasse 2", "lat": None, "lng": None})
    assert (await _file(client, target.id, near, JPEG)).status_code == 201


async def test_a_retry_sees_a_receipt_that_arrives_during_geocoding(
    client, editor, db_session, monkeypatch, isolated_storage
):
    """The first request commits and the target closes while the tablet retries."""
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor, source={"lat": None, "lng": None})
    pending = [body]

    async def geocoder(address: str) -> tuple[float, float]:
        if pending:
            filed = await _file(client, target.id, pending.pop(), JPEG)
            assert filed.status_code == 201
            assert (await client.patch(f"/api/incidents/{target.id}", json={"is_archived": True})).status_code == 200
        return 47.5, 7.6

    monkeypatch.setattr(offline_attachment, "geocode", geocoder)
    retry = await _file(client, target.id, body, JPEG)
    assert retry.status_code == 201, retry.text
    assert retry.json() == {"source_id": body["source"]["id"], "incident_id": str(target.id)}
    assert await _stored(db_session, isolated_storage) == (2, 2)


async def test_a_filed_original_is_never_published(client, editor, db_session):
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor)
    assert (await _file(client, target.id, body, JPEG)).status_code == 201

    for publish in (await _publish(client, body, target.id), await client.post("/api/incidents", json=body["source"])):
        assert publish.status_code == 409, publish.text
        detail = publish.json()["detail"]
        assert (detail["code"], detail["incident_id"]) == ("offline_attached", str(target.id))
    assert await _ids(db_session) == {str(target.id)}


async def test_a_published_einsatz_is_never_filed(client, editor, db_session, rendered, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor)
    assert (await _publish(client, body, target.id)).status_code == 201

    refused = await _file(client, target.id, body, JPEG)

    assert refused.status_code == 409, refused.text
    detail = refused.json()["detail"]
    assert (detail["code"], detail["incident_id"]) == ("offline_published", body["source"]["id"])
    assert rendered == []
    assert await _stored(db_session, isolated_storage) == (0, 0)


@pytest.mark.parametrize(
    ("meanwhile", "answer", "left"),
    [
        ("closed", (409, "stale_match"), (0, 0)),
        ("published", (409, "offline_published"), (0, 0)),
        ("filed", (201, None), (2, 2)),  # the twin's Beilage stands, this request's files are given back
        ("filed_before_failure", (201, None), (2, 2)),
    ],
)
async def test_what_commits_during_the_render_decides(
    client, editor, db_session, monkeypatch, isolated_storage, meanwhile, answer, left
):
    """The PDF renders for seconds and no lock is held meanwhile. A close, a publish of the
    same Einsatz or a twin of the request commits in that gap – a request that held the create
    lock there would block the publish and this test."""
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor)

    async def closed() -> None:
        assert (await client.patch(f"/api/incidents/{target.id}", json={"is_archived": True})).status_code == 200

    async def published() -> None:
        assert (await _publish(client, body, target.id)).status_code == 201

    async def filed() -> None:
        assert (await _file(client, target.id, body, JPEG)).status_code == 201

    gap = [{"closed": closed, "published": published, "filed": filed, "filed_before_failure": filed}[meanwhile]]

    def render(payload: dict, files: list[bytes]) -> bytes:
        if gap:
            anyio.from_thread.run(gap.pop())
            if meanwhile == "filed_before_failure":
                raise ValueError("PDF failed after the other request committed")
        return PDF

    monkeypatch.setattr(offline_pdf, "render_offline_pdf", render)

    r = await _file(client, target.id, body, JPEG)

    code = r.json()["detail"]["code"] if r.status_code != 201 else None
    assert (r.status_code, code) == answer, r.text
    assert await _stored(db_session, isolated_storage) == left
    assert len(await _beilagen(client, target.id)) == left[0] // 2


@pytest.mark.parametrize(
    ("files", "status"),
    [
        ((), 422),  # the photo is missing
        ((JPEG, JPEG), 422),  # a file no `media` entry describes
        (((b"", "image/jpeg"),), 422),  # an empty file
        (((b"<script>", "text/html"),), 415),  # a type no upload may have
        ((JPEG[:24],), 415),  # JPEG signature with an incomplete header
        (((b"not a picture", "image/jpeg"),), 415),  # labelled as a picture, but none
    ],
)
async def test_incomplete_or_unsafe_media_is_refused(
    client, editor, db_session, rendered, isolated_storage, files, status
):
    await _login(client, editor)
    target = await _alarm(db_session)

    refused = await _file(client, target.id, _original(editor), *files)

    assert refused.status_code == status, refused.text
    assert rendered == []
    assert await _stored(db_session, isolated_storage) == (0, 0)


async def test_photo_pixel_limit_before_render(client, editor, db_session, monkeypatch, isolated_storage, rendered):
    await _login(client, editor)
    target = await _alarm(db_session)
    monkeypatch.setattr(image_safety, "MAX_JPEG_PIXELS", 100)
    refused = await _file(client, target.id, _original(editor), JPEG)
    assert refused.status_code == 413, refused.text
    assert rendered == []
    assert await _stored(db_session, isolated_storage) == (0, 0)


async def test_size_caps(client, editor, db_session, monkeypatch, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)

    # A busy Tafel: more than the 1 MiB a form field holds by default.
    busy = _original(editor, workspace={"board": "x" * (2 * 1024 * 1024)})
    assert (await _file(client, target.id, busy, JPEG)).status_code == 201

    body = _original(editor)
    with monkeypatch.context() as smaller:
        smaller.setattr(offline_attachment, "MAX_PAYLOAD_BYTES", 512)
        assert (await _file(client, target.id, body, JPEG)).status_code == 413
    # the files alone are over the cap of a stored file – and the ZIP is, once the JSON joins them
    for cap in (len(JPEG) - 1, len(JPEG)):
        monkeypatch.setattr(media_mod, "MAX_UPLOAD_BYTES", cap)
        rejected = await _file(client, target.id, body, JPEG)
        assert rejected.status_code == 413
        assert rejected.json()["detail"]["code"] == "offline_not_filed"

    assert await _stored(db_session, isolated_storage) == (2, 2), "only the busy Tafel's Beilage"


async def test_a_failed_pdf_write_removes_the_zip(client, editor, db_session, monkeypatch, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)

    async def fail_write(key: str, data: bytes) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(storage_mod, "aput_bytes", fail_write)
    with pytest.raises(OSError, match="disk full"):
        await _file(client, target.id, _original(editor), JPEG)
    assert await _stored(db_session, isolated_storage) == (0, 0)


async def test_a_failed_pdf_files_nothing(client, editor, db_session, monkeypatch, isolated_storage):
    await _login(client, editor)
    target = await _alarm(db_session)
    body = _original(editor)

    def broken(payload: dict, files: list[bytes]) -> bytes:
        raise ValueError("Bild fehlt in der Beilage")

    monkeypatch.setattr(offline_pdf, "render_offline_pdf", broken)
    failed = await _file(client, target.id, body, JPEG)

    assert failed.status_code == 500
    assert failed.json()["detail"] == {
        "code": "offline_not_filed",
        "message": "Beilage-PDF konnte nicht erstellt werden.",
        "source_id": body["source"]["id"],
        "incident_id": str(target.id),
    }
    assert await _stored(db_session, isolated_storage) == (0, 0)
    assert await _beilagen(client, target.id) == []


async def test_the_stored_pdf_is_the_renderers(client, editor, db_session, monkeypatch):
    """One pass through app/offline_pdf itself: the contract between the route and the renderer."""
    monkeypatch.setattr(offline_pdf, "render_offline_pdf", RENDER)
    await _login(client, editor)
    target = await _alarm(db_session)

    assert (await _file(client, target.id, _original(editor), JPEG)).status_code == 201

    pdf = (await _beilagen(client, target.id))[0]["files"][0]
    pages = [
        page.get_textpage().get_text_range() for page in pdfium.PdfDocument((await client.get(pdf["url"])).content)
    ]
    assert "Wasserbezug ab Hydrant 12" in pages[0]
    assert "Foto 1" in pages[-1]
