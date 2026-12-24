"""The server prints a signature only when the stored one was made for exactly this Rapport
(app/report/signed_part.py). The app's half is pinned in src/lib/reportSignature.test.ts, against
the same examples (app/data/report_signed_part.json)."""

import json
import uuid
from pathlib import Path

import pypdfium2 as pdfium
import pytest

from app import report
from app.config import settings
from app.models import Incident
from app.report.schema import HandoverSignatureIn, SignatureIn
from app.report.signed_part import (
    alarm_is_signed,
    handover_hash,
    held_handover_signature,
    held_signatures,
    signed_part_hash,
)

RULES = json.loads((Path(report.__file__).parents[1] / "data" / "report_signed_part.json").read_text("utf-8"))
STROKES = {"w": 1000, "h": 300, "d": [[10, 200, 60, 120, 120, 210, 200, 150]]}
#: what a request says a signature looks like – never what prints
SENT = {
    "name": "Beispiel Céline",
    "placeDate": "Musterdorf, 01.01.2020",
    "at": "01.01.2020 00:00",
    "strokes": {"w": 1000, "h": 300, "d": [[1, 1, 2, 2]]},
}


@pytest.mark.parametrize("example", RULES["examples"], ids=lambda e: e["name"])
def test_the_hash_is_the_one_the_app_makes(example):
    assert signed_part_hash(example["payload"]) == example["sha256"]


def test_the_handover_is_part_of_what_the_einsatzleiter_signs():
    """Übergabe Einsatzort prints above the signatures: a change of any of its fields is another
    signed part, so the Einsatzleiter's and the Kommandant's signatures no longer hold."""
    base = {"incident": {"title": "Brand", "id": "i1"}, "meta": {"summary": "gelöscht"}}
    handed = {
        **base,
        "meta": {**base["meta"], "uebergabeAn": "Verwaltung Musterdorf", "uebergabeZustand": "Dach gesperrt"},
    }
    hashes = {signed_part_hash(json.dumps(p)) for p in (base, handed)}
    for key, value in (
        ("uebergabeAn", "Polizei Musterdorf"),
        ("uebergabeTelefon", "061 555 01 42"),
        ("uebergabeAt", "24.12.2026 02:40"),
        ("uebergabeZustand", "Dach frei"),
    ):
        hashes.add(signed_part_hash(json.dumps({**handed, "meta": {**handed["meta"], key: value}})))
    assert len(hashes) == 6


ALARM = "Rauch im 2. OG, Person vermisst\nLift steht.\nAusrückeordnung: 1. TLF"


@pytest.mark.parametrize(
    ("text", "message"),
    [
        *((a["text"], a["message"]) for a in RULES["alarmTexts"]),
        (ALARM, None),  # an older app sends none
        (None, None),
        ("Wasser im Keller " * 200, ("Wasser im Keller " * 200)[:1999] + "…"),
        ("x" * 1998 + "\nLift steht.", "x" * 1998 + "…"),  # cut right after a line
    ],
)
def test_the_alarmmeldung_the_app_prints_is_signed(text, message):
    assert alarm_is_signed({"alarmText": text, "alarmMessage": message})


@pytest.mark.parametrize(
    "message",
    [
        "Rauch im 3. OG, Person vermisst\nLift steht.",
        "Rauch im 2. OG, Person vermisst",  # a line left out
        "Lift steht.\nRauch im 2. OG, Person vermisst",
        "Rauch im 2. OG, Person vermisst\nLift steht.\nAlles gut",
        "Rauch im 2. OG…",  # cut, but not long
    ],
)
def test_another_alarmmeldung_is_not(message):
    assert not alarm_is_signed({"alarmText": ALARM, "alarmMessage": message})


def _payload(
    inc: str,
    *,
    summary: str = "Küche gelöscht",
    signs: str = "Beispiel Céline",
    roles: tuple[str, ...] = ("el",),
    alarm: str = "Rauch im 2. OG, Person vermisst\nLift steht.",
) -> str:
    sent = [{**SENT, "role": r, "name": signs} for r in roles]
    return json.dumps(
        {
            "incident": {"title": "Brand", "id": inc},
            "meta": {"summary": summary, "alarmText": ALARM, "alarmMessage": alarm},
            "generatedAt": "15.10.2026 04:20",
            "signatures": sent,
        }
    )


def _record(scope: str, **over) -> dict:
    record = {
        "id": "s1",
        "role": "el",
        "name": "Beispiel Céline",
        "place": "Musterdorf",
        "at": "2026-10-15T02:12:00.000Z",
    }
    return {**record, "scope": scope, "strokes": STROKES, **over}


