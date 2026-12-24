"""The sheet «Übergabeprotokoll» (24.12.2026): the receiver's own copy of «Übergabe Einsatzort».

One page for somebody outside the station: the Einsatz, the Einsatzleiter by name, the receiver,
the time, the one text, the receiver's line. Nothing else of the Rapport.
"""

from __future__ import annotations

import io
import json
import uuid

import pypdfium2 as pdfium
import pytest

from app.models import Incident
from app.report.handover import compose_handover_pdf
from app.report.schema import HandoverSheetPayload
from app.report.signed_part import handover_hash

STROKES = {"w": 1000, "h": 300, "d": [[40, 200, 120, 80, 200, 220, 300, 120, 420, 180]]}
META = {
    "alarmiertAt": "24.12.2026 00:14",
    "einsatzleiter": "Beispiel Céline",
    "uebergabeAn": "Verwaltung Musterdorf AG, Frau Muster",
    "uebergabeTelefon": "061 555 01 42",
    "uebergabeAt": "24.12.2026 02:40",
    "uebergabeZustand": "Brand gelöscht, Wohnung 2. OG nicht bewohnbar.\n1. Dach nicht betreten.\n2. Brandwache bis 06:00.",
}
SENT = {
    "name": "Jemand",
    "placeDate": "?",
    "at": "?",
    "checksum": "?",
    "strokes": {"w": 1, "h": 1, "d": [[0, 0, 1, 1]]},
}


def _body(inc: str = "i1", *, ask: bool = False, rapport: dict | None = None, **meta: str | None) -> dict:
    """What the app sends. `rapport` = more of the Rapport, as a client that sent too much would."""
    return {
        "incident": {"title": "Zimmerbrand", "id": inc, "address": "Schlossgasse 9, 9999 Musterdorf"},
        "generatedAt": "24.12.2026 02:42",
        "meta": {k: v for k, v in {**META, **meta}.items() if v is not None} | (rapport or {}),
        **({"handoverSignature": SENT} if ask else {}),
    }


def _pages(pdf: bytes) -> list[str]:
    doc = pdfium.PdfDocument(io.BytesIO(pdf))
    return [doc[i].get_textpage().get_text_range() for i in range(len(doc))]


def _compose(**over) -> list[str]:
    return _pages(compose_handover_pdf(HandoverSheetPayload.model_validate(_body(**over))))


def test_one_page_with_the_einsatz_the_receiver_the_time_and_the_text():
    pages = _compose()
    assert len(pages) == 1
    text = pages[0]
    assert text.index("Übergabeprotokoll") < text.index("Zustand und offene Gefahren") < text.index("Unterschrift")
    for said in (
        "Zimmerbrand",
        "Schlossgasse 9, 9999 Musterdorf",
        "24.12.2026 00:14",
        "Beispiel Céline",
        "Verwaltung Musterdorf AG, Frau Muster",
        "061 555 01 42",
        "24.12.2026 02:40",
        "1. Dach nicht betreten.",
        "Der Empfänger bestätigt",
        "Empfänger:",
    ):
        assert said in text, said
    assert "Am Bildschirm unterschrieben" not in text  # nobody signed on the screen: a line for a pen
    assert "Zimmerbrand · 24.12.2026 00:14" in text and "Seite 1 von 1" in text


def test_nothing_else_of_the_rapport_can_be_on_the_sheet():
    """No Personal, no crew names, no «Lehren», no Alarmmeldung – whatever a request carries."""
    rapport = {
        "lehren": "Funkdisziplin verbessern",
        "summary": "Kurzbericht nur für die Feuerwehr",
        "alarmMessage": "Rauch im 2. OG",
        "kommandant": "Muster Urs",
    }
    body = _body(rapport=rapport) | {"personal": [{"name": "Atemschutz Anna"}], "journal": [{"text": "intern"}]}
    text = "\n".join(_pages(compose_handover_pdf(HandoverSheetPayload.model_validate(body))))
    for secret in ("Funkdisziplin", "Kurzbericht", "Rauch im 2. OG", "Muster Urs", "Atemschutz Anna", "intern"):
        assert secret not in text, secret
    assert "Lehren" not in text and "Sicherheit" not in text and "Übernahme" not in text


def test_a_value_that_was_not_recorded_is_a_line_for_a_pen():
    pages = _compose(uebergabeTelefon=None, uebergabeAt=None, uebergabeZustand=None)
    assert len(pages) == 1
    assert "Telefon:" in pages[0] and "Zeit der Übergabe:" in pages[0] and "Zustand und offene Gefahren" in pages[0]


