"""The Beilage keeps the source's time, words and pictures separate from the live Einsatz."""

import io

import pypdfium2 as pdfium
from PIL import Image

from app.offline_pdf import render_offline_pdf


def test_print_original_with_map_and_photo() -> None:
    photo = io.BytesIO()
    Image.new("RGB", (16, 8), "red").save(photo, "JPEG")
    stamp = "2026-12-21T14:06:00Z"
    payload = {
        "source": {"title": "Brand & Rauch", "address": "Übungsstrasse 12", "is_exercise": True},
        "started_at": stamp,
        "lines": [{"id": "r", "at": stamp, "text": "Hydrant <12> & Leiter"}],
        "media": [{"kind": "photo", "filename": "Bild.jpg", "rowId": "r", "createdAt": stamp}],
        "kroki": {"tiles": "", "entities": [{"kind": "note", "coord": [7.5, 47.5], "caption": "Eingang"}]},
    }
    doc = pdfium.PdfDocument(render_offline_pdf(payload, [photo.getvalue()]))
    pages = [page.get_textpage().get_text_range() for page in doc]
    assert "Übung" in pages[0] and "Brand & Rauch" in pages[0]
    assert "21.12.2026" in pages[0] and "15:06" in pages[0]
    assert "Hydrant <12> & Leiter" in pages[0]
    assert "Foto 1" in pages[0] and "Foto 1" in pages[-1]
    assert "Lagekarte" in pages[1]
    assert all(list(doc[i].get_objects(filter=[pdfium.raw.FPDF_PAGEOBJ_IMAGE])) for i in (1, 2))


def test_long_journal_never_drops_the_last_row() -> None:
    payload = {
        "source": {"title": "Beispiel"},
        "started_at": "2026-12-21T16:00:00Z",
        "lines": [{"id": str(i), "at": "17:23", "text": f"Eintrag {i}."} for i in range(201)],
        "media": [],
        "kroki": None,
    }
    doc = pdfium.PdfDocument(render_offline_pdf(payload, []))
    assert "Eintrag 200." in doc[len(doc) - 1].get_textpage().get_text_range()
