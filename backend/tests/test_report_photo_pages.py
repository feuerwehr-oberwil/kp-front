"""Tafel photo pages in the Rapport (docs/board-templates.md › Foto-Seiten, docs/rapport.md).

A `planPages` entry with `photo` prints the picture's page rendition (api/media · `/page`) with
the sheet's ink on top – bounded, at most MAX_PHOTO_PAGES of them, and never in silence: a pending
or missing picture prints the «Seite fehlt» line. A payload without one prints as before (the
byte-equality proof is in the PR, out/photo-a)."""

import io
import json

import pypdfium2 as pdfium
import pytest
from PIL import Image

import app.storage as storage_mod
from app import kroki
from app.report import ReportPayload, compose_report_pdf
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
    assert f"Tafel · Foto {MAX_PHOTO_PAGES + 2}" not in text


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