@pytest.mark.parametrize("dangers", [28, 30, 32, 34, 36, 38, 40, 60, 79])
def test_a_text_longer_than_the_sheet_runs_on_and_the_line_to_sign_keeps_its_end(dangers):
    """Never cut, never refused. Wherever the page breaks: every page says which of how many it
    is, and the page with the receiver's line also says the last dangers."""
    long = "\n".join(f"{i}. Gefahr Nummer {i} bleibt bestehen bis zur Freigabe." for i in range(1, dangers + 1))
    pages = _compose(uebergabeZustand=long)
    text = "\n".join(pages)
    assert [text.count(f"{i}. Gefahr Nummer {i} ") for i in range(1, dangers + 1)] == [1] * dangers
    assert [f"Seite {n} von {len(pages)}" in page for n, page in enumerate(pages, 1)] == [True] * len(pages)
    assert "Der Empfänger bestätigt" in pages[-1] and "Empfänger:" in pages[-1]
    assert f"{dangers}. Gefahr Nummer {dangers} " in pages[-1] and f"{dangers - 3}. Gefahr" in pages[-1]


def test_two_pages_for_a_long_handover():
    long = "\n".join(f"{i}. Gefahr Nummer {i} bleibt bestehen bis zur Freigabe." for i in range(1, 46))
    assert len(_compose(uebergabeZustand=long)) == 2


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _post(client, inc: str, body: dict):
    return await client.post(f"/api/incidents/{inc}/handover/pdf", data={"payload": json.dumps(body)})


async def test_the_route_answers_the_sheet_named_after_the_einsatz(client, editor):
    await _login(client, editor)
    inc = (await client.post("/api/incidents", json={"title": "Zimmerbrand Schlossgasse"})).json()["id"]
    r = await _post(client, inc, _body(inc))
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "application/pdf" and r.content.startswith(b"%PDF")
    assert "%C3%9Cbergabeprotokoll_Zimmerbrand_Schlossgasse.pdf" in r.headers["content-disposition"]
    assert r.headers["x-signatures-left-off"] == ""
    # no handover recorded: there is no sheet to make
    empty = _body(inc, uebergabeAn=None, uebergabeTelefon=None, uebergabeAt=None, uebergabeZustand=None)
    assert (await _post(client, inc, empty)).status_code == 422
    assert (await _post(client, inc, {"meta": META})).status_code == 422
    assert (await _post(client, str(uuid.uuid4()), _body())).status_code == 404


async def test_the_receiver_s_signature_is_the_stored_one_made_for_this_handover(client, editor, db_session):
    await _login(client, editor)
    inc = (await client.post("/api/incidents", json={"title": "Zimmerbrand"})).json()["id"]
    body = _body(inc, ask=True)
    record = {
        "id": "h1",
        "name": "Muster Sabine",
        "place": "Musterdorf",
        "at": "2026-12-24T01:41:00.000Z",
        "scope": handover_hash(json.dumps(body)),
        "strokes": STROKES,
    }
    row = await db_session.get(Incident, uuid.UUID(inc))
    row.map_workspace_json = {"handoverSignatures": [record]}
    await db_session.commit()

    r = await _post(client, inc, body)
    text = "\n".join(_pages(r.content))
    assert "Am Bildschirm unterschrieben 24.12.2026 02:41" in text and "Musterdorf, 24.12.2026" in text
    assert "Muster Sabine" in text and "Jemand" not in text
    assert r.headers["x-signatures-left-off"] == ""

    # the handover changed since: the line is empty, and the answer says so
    r = await _post(client, inc, _body(inc, ask=True, uebergabeZustand="Brand gelöscht. Dach frei."))
    text = "\n".join(_pages(r.content))
    assert r.status_code == 200 and "Am Bildschirm unterschrieben" not in text and "Muster Sabine" not in text
    assert r.headers["x-signatures-left-off"] == "handover"


async def test_a_viewer_reads_the_sheet_and_nobody_without_a_login_does(client, editor, viewer):
    await _login(client, editor)
    inc = (await client.post("/api/incidents", json={"title": "Zimmerbrand"})).json()["id"]
    await client.post("/api/auth/logout")
    assert (await _post(client, inc, _body(inc))).status_code == 401
    await _login(client, viewer)
    assert (await _post(client, inc, _body(inc))).status_code == 200