@pytest.fixture
async def signed(client, editor, db_session):
    """An Einsatz, and what its Rapport prints once `records(scope of the plain payload)` are stored."""
    assert (await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})).status_code == 200
    inc = (await client.post("/api/incidents", json={"title": "Brand"})).json()["id"]

    async def store(records) -> None:
        row = await db_session.get(Incident, uuid.UUID(inc))
        row.map_workspace_json = {"reportSignatures": records(signed_part_hash(_payload(inc)))}
        await db_session.commit()

    async def paper(**over) -> tuple[str, str]:
        r = await client.post(f"/api/incidents/{inc}/report/pdf", data={"payload": _payload(inc, **over)})
        assert r.status_code == 200, r.text
        doc = pdfium.PdfDocument(r.content)
        return "\n".join(p.get_textpage().get_text_range() for p in doc), r.headers["x-signatures-left-off"]

    return inc, store, paper


def test_the_strokes_are_the_stored_ones():
    payload = _payload("i")
    held = held_signatures(payload, [SignatureIn(role="el", **SENT)], [_record(signed_part_hash(payload))])
    assert [s.strokes.d for s in held] == [STROKES["d"]]


async def test_a_signature_that_holds_prints_as_it_is_stored(signed):
    """Name, place and time come from the record: the request can only ask for the signature."""
    _, store, paper = signed
    await store(lambda scope: [_record(scope)])
    text, left_off = await paper(signs="Jemand Anders")
    assert "Am Bildschirm unterschrieben" in text and "15.10.2026 04:12" in text and "Musterdorf, 15.10.2026" in text
    assert "Beispiel Céline" in text and "Jemand Anders" not in text and "01.01.2020" not in text
    assert left_off == ""


@pytest.mark.parametrize(
    "records",
    [
        lambda scope: [_record("0" * 64)],  # signed, and the Rapport changed since
        lambda scope: [],  # not saved yet, or never signed
        lambda scope: [_record(scope, voidedAt="2026-10-15T03:00:00.000Z", voidReason="replaced")],
        lambda scope: [_record(scope), _record("0" * 64, id="s2", at="2026-10-15T03:00:00.000Z")],  # a newer one stands
        lambda scope: [_record(scope, role="kdt")],  # another line's
        lambda scope: [_record(scope, strokes="?")],
        lambda scope: "not a list",
    ],
)
async def test_any_other_signature_leaves_the_line_empty_and_still_prints(signed, records):
    _, store, paper = signed
    await store(records)
    text, left_off = await paper()
    assert "Küche gelöscht" in text and "Am Bildschirm unterschrieben" not in text
    assert left_off == "el"


async def test_a_changed_rapport_loses_its_signature(signed):
    _, store, paper = signed
    await store(lambda scope: [_record(scope), _record(scope, id="s2", role="kdt", name="Muster Urs")])
    text, left_off = await paper(summary="Keller gelöscht", roles=("el", "kdt"))
    assert "Keller gelöscht" in text and "Am Bildschirm unterschrieben" not in text
    assert left_off == "el,kdt"


async def test_a_changed_alarmmeldung_loses_it_too(signed):
    """It is outside the hash (signatures from before it was printed), so it is held against the text."""
    _, store, paper = signed
    await store(lambda scope: [_record(scope)])
    text, left_off = await paper(alarm="Fehlalarm")
    assert "Fehlalarm" in text and "Am Bildschirm unterschrieben" not in text
    assert left_off == "el"


async def test_the_station_printer_asks_the_same(signed, client, monkeypatch):
    monkeypatch.setattr(settings, "print_agent_secret", "print-agent-secret-for-tests-0123456789")  # gitleaks:allow
    inc, store, _ = signed
    await store(lambda scope: [_record(scope)])
    for summary, left_off in (("Küche gelöscht", []), ("Keller gelöscht", ["el"])):
        r = await client.post(f"/api/incidents/{inc}/report/print", data={"payload": _payload(inc, summary=summary)})
        assert r.status_code == 200, r.text
        assert r.json()["signatures_left_off"] == left_off


async def test_an_unknown_role_is_refused_before_the_paper_is_made(signed, client):
    """The role went into a response header: a letter outside Latin-1 answered 500 after the Rapport was filed."""
    inc, _, _ = signed
    r = await client.post(f"/api/incidents/{inc}/report/pdf", data={"payload": _payload(inc, roles=("č",))})
    assert r.status_code == 422, r.text[:200]


# ── the receiver's signature under «Übergabe Einsatzort» ─────────────────────────────────────

HANDOVER = {
    "uebergabeAn": "Verwaltung Musterdorf AG, Frau Muster",
    "uebergabeTelefon": "061 555 01 42",
    "uebergabeAt": "15.10.2026 04:05",
    "uebergabeZustand": "Brand gelöscht.\n1. Dach gesperrt",
}
RECEIVER = {**SENT, "name": "Muster Sabine"}


