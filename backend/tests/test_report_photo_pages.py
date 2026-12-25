"""Tafel photo pages in the Rapport (docs/board-templates.md › Foto-Seiten, docs/rapport.md).

A `planPages` entry with `photo` prints the picture's page rendition (api/media · `/page`) with
the sheet's ink on top – bounded, at most MAX_PHOTO_PAGES of them, and never in silence: a pending
or missing picture prints the «Seite fehlt» line. A payload without one prints as before (the
byte-equality proof is in the PR, out/photo-a)."""

import asyncio
import io
import json
import threading
import uuid

import pypdfium2 as pdfium
import pytest
from PIL import Image

import app.storage as storage_mod
from app import kroki
from app.api import media as media_mod
from app.api.report import resolve_photo_pages
from app.models import Incident, Media
from app.report import ReportPayload, compose_report_pdf
from app.report.labels import L
from app.report.schema import MAX_PHOTO_PAGES

RED_LINE = {"kind": "draw", "pts": [[0.1, 0.5], [0.9, 0.5]], "color": "#ff0000", "width": 14}


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))


def _jpeg(w: int, h: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (128, 128, 128)).save(buf, "JPEG")
    return buf.getvalue()


def _payload(*pages: dict) -> ReportPayload:
    return ReportPayload.model_validate(
        {"incident": {"title": "Brand", "id": "i"}, "generatedAt": "05.12.2026 03:00", "planPages": list(pages)}
    )


def _text(pdf: bytes) -> str:
    doc = pdfium.PdfDocument(pdf)
    return "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))


async def _login(client, user) -> None:
    assert (await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})).status_code == 200


async def test_a_photo_page_prints_its_rendition_with_the_ink(client, editor):
    await _login(client, editor)
    inc = (await client.post("/api/incidents", json={"title": "Brand"})).json()["id"]
    up = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("plan.jpg", _jpeg(1200, 900), "image/jpeg")},
        data={"kind": "photo"},
    )
    media = up.json()["id"]
    payload = {
        "incident": {"title": "Brand", "id": inc},
        "generatedAt": "05.12.2026 03:00",
        "planPages": [{"label": "Tafel · Foto", "photo": {"media": media}, "annos": [RED_LINE]}],
    }
    r = await client.post(f"/api/incidents/{inc}/report/pdf", data={"payload": json.dumps(payload)})
    assert r.status_code == 200, r.text
    assert b"/DCTDecode" in r.content  # printed as a JPEG, not a PNG
    doc = pdfium.PdfDocument(r.content)
    pixels = list(doc[len(doc) - 1].render(scale=0.5).to_pil().convert("RGB").get_flattened_data())
    red = sum(1 for r, g, b in pixels if r > 180 and g < 80 and b < 80)
    grey = sum(1 for px in pixels if all(110 < c < 150 for c in px))
    assert red > 500, "the ink is on the printed page"
    assert grey > 50_000, "…on top of the picture"
    assert "Tafel · Foto" in _text(r.content)


def test_a_narrow_tall_picture_stays_inside_the_box():
    out = kroki.render_photo_page(_jpeg(300, 4000), [RED_LINE], None)
    box_w, box_h = kroki.PHOTO_PAGE_BOX
    assert out.width <= box_w and out.height <= box_h
    assert out.height == box_h  # fitted by its height, not grown to the box's width
    wide = kroki.render_photo_page(_jpeg(4000, 300), [], None)
    assert wide.width == box_h and wide.height <= box_w  # a landscape picture gets the box turned