def _handover(inc: str, *, ask: bool = True, **over: str) -> str:
    body = json.loads(_payload(inc, roles=()))
    body["meta"] |= {**HANDOVER, **over}
    return json.dumps(body | ({"handoverSignature": RECEIVER} if ask else {}))


def _receiver(scope: str, **over) -> dict:
    return {"id": "h1", "name": "Muster Sabine", "at": "2026-10-15T02:12:00.000Z", "scope": scope, **over} | (
        {} if "strokes" in over else {"strokes": STROKES}
    )


@pytest.mark.parametrize("example", RULES["handoverExamples"], ids=lambda e: e["name"])
def test_the_handover_hash_is_the_one_the_app_makes(example):
    assert handover_hash(example["payload"]) == example["sha256"]


def test_the_receiver_signs_the_handover_and_nothing_else_of_the_rapport():
    """Four values of `meta`. The Rapport around them may still be written after the receiver left."""
    base = handover_hash(_handover("i"))
    assert handover_hash(_handover("i", summary="Nachtrag: Keller ausgepumpt")) == base
    assert handover_hash(_handover("i", ask=False)) == base
    for key in HANDOVER:
        assert handover_hash(_handover("i", **{key: "anders"})) != base, key


def test_the_receiver_s_strokes_do_not_void_the_einsatzleiter():
    assert signed_part_hash(_handover("i")) == signed_part_hash(_handover("i", ask=False))


@pytest.fixture
async def handed_over(signed, db_session):
    """`signed`, with the receiver's records in place of the Rapport's."""
    inc, _, _ = signed

    async def store(records) -> None:
        row = await db_session.get(Incident, uuid.UUID(inc))
        row.map_workspace_json = {"handoverSignatures": records(handover_hash(_handover(inc)))}
        await db_session.commit()

    return inc, store


async def _paper(client, inc: str, **over) -> tuple[str, str]:
    r = await client.post(f"/api/incidents/{inc}/report/pdf", data={"payload": _handover(inc, **over)})
    assert r.status_code == 200, r.text
    doc = pdfium.PdfDocument(r.content)
    return "\n".join(p.get_textpage().get_text_range() for p in doc), r.headers["x-signatures-left-off"]


async def test_the_receiver_s_signature_prints_as_it_is_stored(handed_over, client):
    inc, store = handed_over
    await store(lambda scope: [_receiver(scope, place="Musterdorf")])
    text, left_off = await _paper(client, inc)
    assert "Am Bildschirm unterschrieben 15.10.2026 04:12" in text and "Musterdorf, 15.10.2026" in text
    assert "Muster Sabine" in text and "01.01.2020" not in text
    assert left_off == ""


@pytest.mark.parametrize(
    "records",
    [
        lambda scope: [_receiver("0" * 64)],  # signed, and the handover changed since
        lambda scope: [],  # not saved yet, or never signed
        lambda scope: [_receiver(scope, voidedAt="2026-10-15T03:00:00.000Z", voidReason="replaced")],
        lambda scope: [_receiver(scope), _receiver("0" * 64, id="h2", at="2026-10-15T03:00:00.000Z")],
        lambda scope: [_receiver(scope, strokes="?")],
        lambda scope: "not a list",
    ],
)
async def test_any_other_receiver_signature_leaves_the_line_empty_for_a_pen(handed_over, client, records):
    inc, store = handed_over
    await store(records)
    text, left_off = await _paper(client, inc)
    assert "Übergabe Einsatzort" in text and "Am Bildschirm unterschrieben" not in text
    assert left_off == "handover"


async def test_a_changed_handover_loses_the_receiver_s_signature(handed_over, client):
    inc, store = handed_over
    await store(lambda scope: [_receiver(scope)])
    text, left_off = await _paper(client, inc, uebergabeZustand="Brand gelöscht. Dach frei.")
    assert "Dach frei" in text and "Am Bildschirm unterschrieben" not in text
    assert left_off == "handover"


async def test_a_rapport_that_asks_for_no_receiver_signature_names_none_as_left_off(handed_over, client):
    inc, store = handed_over
    await store(lambda scope: [_receiver(scope)])
    text, left_off = await _paper(client, inc, ask=False)
    assert "Am Bildschirm unterschrieben" not in text and left_off == ""


def test_the_request_only_asks_the_strokes_are_the_stored_ones():
    payload = _handover("i")
    held = held_handover_signature(
        payload, HandoverSignatureIn(**RECEIVER), [_receiver(handover_hash(payload), name="Muster S.")]
    )
    assert held is not None and (held.name, held.strokes.d) == ("Muster S.", STROKES["d"])