@pytest.fixture
def small_pages(monkeypatch):
    """A tenth of the printed size, for the tests that count pages and read text: 20 pictures at
    the real one took 12 s each time. Its size on paper is the test above."""
    monkeypatch.setattr(kroki, "PHOTO_PAGE_BOX", tuple(side // 10 for side in kroki.PHOTO_PAGE_BOX))


@pytest.mark.usefixtures("small_pages")
def test_more_than_the_maximum_prints_the_maximum_and_one_line(monkeypatch):
    rendered = 0
    real = kroki.render_photo_page

    def counting(*args, **kwargs):
        nonlocal rendered
        rendered += 1
        return real(*args, **kwargs)

    monkeypatch.setattr(kroki, "render_photo_page", counting)
    pages = [{"label": f"Tafel · Foto {i}", "photo": {"media": f"m{i}"}} for i in range(1, 26)]
    pdf = compose_report_pdf(_payload(*pages), {}, {}, {f"m{i}": _jpeg(80, 60) for i in range(1, 26)})
    assert rendered == MAX_PHOTO_PAGES
    text = _text(pdf)
    assert f"Tafel · Foto {MAX_PHOTO_PAGES}" in text
    assert "5 weitere Foto-Seiten nicht gedruckt (max. 20)." in text
    assert f"Tafel · Foto {MAX_PHOTO_PAGES + 1}" not in text  # the line is no page of its own


@pytest.mark.usefixtures("small_pages")
def test_the_omitted_line_is_a_label(monkeypatch):
    # sweep 03.12.2026, sign-off 8 block 14: the line is one of the Rapport's labels, not compose's own
    monkeypatch.setitem(L, "photoPagesOmitted", "Ohne {n} von mehr als {max} Foto-Seiten.")
    n = MAX_PHOTO_PAGES + 1
    pages = [{"label": f"Tafel · Foto {i}", "photo": {"media": f"m{i}"}} for i in range(1, n + 1)]
    pdf = compose_report_pdf(_payload(*pages), {}, {}, {f"m{i}": _jpeg(8, 6) for i in range(1, n + 1)})
    assert f"Ohne 1 von mehr als {MAX_PHOTO_PAGES} Foto-Seiten." in _text(pdf)


def test_a_pending_or_missing_picture_prints_the_placeholder():
    pdf = compose_report_pdf(
        _payload(
            {"label": "Tafel · Foto", "photo": {}},
            {"label": "Tafel · Foto 2", "photo": {"media": "gone"}},
        ),
        {},
    )
    text = _text(pdf)
    assert "Seite «Tafel · Foto» konnte nicht gedruckt werden." in text
    assert "Seite «Tafel · Foto 2» konnte nicht gedruckt werden." in text


async def test_another_einsatz_picture_is_refused_under_a_scope(client, editor, viewer):
    await _login(client, editor)
    other = (await client.post("/api/incidents", json={"title": "Anderer"})).json()["id"]
    up = await client.post(
        f"/api/incidents/{other}/media", files={"file": ("p.jpg", _jpeg(40, 30), "image/jpeg")}, data={"kind": "photo"}
    )
    inc = (await client.post("/api/incidents", json={"title": "Brand"})).json()["id"]
    payload = {
        "incident": {"title": "Brand", "id": inc},
        "generatedAt": "05.12.2026 03:00",
        "planPages": [{"label": "Tafel · Foto", "photo": {"media": up.json()["id"]}}],
    }
    await _login(client, viewer)
    r = await client.post(f"/api/incidents/{inc}/report/pdf", data={"payload": json.dumps(payload)})
    assert r.status_code == 403, r.text


def test_a_long_caption_keeps_the_picture_on_its_sheet():
    def pages(caption: str, w: int, h: int) -> int:
        page = {"label": "Tafel · Foto", "caption": caption, "photo": {"media": "m"}, "annos": [RED_LINE]}
        return len(pdfium.PdfDocument(compose_report_pdf(_payload(page), {}, {}, {"m": _jpeg(w, h)})))

    long = "Brand Mehrfamilienhaus Hauptstrasse 4, Treppenhaus Ost, Fluchtplan 2. OG · Erstellt 03:14 " * 4
    for w, h in ((600, 900), (900, 600)):
        assert pages(long, w, h) == pages("Erstellt 03:14", w, h)


def test_a_payload_without_a_photo_page_keeps_its_archive_fingerprint():
    """The Einsatz-Ablage fingerprints the payload's JSON (incident_archive · fingerprint): a plan
    page must dump as it did on main, without a `photo` key."""
    assert '"photo"' not in _payload({"label": "Tafel · Skizze", "blankAspect": 0.7}).model_dump_json()


async def _photo_on(db, incident_id: uuid.UUID, data: bytes) -> Media:
    key = storage_mod.new_key(f"media/{incident_id}", ".jpg")
    storage_mod.put_bytes(key, data)
    media = Media(incident_id=incident_id, kind="photo", storage_key=key, content_type="image/jpeg")
    db.add(media)
    await db.commit()
    return media


async def test_a_picture_left_out_is_left_out_of_the_payload_too(db_session):
    """A reprint that gets the picture must not look like the placeholder copy the Ablage kept."""
    inc = Incident(title="Brand", source="manual", status="offen")
    db_session.add(inc)
    await db_session.commit()
    ok = await _photo_on(db_session, inc.id, _jpeg(80, 60))
    data = _payload(
        {"label": "Tafel · Foto", "photo": {"media": str(ok.id)}},
        {"label": "Tafel · Foto 2", "photo": {"media": str(uuid.uuid4())}},  # gone
    )
    pages = await resolve_photo_pages(db_session, data)
    assert list(pages) == [str(ok.id)]
    assert [pp.photo.media for pp in data.planPages if pp.photo] == [str(ok.id), None]


async def test_a_stalled_render_costs_one_wait_not_one_per_page(db_session, monkeypatch):
    inc = Incident(title="Brand", source="manual", status="offen")
    db_session.add(inc)
    await db_session.commit()
    photos = [await _photo_on(db_session, inc.id, _jpeg(80, 60)) for _ in range(3)]
    release = threading.Event()
    renders = 0

    def stalled(source: str, dest: str) -> None:
        nonlocal renders
        renders += 1
        release.wait(5)

    monkeypatch.setattr(media_mod, "_render_page", stalled)
    monkeypatch.setattr(media_mod, "_THUMB_WAIT_S", 0.2)
    data = _payload(*({"label": f"Tafel · Foto {i}", "photo": {"media": str(p.id)}} for i, p in enumerate(photos)))
    try:
        assert await resolve_photo_pages(db_session, data) == {}
        assert renders == 1
    finally:
        release.set()
        await asyncio.gather(*media_mod._thumb_jobs.values())
