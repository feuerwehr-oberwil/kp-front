"""Pure composer tests — no app, no DB, no event loop, so they live outside
``test_report_pdf.py`` and its module-wide ``pytest.mark.asyncio``.

Each one guards a bug that a diff cannot show and only a printer reveals: an empty sheet
between two Anhang sections, a Beilage that claimed a whole page, a roster that crashed the
composer at the page boundary.
"""

import io
import itertools

import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_c
import pytest
from PIL import Image

from app.report import ReportPayload, compose_report_pdf
from app.report.schema import HandoverSignatureIn, ReportMetaIn


def test_no_blank_page_between_kroki_and_beilagen():
    """⚠️ Every Anhang section opens with a page break AND closes by switching back, so two
    adjacent ones ejected a sheet carrying nothing but the footer — and a rapport ending on the
    Kroki or the Beilagen ended on one. Invisible in a diff, obvious on the printer."""

    def png(w: int, h: int) -> bytes:
        b = io.BytesIO()
        Image.new("RGB", (w, h), (210, 215, 225)).save(b, "PNG")
        return b.getvalue()

    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Blank-Page-Probe", "id": "p"},
            "generatedAt": "07.08.2026 01:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            # a real Kroki page with no network: an unknown tile host prints the grey base
            "kroki": {
                "tiles": "https://tiles.invalid/{z}/{x}/{y}.png",
                "entities": [{"coord": [7.55, 47.51], "symbol": "VKF Feuer"}],
            },
            "attachments": [{"url": "/api/media/a1", "caption": "Ausweis"}],
        }
    )
    pdf = compose_report_pdf(payload, {"photo:/api/media/a1": png(1200, 1600)})

    doc = pdfium.PdfDocument(pdf)
    # a page is "blank" when the only thing on it is the «n / m» footer
    blanks = [i for i in range(len(doc)) if len(doc[i].get_textpage().get_text_range().strip()) < 12]
    assert not blanks, f"blank page(s) at {blanks} of {len(doc)}"


def test_beilagen_plates_share_a_page():
    """Capped plates FLOW — a full-page plate each turned four photos into four sheets. Four also
    go TWO-UP: at 62 % width a single column of plates left the right half of every page empty."""

    def png() -> bytes:
        b = io.BytesIO()
        Image.new("RGB", (1200, 1600), (200, 210, 200)).save(b, "PNG")
        return b.getvalue()

    urls = [f"/api/media/a{i}" for i in range(4)]
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Beilagen-Probe", "id": "p"},
            "generatedAt": "07.08.2026 01:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "attachments": [{"url": u, "caption": f"Bild {i}"} for i, u in enumerate(urls)],
        }
    )
    pdf = compose_report_pdf(payload, {f"photo:{u}": png() for u in urls})
    # 4 photos, two-up: the form page + ONE Beilagen page — not four sheets, and no longer two
    assert len(pdfium.PdfDocument(pdf)) == 2


def test_a_roster_longer_than_a_page_still_composes():
    """⚠️ The two-up columns are sub-tables, and a sub-table cannot split: put both halves in
    ONE outer row and a 120-person roster raises a LayoutError that sinks the whole rapport."""

    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Grosse Wehr", "id": "p"},
            "generatedAt": "07.08.2026 01:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "personal": [
                {"name": f"Person {i:03d}", "erfasst": True, "von": "19:12", "bis": "21:40"} for i in range(120)
            ],
        }
    )
    assert len(pdfium.PdfDocument(compose_report_pdf(payload, {}))) >= 2


def _text(pdf: bytes, page: int = 0) -> str:
    return pdfium.PdfDocument(pdf)[page].get_textpage().get_text_range()


def test_an_uebung_says_so_on_the_paper():
    """An Übung is excluded from the statistics, so a drill rapport that reads like a real
    deployment is a record that contradicts the numbers. Nothing else on the sheet tells them
    apart — the marker rides above the title, before anything else is read."""
    base = {
        "incident": {"title": "Zimmerbrand", "id": "i", "type": "Brand"},
        "generatedAt": "07.08.2026 09:00",
        "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
    }
    real = compose_report_pdf(ReportPayload.model_validate(base), {})
    drill = compose_report_pdf(
        ReportPayload.model_validate({**base, "incident": {**base["incident"], "isExercise": True}}), {}
    )
    assert "ÜBUNG" not in _text(real)
    assert "ÜBUNG" in _text(drill)


def test_the_einsatz_category_is_labelled_as_one():
    """`incident.type` is the wizard's «Kategorie»; the Stichwort is the title above the box.
    The details box called the category «Stichwort», which named the wrong field."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i", "type": "Brand"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "Kategorie" in text
    assert "Brand" in text


def test_a_field_answered_entfaellt_says_so_on_the_paper():
    """«Entfällt» is an ANSWER — a Fehlalarm has no Kontaktperson and no Rückmeldung ELZ. Both
    rows used to print the same empty write-in rule as a field nobody had filled in, so the sheet
    that gets signed could not tell «gibt es nicht» from «vergessen».

    On paper the answer is a DASH, not the word: it stands in the value column, where form
    language says «nichts einzutragen» with «–». What matters for the distinction is unchanged —
    an unanswered field prints its write-in rule and carries no dash at all."""
    base = {
        "incident": {"title": "Fehlalarm Altersheim", "id": "i"},
        "generatedAt": "22.08.2026 09:00",
        "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
    }
    blank = _text(compose_report_pdf(ReportPayload.model_validate(base), {}))
    answered = _text(
        compose_report_pdf(
            ReportPayload.model_validate({**base, "meta": {"kontaktpersonNone": True, "rueckmeldungNone": True}}), {}
        )
    )
    assert "entfällt" not in blank and "–" not in blank
    assert "entfällt" not in answered  # the word belongs on the screen, not in a value column
    assert answered.count("–") == 2  # Kontaktperson and Rückmeldung ELZ, one each


def test_the_kontaktperson_row_carries_the_phone_number():
    """Name and Telefon share the row — the number is why the field exists (the callback in the
    Nachbearbeitung). Under «Entfällt» there is no person, so no separate empty Telefon rule
    that would read as a second forgotten field."""
    base = {
        "incident": {"title": "Zimmerbrand", "id": "i"},
        "generatedAt": "28.08.2026 09:00",
        "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
    }
    filled = _text(
        compose_report_pdf(
            ReportPayload.model_validate(
                {**base, "meta": {"kontaktperson": "Anna Meier", "kontaktpersonTelefon": "079 123 45 67"}}
            ),
            {},
        )
    )
    assert "Anna Meier" in filled
    assert "079 123 45 67" in filled
    assert "Telefon" in filled
    answered = _text(
        compose_report_pdf(ReportPayload.model_validate({**base, "meta": {"kontaktpersonNone": True}}), {})
    )
    # one Telefon fewer: the Verursacher row below keeps its own
    assert answered.count("Telefon") == filled.count("Telefon") - 1


def test_the_verursacher_row_reads_like_the_kontaktperson_row():
    """The Verursacher (25.11.2026) is the Kontaktperson's twin: name and Telefon on one row, a
    dash for «Entfällt», and its own write-in line when nobody filled it in."""
    base = {
        "incident": {"title": "Ölspur Hauptstrasse", "id": "i"},
        "generatedAt": "25.11.2026 09:00",
        "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
    }

    def rows(meta: dict) -> dict[str, tuple[float, float]]:
        return _details_rows(compose_report_pdf(ReportPayload.model_validate({**base, "meta": meta}), {}))

    blank = rows({})
    assert "Verursacher" in blank
    assert blank["Verursacher"][1] < blank["Kontaktperson"][1]  # right under it

    filled = _text(
        compose_report_pdf(
            ReportPayload.model_validate(
                {**base, "meta": {"verursacher": "Max Muster", "verursacherTelefon": "076 555 11 22"}}
            ),
            {},
        )
    )
    assert "Max Muster" in filled and "076 555 11 22" in filled
    answered = _text(compose_report_pdf(ReportPayload.model_validate({**base, "meta": {"verursacherNone": True}}), {}))
    assert answered.count("–") == 1


def _details_rows(pdf: bytes) -> dict[str, tuple[float, float]]:
    """The Details box's labels, each with the (x, y) of its own row — the frame of reference for
    «did this row move, and did the ones under it move with it»."""
    tp = pdfium.PdfDocument(pdf)[0].get_textpage()
    rows: dict[str, tuple[float, float]] = {}
    for i in range(tp.count_rects()):
        r = tp.get_rect(i)
        text = tp.get_text_bounded(*r).strip()
        if text.endswith(":"):
            rows.setdefault(text[:-1], (r[0], r[3]))
    return rows


def _kontakt_pdf(name: str | None) -> bytes:
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "04.09.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "meta": {"kontaktperson": name, "kontaktpersonTelefon": "079 123 45 67"},
        }
    )
    return compose_report_pdf(payload, {})


def test_a_long_kontaktperson_wraps_instead_of_losing_its_second_half():
    """⚠️ Field report 04.09.: the Details box is drawn straight onto the canvas, and a value too
    wide for its field was cut by `_fit_text` — «von Wattenwyl-Grossenbacher Marie…». On the one
    document that is a legal record, a name shortened without a word about it is data loss, and
    the reader has no way to tell it happened.

    The value wraps onto a SECOND line, starting at its own tab stop (the continuation is the rest
    of the name, not a new field), and the box grows by exactly that line — the row below has to
    move down with it, not be printed through."""
    name = "von Wattenwyl-Grossenbacher Marie-Christine"
    tp = pdfium.PdfDocument(_kontakt_pdf(name))[0].get_textpage()
    parts = [
        (tp.get_rect(i)[0], tp.get_rect(i)[3], tp.get_text_bounded(*tp.get_rect(i)).strip())
        for i in range(tp.count_rects())
    ]
    first = next(p for p in parts if p[2].startswith("von Wattenwyl"))
    second = next(p for p in parts if "Marie-Christine" in p[2])
    assert "…" not in first[2] and "…" not in second[2], "the name is still being truncated"
    assert first[2] + " " + second[2] == name
    # the continuation starts at the VALUE's tab stop, not back at the label's x
    label_x = _details_rows(_kontakt_pdf(name))["Kontaktperson"][0]
    assert abs(second[0] - first[0]) < 1.5, "the second line does not start at the value's column"
    assert second[0] - label_x > 20, "the second line fell back to the label column"
    # …and it is a line BELOW, roughly a writing height under the first
    assert 8 < first[1] - second[1] < 18

    # the row under it moved down by that one line and no more
    short = _details_rows(_kontakt_pdf("Anna Meier"))
    grown = _details_rows(_kontakt_pdf(name))
    gap_short = short["Kontaktperson"][1] - short["Rückmeldung ELZ"][1]
    gap_grown = grown["Kontaktperson"][1] - grown["Rückmeldung ELZ"][1]
    assert 8 < gap_grown - gap_short < 18, f"the box grew by {gap_grown - gap_short:.1f} pt, not one line"


def test_a_kontaktperson_that_fits_leaves_the_box_exactly_as_it_was():
    """Wrapping may only happen where it is needed. A name that fits keeps the box's own pitch,
    tab stops and every row's y identical to a sheet where the field was never filled in — the
    common case must be untouched by the fix for the rare one."""
    empty = _details_rows(_kontakt_pdf(None))
    filled = _details_rows(_kontakt_pdf("Anna Meier"))
    assert empty.keys() == filled.keys()
    for label, (x, y) in empty.items():
        assert (round(x, 3), round(y, 3)) == (round(filled[label][0], 3), round(filled[label][1], 3)), (
            f"«{label}» moved when a fitting Kontaktperson was printed"
        )
    # the box's rows still sit one uniform pitch apart, top row to bottom row
    order = [
        "Kategorie",
        "Adresse / Objekt",
        "Ausgerückt",
        "Einsatzleiter",
        "Kontaktperson",
        "Verursacher",
        "Rückmeldung ELZ",
    ]
    pitches = [filled[a][1] - filled[b][1] for a, b in itertools.pairwise(order)]
    assert max(pitches) - min(pitches) < 0.5, f"the box lost its uniform pitch: {pitches}"


def test_a_kontaktperson_too_long_even_for_two_lines_ends_in_an_ellipsis():
    """A form field is not a paragraph: the wrap is capped at two lines, so a pasted paragraph
    cannot push the signed part off the page. What it must NOT do is stop silently — the last
    line still ellipsises, which is the sheet saying «there was more here»."""
    tp = pdfium.PdfDocument(_kontakt_pdf("Bau" + "genehmigungsverfahren" * 12))[0].get_textpage()
    lines = [
        (tp.get_rect(i)[3], tp.get_text_bounded(*tp.get_rect(i)).strip())
        for i in range(tp.count_rects())
        if "genehmigungs" in tp.get_text_bounded(*tp.get_rect(i))
    ]
    assert len(lines) == 2, f"expected the value capped at two lines, got {len(lines)}"
    lines.sort(key=lambda p: -p[0])
    assert not lines[0][1].endswith("…"), "the FIRST line must be full, not truncated"
    assert lines[1][1].endswith("…"), "the value was clipped without saying so"


def _alarm_pdf(message: str | None) -> bytes:
    payload = {
        "incident": {"title": "Zimmerbrand", "id": "i"},
        "generatedAt": "22.12.2026 09:00",
        "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
        "meta": {"alarmText": "Ausrückeordnung: 1. TLF", "alarmMessage": message, "summary": "Küche gelöscht"},
    }
    return compose_report_pdf(ReportPayload.model_validate(payload), {})


def _alarm_lines(pdf: bytes, words: str) -> list[tuple[float, float, float, str]]:
    """(left, bottom, right, text) of each printed line that has one of ``words``, top to bottom"""
    tp = pdfium.PdfDocument(pdf)[0].get_textpage()
    rects = [tp.get_rect(i) for i in range(tp.count_rects())]
    out = [(r[0], r[1], r[2], tp.get_text_bounded(*r).strip()) for r in rects]
    return sorted((o for o in out if any(w in o[3] for w in words.split())), key=lambda o: -o[1])


def test_the_alarmmeldung_is_the_last_line_of_the_details_box():
    """The ELZ's message prints under «Rückmeldung ELZ». Without one there is no row – nobody writes
    it by hand – and the box is what it was; the rest of the dispatch text never reaches the paper."""
    pdf = _alarm_pdf("Rauch im 2. OG")
    rows = _details_rows(pdf)
    order = sorted(rows, key=lambda k: -rows[k][1])
    assert order[order.index("Rückmeldung ELZ") + 1] == "Alarmmeldung"
    assert _alarm_lines(pdf, "Kurzbericht")[0][1] < rows["Alarmmeldung"][1]
    assert "Rauch im 2. OG" in _text(pdf) and "Ausrückeordnung" not in _text(pdf)
    for nothing in (None, "", " \n "):
        without = _details_rows(_alarm_pdf(nothing))
        assert "Alarmmeldung" not in without
        assert without["Rückmeldung ELZ"] == rows["Rückmeldung ELZ"]


def test_a_long_alarmmeldung_wraps_inside_the_box():
    """Its own line breaks are kept, nothing is lost, and the Kurzbericht moves down by the lines."""
    message = "Person vermisst\n\n" + "Rauch dringt aus dem Dachstock und dem Treppenhaus " * 8 + "Ende"
    pdf = _alarm_pdf(message)
    lines = _alarm_lines(pdf, "vermisst Rauch Treppenhaus Ende")
    assert lines[0][3] == "Person vermisst" and len(lines) > 4
    assert " ".join(ln[3] for ln in lines).split() == message.split()
    assert max(ln[0] for ln in lines) - min(ln[0] for ln in lines) < 1.5  # one column
    width = pdfium.PdfDocument(pdf)[0].get_width()
    assert max(ln[2] for ln in lines) < width - (min(_details_rows(pdf).values())[0])  # the box's own inner margin
    summary = _alarm_lines(pdf, "Kurzbericht")[0]
    assert summary[1] < lines[-1][1] - 15


def test_an_endless_alarmmeldung_stops_with_an_ellipsis_on_page_one():
    """The field takes 10'000 characters; the box cannot split over two pages."""
    pdf = _alarm_pdf("Wort " * 2000)
    lines = _alarm_lines(pdf, "Wort")
    assert len(lines) == 12
    assert lines[-1][3].endswith("…") and not any("…" in ln[3] for ln in lines[:-1])
    assert "Kurzbericht" in _text(pdf)


@pytest.mark.parametrize("nl", ["\n", "\r\n", "\r"], ids=["LF", "CRLF", "CR"])
def test_the_alarmmeldung_breaks_where_the_parser_breaks(nl):
    """The same rule as src/lib/alarmText: LF, CRLF and a bare CR end a line, nothing else does."""
    lines = _alarm_lines(_alarm_pdf(f"Rauch oben{nl}{nl}Person\x0bvermisst\u2028dort"), "Rauch Person")
    assert [ln[3] for ln in lines] == ["Rauch oben", "Person vermisst dort"]


def test_the_twelfth_line_says_that_more_lines_follow():
    """Twelve short lines fit, a thirteenth is not run into the twelfth without a word."""
    message = "\n".join(f"Zeile {i}" for i in range(1, 13))
    assert [ln[3] for ln in _alarm_lines(_alarm_pdf(message), "Zeile")] == message.split("\n")
    more = _alarm_lines(_alarm_pdf(message + "\nZeile 13"), "Zeile")
    assert [ln[3] for ln in more][-2:] == ["Zeile 11", "Zeile 12…"] and len(more) == 12


def test_an_overlong_alarmmeldung_is_cut_and_never_refused():
    """A text over the limit prints up to the limit with «…»; it blocks neither print nor signature."""
    for text in ("i" * 50_000, "a\n" * 50_000):
        kept = ReportMetaIn.model_validate({"alarmMessage": text}).alarmMessage
        assert kept is not None and len(kept) <= 2000 and kept.endswith("…")
    pdf = _alarm_pdf("i" * 50_000)
    lines = _alarm_lines(pdf, "iii …")
    assert 1 < len(lines) <= 12 and lines[-1][3].endswith("…")
    assert _text(pdf).count("…") == 1 and "Kurzbericht" in _text(pdf)
    assert ReportMetaIn.model_validate({"alarmMessage": "i" * 2000}).alarmMessage == "i" * 2000


def test_a_payload_without_an_alarmmeldung_keeps_its_archive_fingerprint():
    """The Einsatz-Ablage fingerprints the payload's JSON (incident_archive · report_content_sha): a
    Rapport without an alarm text, printed again, is the version it was before the field existed."""
    assert '"alarmMessage"' not in ReportMetaIn.model_validate({"summary": "Küche"}).model_dump_json()
    assert '"alarmMessage":"Rauch"' in ReportMetaIn.model_validate({"alarmMessage": "Rauch"}).model_dump_json()


def test_the_atemschutz_sheet_numbers_its_adf_the_way_the_form_does():
    """The Trupp form numbers its crew «AdF 1», «AdF 2»; the sheet printed one «AdF: A, B» line.
    Two names for the same three people, and a comma list gives nobody a position to point at
    when the question is who the second man was. The Gruppenführer keeps no row: the heading
    above the block IS his name."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [
                {
                    "name": "Schmid Peter",
                    "statusLabel": "im Einsatz",
                    "members": ["Keller Laura", "Frei Nina"],
                    "auftrag": "Löschen",
                    "readings": [],
                }
            ],
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "AdF 1" in text and "Keller Laura" in text
    assert "AdF 2" in text and "Frei Nina" in text
    assert "Schmid Peter" in text  # the heading, and the only place the GF is named
    assert "Gruppenführer" not in text


def test_the_atemschutz_sheet_names_the_interval_ueberfaellig_was_measured_against():
    """«überfällig» is a judgement against a Funkkontakt-Intervall, and the sheet never said
    which one. It is a per-incident setting on top of a per-station one, so a reader six months
    later has nowhere to look it up — it has to travel with the document."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "atemschutzIntervalMin": 10,
            "atemschutzGraceSec": 300,
            "trupps": [{"name": "Schmid Peter", "statusLabel": "im Einsatz", "readings": []}],
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "Funkkontakt-Intervall: 10 min" in text
    assert "+5 min" in text


def test_the_atemschutz_sheet_says_nothing_about_an_interval_it_was_not_told():
    """A rapport built by an older client sends no interval. Printing a default would state a
    rule this Einsatz may never have run on, on the sheet that records whether it was kept."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [{"name": "Schmid Peter", "statusLabel": "im Einsatz", "readings": []}],
        }
    )
    assert "Funkkontakt-Intervall" not in _text(compose_report_pdf(payload, {}))


def test_a_trupp_that_never_went_under_pa_says_so_instead_of_an_austritt():
    """The Sicherungstrupp that stood ready and was stood down.

    It carries an exit stamp like any closed Trupp, and the sheet printed that stamp as
    «Austritt» — claiming a crew came out of a building it never entered. On the one document
    that records who was exposed, that is the whole difference the row exists to state.
    """
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [
                {
                    "name": "Weber Marco",
                    "statusLabel": "Nicht eingesetzt",
                    "members": ["Huber Sarah"],
                    "entryTime": None,
                    "exitTime": "07.08.2026 03:40",
                    "readings": [],
                },
                {
                    "name": "Schmid Peter",
                    "statusLabel": "Draussen",
                    "members": [],
                    "entryTime": "07.08.2026 03:05",
                    "exitTime": "07.08.2026 03:32",
                    "readings": [],
                },
            ],
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "Nicht eingesetzt" in text
    # …and the Trupp that DID go in still gets the ordinary pair
    assert "Eintritt" in text and "Austritt" in text


def test_the_pressure_log_shares_the_trupps_left_edge():
    """The readings table is narrower than the frame, so ReportLab's default CENTER floated it
    into the middle of the page while the Trupp name and «Auftrag / Ziel» above it sat at the
    margin. A protocol read down one edge, not scattered across the sheet."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [
                {
                    "name": "Schmid Peter",
                    "statusLabel": "im Einsatz",
                    "members": [],
                    "readings": [{"t": "09:05", "kindLabel": "Eintritt", "bar": "300"}],
                }
            ],
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = doc[len(doc) - 1]
    tp = page.get_textpage()
    # left edge of the Trupp heading vs. left edge of the table's first column header
    name_x = next(
        tp.get_rect(i)[0] for i in range(tp.count_rects()) if "Schmid" in tp.get_text_bounded(*tp.get_rect(i))
    )
    # the column head is the bare word – «Zeit Alarmierung» (the head's field) must not match
    zeit_x = next(
        tp.get_rect(i)[0] for i in range(tp.count_rects()) if tp.get_text_bounded(*tp.get_rect(i)).strip() == "Zeit"
    )
    assert abs(zeit_x - name_x) < 6, f"table at x={zeit_x} is not aligned with the name at x={name_x}"


def test_every_trupp_block_shares_one_tab_stop():
    """The label column was sized per Trupp, so a block carrying «Auftrag / Ziel» put its values
    ~14mm in and the next one — «AdF 1» and nothing else — put them ~8mm in. Down a page of
    Trupps every block started at a different x and the pressure logs stepped in and out with
    them. One width for the whole section."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [
                {
                    "name": "Brunner Thomas",
                    "statusLabel": "im Einsatz",
                    "members": ["Frei Nina"],
                    "auftrag": "Sichern",  # the long label — «Auftrag / Ziel:»
                    "readings": [{"t": "09:05", "kindLabel": "Eintritt", "bar": "300"}],
                },
                {
                    "name": "Huber Sarah",
                    "statusLabel": "im Einsatz",
                    "members": ["Meier Anna"],  # short labels only — «AdF 1:»
                    "readings": [{"t": "09:07", "kindLabel": "Eintritt", "bar": "300"}],
                },
            ],
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = doc[len(doc) - 1]
    tp = page.get_textpage()

    def left_of(needle: str) -> float:
        return next(
            tp.get_rect(i)[0] for i in range(tp.count_rects()) if needle in tp.get_text_bounded(*tp.get_rect(i))
        )

    # the two value columns, and both pressure logs that hang off them
    assert abs(left_of("Frei Nina") - left_of("Meier Anna")) < 1.5
    zeit = [
        tp.get_rect(i)[0] for i in range(tp.count_rects()) if tp.get_text_bounded(*tp.get_rect(i)).strip() == "Zeit"
    ]
    assert len(zeit) == 2, f"expected one pressure log per Trupp, got {len(zeit)}"
    assert abs(zeit[0] - zeit[1]) < 1.5


def test_the_signature_rule_starts_after_the_name_not_through_it():
    """A Visum row reads as ONE line — «Einsatzleiter: Anna Meier ______» — so the rule sits on
    the row's own baseline and starts where the name ends. Drawn from the label it would
    underline the name; hung a writing height below (as it was until 2026-08-08) it put two
    rules at two heights in one row, the lower one nearer the NEXT row's label than its own
    name. Guards the gap between the rows too — they must not crowd each other."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "meta": {"einsatzleiter": "Widmer Céline", "kommandant": "Meier Hans"},
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = next(p for p in (doc[i] for i in range(len(doc))) if "Unterschriften" in p.get_textpage().get_text_range())
    tp = page.get_textpage()

    def box(needle: str):
        """The LAST match on the page — the Einsatzleiter is also named in the details box at the
        top, and that one is not the Visum."""
        hits = [tp.get_rect(i) for i in range(tp.count_rects()) if needle in tp.get_text_bounded(*tp.get_rect(i))]
        assert hits, needle
        return min(hits, key=lambda r: r[1])  # lowest on the page (y grows upwards)

    el = box("Widmer")
    kdt = box("Meier")
    # the two Visum rows stay a writing height apart — a form, not a poster
    gap = el[1] - kdt[3]
    assert gap > 22, f"only {gap:.1f} pt between the two Visum rows — no room to sign"

    # and the rule does not run through the name: nothing is drawn on the row's rule line
    # across the name's own span, while the stretch to its right is where the rule lives.
    scale = 3
    px = page.render(scale=scale).to_pil().convert("L").load()
    rule_y = int((page.get_height() - el[1] + 0.6 * 72 / 25.4) * scale)
    x0, x1 = int(el[0] * scale) + 2, int(el[2] * scale) - 2
    under_name = [
        y for y in range(rule_y - 3, rule_y + 4) if sum(1 for x in range(x0, x1) if px[x, y] < 200) > (x1 - x0) * 0.2
    ]
    assert not under_name, "the signature rule runs through the Einsatzleiter's name"


def test_the_roster_rows_are_tall_enough_to_write_in():
    """The tick and usually both clocks are filled in with a pen. At the old 1.8 pt padding the
    rows were legible and unwritable — two ballpoint digits do not fit between the line above and
    the line below. Guards the height without pinning the exact padding."""
    roster = [{"name": f"Muster {i}", "erfasst": False} for i in range(12)]
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "personal": roster,
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = next(p for p in (doc[i] for i in range(len(doc))) if "Muster 0" in p.get_textpage().get_text_range())
    tp = page.get_textpage()

    def top_of(needle: str) -> float:
        return next(
            tp.get_rect(i)[3] for i in range(tp.count_rects()) if needle in tp.get_text_bounded(*tp.get_rect(i))
        )

    # consecutive names in the SAME column are one row apart
    # 2.8 pt of padding per side puts this near 15.5; the 1.8 it regressed from lands near 13.6,
    # which is what the threshold is calibrated to catch.
    pitch = top_of("Muster 0") - top_of("Muster 1")
    assert pitch > 14.5, f"roster rows are {pitch:.1f} pt apart — no room for a pen"


def test_a_full_roster_still_lands_on_a_sane_number_of_sheets():
    """Taller rows must not turn a village Wehr's rapport into a booklet."""
    roster = [{"name": f"Muster {i}", "erfasst": False} for i in range(28)]
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "personal": roster,
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    assert len(doc) <= 3, f"{len(doc)} sheets for a 28-person roster"


def test_ort_datum_is_written_on_its_own_line_not_under_it():
    """«Ort, Datum: ______» is a value somebody fills in, like every other field on the sheet —
    only the NAME signs underneath. A pass that gave every signature-block field the drop put the
    Ort/Datum leader a writing-height below its own label, which reads as a stray rule."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "meta": {"einsatzleiter": "Widmer Céline", "kommandant": "Meier Hans"},
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = next(p for p in (doc[i] for i in range(len(doc))) if "Unterschriften" in p.get_textpage().get_text_range())
    tp = page.get_textpage()
    ort = [tp.get_rect(i) for i in range(tp.count_rects()) if "Ort, Datum" in tp.get_text_bounded(*tp.get_rect(i))]
    assert len(ort) == 2, "both Visum rows carry an Ort/Datum field"
    # the two Ort/Datum labels sit one pitch apart — if either had been pushed down by a
    # signature drop the spacing between them would no longer be uniform
    gap = ort[0][1] - ort[1][1]
    assert 25 < gap < 40, f"the two Ort/Datum rows are {gap:.1f} pt apart"


def test_beilagen_pick_their_size_from_how_many_there_are():
    """«How many are there» changes what the pages are FOR: one document is photographed to be
    read off the paper, fifty are photographed so somebody can see which pictures exist."""

    def png() -> bytes:
        b = io.BytesIO()
        Image.new("RGB", (1200, 1600), (200, 210, 200)).save(b, "PNG")
        return b.getvalue()

    def pages(n: int) -> int:
        urls = [f"/api/media/a{i}" for i in range(n)]
        payload = ReportPayload.model_validate(
            {
                "incident": {"title": "Beilagen-Probe", "id": "p"},
                "generatedAt": "07.08.2026 01:00",
                "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
                "attachments": [{"url": u, "caption": f"Bild {i}"} for i, u in enumerate(urls)],
            }
        )
        return len(pdfium.PdfDocument(compose_report_pdf(payload, {f"photo:{u}": png() for u in urls})))

    # two full plates still share their page; twelve thumbnails do not need more sheets than eight
    assert pages(2) == 2
    assert pages(8) == pages(12) == 3
    # and the whole range stays bounded — a photo stack must never bury the signed part
    assert pages(30) <= 5


def test_both_rules_of_a_visum_row_sit_on_one_line():
    """«Ort, Datum» is written beside the name that signs, and only the NAME's rule was dropped a
    writing height — so the row printed two dotted rules at two different y, and the lower one
    ended up nearer the NEXT row's «Ort, Datum» label than the name it belongs to. It read as a
    line that had come adrift. A Visum row has ONE rule height.

    Rules are drawn paths, not text, so this measures the rendered page: for every rule in the
    signature column there must be one at the same height in the Ort/Datum column."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "meta": {"einsatzleiter": "Widmer Céline", "kommandant": "Meier Hans"},
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = next(p for p in (doc[i] for i in range(len(doc))) if "Unterschriften" in p.get_textpage().get_text_range())
    scale = 3
    img = page.render(scale=scale).to_pil().convert("L")
    w, h = img.size
    px = img.load()
    tp = page.get_textpage()

    def lowest(needle: str):
        hits = [tp.get_rect(i) for i in range(tp.count_rects()) if needle in tp.get_text_bounded(*tp.get_rect(i))]
        assert hits, needle
        return min(hits, key=lambda r: r[1])

    # the Visum band, in image coordinates (PDF y grows up, the image's grows down)
    top = int((page.get_height() - lowest("Widmer")[1]) * scale) - 20
    bot = int((page.get_height() - lowest("Meier")[1]) * scale) + 90
    mid = w // 2

    def rule_ys(x0: int, x1: int) -> list[float]:
        """Mid-y of each horizontal band that is mostly ink across the span — a dotted rule."""
        rows = [
            y
            for y in range(max(0, top), min(h, bot))
            if sum(1 for x in range(x0, x1) if px[x, y] < 200) > (x1 - x0) * 0.2
        ]
        bands: list[list[int]] = []
        for y in rows:
            if bands and y - bands[-1][-1] <= 2:
                bands[-1].append(y)
            else:
                bands.append([y])
        return [sum(b) / len(b) for b in bands]

    # the signature column past its labels — only rules are wide enough to register here
    signature = rule_ys(mid + 20, int(0.94 * w))
    ortdatum = rule_ys(int(0.06 * w), mid - 20)
    assert len(signature) == 2, f"expected a rule per Visum row, found {signature}"
    for y in signature:
        assert any(abs(y - o) <= 2 for o in ortdatum), (
            f"the signature rule at y={y:.1f} has no «Ort, Datum» rule level with it (found {ortdatum})"
        )


def test_the_join_number_prints_and_the_uuid_does_not():
    """WinFAP is joined on the alerting system's own alarm reference, whose short form is its
    FIRST four hex — not on this app's incident UUID, which joins nothing. Printing both put two
    number-looking things on one sheet, and the case-number field only wants one of them. So the
    Einsatz-Nr sits in the details box (where a form is filled in from) and the Einsatz-ID is off
    the footer entirely."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "3f2a91c4-77bd-4c1e-9a55-0e21b7d4239d"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
        }
    )
    plain = pdfium.PdfDocument(compose_report_pdf(payload, {}))[0].get_textpage().get_text_range()
    assert "Einsatz-ID" not in plain
    assert "3f2a91c4" not in plain, "the incident UUID must not reach the paper"
    assert "Einsatz-Nr" not in plain, "no reference, no row — an empty label invites the wrong number"

    payload.incident.alarmRef = "fwo-sms-761610d931ac"
    withref = pdfium.PdfDocument(compose_report_pdf(payload, {}))[0].get_textpage().get_text_range()
    assert "Einsatz-Nr" in withref
    # the short form is what gets typed, so it leads; the full reference follows for checking
    # against the printed slip
    assert "7616 · fwo-sms-761610d931ac" in withref
    assert "Einsatz-ID" not in withref


def test_dispatch_text_loses_its_emoji_before_it_reaches_the_page():
    """Helvetica draws a black box for a pictograph, and the Stichwort is set 20pt at the top of
    the sheet. The app blocks emoji where text is TYPED, but the Stichwort/Kategorie/Adresse
    arrive from the ELZ verbatim and nobody here can edit them in a guarded field."""
    from app.report import IncidentFacts, ReportMetaIn

    f = IncidentFacts(
        title="Brand \U0001f525 Hauptstrasse 4", type="Brand ✅", address="Hauptstr. 4 \U0001f3e0", id="x"
    )
    assert (f.title, f.type, f.address) == ("Brand Hauptstrasse 4", "Brand", "Hauptstr. 4")
    assert ReportMetaIn(alarmText="Zimmerbrand \U0001f692 2. OG").alarmText == "Zimmerbrand 2. OG"
    # everything Helvetica CAN set stays exactly as the ELZ sent it
    assert (
        IncidentFacts(title="Öl · Hauptstrasse 4 – 2. OG «Nord»", id="x").title == "Öl · Hauptstrasse 4 – 2. OG «Nord»"
    )
    # a title that is nothing but an emoji keeps it: a box says something was sent, blank does not
    assert IncidentFacts(title="\U0001f525", id="x").title == "\U0001f525"


def test_a_guest_is_marked_as_one_on_the_roster():
    """A name that is not on the Mannschaftsliste has to say so ON THE SHEET.

    The app badges guests on the Anwesenheit screen; the printed Personalblatt appended them to
    the bottom of our own roster with nothing to distinguish them. The one reader who cannot ask
    — a Gemeinde or a Versicherung reading a signed rapport weeks later — then counted a
    Nachbarwehr's AdF as one of ours. A guest who also held a job prints both, guest first.
    """
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "personal": [
                {"name": "Meier Anna", "erfasst": True, "note": "Fahrer TLF"},
                {"name": "Bucher Urs", "erfasst": True, "guest": True},
                {"name": "Frei Nina", "erfasst": True, "guest": True, "note": "Fahrer ADL"},
            ],
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    text = "".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    assert "Bucher Urs" in text
    assert "Gast" in text
    # the guest mark leads the remark rather than replacing it
    assert "Gast · Fahrer ADL" in text
    # …and one of ours is never marked
    assert "Meier Anna · Fahrer TLF" in text


def test_a_wrapping_partner_row_keeps_its_box_on_the_first_line():
    """The tick belongs beside the NAME, not beside the middle of it.

    A Partnerorganisation is free text with no length rule behind it, so a long one wraps to
    three lines — and a middle-aligned checkbox floated down next to the second. On a block whose
    whole use is reading down the boxes, the box then pointed at nothing.
    """
    long_org = "Blaulicht und sonst noch Leuchten die auf der Kerze nicht die hellsten sind"
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "07.08.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "partnerPresets": [long_org, "Rotlicht"],
            "meta": {"partnerContacts": [{"org": long_org, "note": "War nicht vor Ort"}]},
        }
    )
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    page = next(p for p in (doc[i] for i in range(len(doc))) if "Blaulicht" in p.get_textpage().get_text_range())
    tp = page.get_textpage()

    def top_of(needle: str) -> float:
        return next(
            tp.get_rect(i)[3] for i in range(tp.count_rects()) if needle in tp.get_text_bounded(*tp.get_rect(i))
        )

    # the ✗ in the box and the first word of the organisation share a line (within one line's
    # height); a middle-aligned box on a three-line row sat a full line-and-a-half below it
    assert abs(top_of("X") - top_of("Blaulicht")) < 6, "the tick is not on the organisation's first line"


def test_pendenzen_section_prints_after_the_journal():
    """⚠️ The section is a plain extra field on ``ReportPayload``, so a backend that has not been
    restarted silently DROPS it (pydantic ignores unknown keys) and the rapport comes out looking
    exactly as it did before — no error, no hint. This asserts the composer actually emits it."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Pendenz-Probe", "id": "p"},
            "generatedAt": "16.08.2026 22:00",
            "journal": [{"timeLabel": "21:58", "area": "Lage", "text": "Blablabla"}],
            "pendenzen": [
                {
                    "text": "Absperrmaterial Kreuzung",
                    "assignee": "Werkhof Oberwil",
                    "urgent": True,
                    "erteilt": "21:02",
                    "faellig": "21:30",
                    "notes": [{"timeLabel": "21:19", "text": "Fahrzeug unterwegs"}],
                },
                {"text": "Öl binden Vorplatz", "erteilt": "21:18"},
            ],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))

    assert "Aufträge / Pendenzen" in text
    assert "Absperrmaterial Kreuzung" in text
    assert "Werkhof Oberwil" in text
    # a Meldung prints as its own indented sub-line under the item
    assert "Fahrzeug unterwegs" in text
    # ⚠️ Urgency is a single «!» before the text, not a column and not the word. There is NO
    # legend explaining it (dropped 18.08.): a «!» in front of a line needs no key, and the
    # footnote cost a line on every rapport to say what everybody already reads correctly.
    assert "! = dringend" not in text
    # …and an item nobody ticked off says so, which is the point of printing the section at all
    assert "offen" in text
    # a timed Erinnerung is a fact about the Auftrag — it prints under «Was», the untimed
    # item beside it prints none
    assert "fällig 21:30" in text
    assert text.count("fällig") == 1


def test_a_corrected_journal_row_prints_its_first_wording():
    """The app promises «Der ursprüngliche Wortlaut bleibt im Protokoll» — so the paper has to
    keep it too: latest wording as the row, the original as a muted sub-line, intermediates
    (which stay in the record) unprinted."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Korrektur-Probe", "id": "k"},
            "generatedAt": "19.08.2026 22:00",
            "journal": [
                {
                    "timeLabel": "21:58",
                    "area": "Manuell",
                    "text": "Trupp 2 sichert Nordseite",
                    "correctedAt": "22:03",
                    "textOriginal": "Trupp 3 sichert Nordseite",
                },
                {"timeLabel": "22:00", "area": "Manuell", "text": "Unverändert"},
            ],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))

    assert "Trupp 2 sichert Nordseite" in text
    assert "korrigiert 22:03" in text
    assert "Trupp 3 sichert Nordseite" in text
    # an untouched row carries no correction line
    assert text.count("korrigiert") == 1


def test_a_journal_row_moved_to_its_real_time_says_when_it_was_written():
    """Owner pick UX journeys B2·6: a late entry prints at the time it happened, and a muted
    sub-line says when its time was corrected and when it was written — the record keeps both."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zeit-Probe", "id": "z"},
            "generatedAt": "25.11.2026 01:10",
            "journal": [
                {
                    "timeLabel": "00:40",
                    "area": "Manuell",
                    "text": "Wasserversorgung sichergestellt",
                    "timeCorrectedAt": "01:04",
                    "timeWritten": "00:44",
                },
                {"timeLabel": "00:48", "area": "Manuell", "text": "Unverändert"},
            ],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))

    assert "Zeit korrigiert 01:04 · erfasst 00:44" in text
    assert text.count("Zeit korrigiert") == 1


def test_the_device_that_wrote_a_row_prints_under_its_time():
    """UX pick B3·47: «Tablet 2» under the time where the writing device changes."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Geräte-Probe", "id": "g"},
            "generatedAt": "25.11.2026 15:00",
            "journal": [
                {"timeLabel": "14:40", "area": "Manuell", "text": "Erste Zeile", "device": "Tablet 2"},
                {"timeLabel": "14:47", "area": "Manuell", "text": "Übergabe", "device": "KP-Laptop"},
            ],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    assert "Tablet 2" in text
    assert "KP-Laptop" in text


def test_pendenzen_section_is_absent_without_any():
    """An Einsatz that raised none must not print an empty table — the blank form costs paper."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Ohne", "id": "p"},
            "generatedAt": "16.08.2026 22:00",
            "journal": [{"timeLabel": "21:58", "area": "Lage", "text": "Blablabla"}],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    assert "Aufträge / Pendenzen" not in text


def test_the_header_lists_every_eintritt_and_austritt_the_log_recorded():
    """⚠️ Field report 02.09.: a Trupp went in at 13:44, came out at 15:03, was re-equipped and
    went in again at 15:16. The header carried the LAST pair alone — «Eintritt 15:16 · Austritt
    15:22» — over a table whose first row said «Eintritt 13:44»: the two halves of one block
    contradicting each other on the sheet that reconstructs who was exposed and for how long."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "02.09.2026 16:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [
                {
                    "name": "Müller Hans",
                    "members": ["Meier Anna"],
                    "entryTimes": ["02.09.2026 13:44", "02.09.2026 15:16"],
                    "exitTimes": ["02.09.2026 15:03", "02.09.2026 15:22"],
                    "readings": [
                        {"t": "02.09.2026 13:44", "kindLabel": "Eintritt", "bar": "300"},
                        {"t": "02.09.2026 15:03", "kindLabel": "Draussen"},
                        {"t": "02.09.2026 15:16", "kindLabel": "Eintritt", "bar": "310"},
                        {"t": "02.09.2026 15:22", "kindLabel": "Draussen"},
                    ],
                }
            ],
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "Eintritt: 02.09.2026 13:44, 02.09.2026 15:16" in text
    assert "Austritt: 02.09.2026 15:03, 02.09.2026 15:22" in text


def test_a_client_that_still_sends_one_pair_keeps_printing_it():
    """A print job queued in the relay across a deploy carries the old single-cycle fields; the
    sheet composes from them unchanged rather than losing the Trupp's clocks."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "02.09.2026 16:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "trupps": [{"name": "Schmid Peter", "entryTime": "03:05", "exitTime": "03:32", "readings": []}],
        }
    )
    text = _text(compose_report_pdf(payload, {}))
    assert "Eintritt: 03:05" in text and "Austritt: 03:32" in text


def test_a_trupps_header_never_leaves_its_pressure_log_on_the_next_page():
    """⚠️ Name, crew, Auftrag and Eintritt/Austritt are the KEY to the Zeiten table under them.
    Laid out as loose flowables a page break fell between the two (19.jpg / 21.jpg, 02.09.): the
    header closed one sheet and the log opened the next under nothing at all — a column of clocks
    with no crew name above it, on the document a safety review reads.

    Swept across filler lengths, because WHERE the break falls is exactly what a fixed payload
    cannot pin down."""
    trupps = [
        {
            "name": f"Trupp {n}",
            "members": ["Meier Anna", "Brunner Thomas"],
            "auftrag": "Löschen",
            "ziel": "2. OG",
            "entryTimes": [f"02.09.2026 1{n}:44"],
            "exitTimes": [f"02.09.2026 1{n}:58"],
            "readings": [
                {"t": f"02.09.2026 1{n}:44", "kindLabel": "Eintritt", "bar": "300"},
                {"t": f"02.09.2026 1{n}:50", "kindLabel": "Druck", "bar": "250"},
                {"t": f"02.09.2026 1{n}:58", "kindLabel": "Draussen"},
            ],
        }
        for n in range(1, 6)
    ]
    for filler in range(0, 26, 3):
        payload = ReportPayload.model_validate(
            {
                "incident": {"title": "Zimmerbrand", "id": "i"},
                "generatedAt": "02.09.2026 16:00",
                "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
                "journal": [
                    {"timeLabel": f"14:{i:02d}", "area": "Manuell", "text": f"Zeile {i}"} for i in range(filler)
                ],
                "trupps": trupps,
            }
        )
        doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
        pages = [doc[i].get_textpage().get_text_range() for i in range(len(doc))]
        for n in range(1, 6):
            named = [p for p in pages if f"Trupp {n}" in p]
            assert named, f"Trupp {n} missing at filler={filler}"
            # the page carrying the name carries its first logged reading too
            assert any(f"1{n}:44" in p for p in named), f"Trupp {n} split off its log at filler={filler}"


def test_a_floor_stack_pages_north_dial_keeps_its_bearing():
    """⚠️ The client sends the dial's ANGLE (`deg`) and the renderer reads it off the dumped anno —
    but the model between them did not declare the field, so validation dropped it and every
    turned Gebäude page printed a dial claiming north-up."""
    from app.report import PlanPageIn

    page = PlanPageIn.model_validate(
        {"label": "Gebäude · EG", "blankAspect": 1.0, "annos": [{"kind": "north", "x": 0.94, "y": 0.02, "deg": 37.5}]}
    )
    assert page.annos[0].model_dump()["deg"] == 37.5


def test_the_fallback_kroki_fit_frames_like_the_panel():
    """⚠️ KrokiFramingPanel caps its auto-fit at MapLibre zoom 20 — one level TIGHTER than this
    256-px projection's z20. The server's «mirror» cap of 20 therefore framed twice the ground
    whenever a rapport printed without a reported crop: a single-building Lage came out with its
    symbols merged into one blob (18.09.2026 review)."""
    from app.report import KrokiIn
    from app.report.kroki_view import _kroki_view

    # a Lage spread over one street block: content would fit tighter, the cap holds it at 21
    pk = KrokiIn.model_validate({"fitPoints": [[7.5704, 47.5241], [7.5709, 47.5241]]})  # ~38 m
    view = _kroki_view(pk, 1300, 1820)
    assert view.z == 21.0
    assert view.overlay_z == 20.0  # glyphs are sized by the CAMERA zoom, as on every other path
    # …and a COMPACT one (everything inside one building) may go one level past the basemap's last
    # sharp one: six symbols within 10 m were legible at 21 but filled 15 % of the sheet
    compact = KrokiIn.model_validate({"fitPoints": [[7.5704, 47.5241], [7.57041, 47.52411]]})  # a few metres
    assert _kroki_view(compact, 1300, 1820).z == 22.0


def test_a_nachtrag_row_is_marked_on_paper():
    """D4 (25.09.2026): the app marks a row that reached the record after the Einsatzende — the
    paper has to say it too, under the row's time; an ordinary row carries no mark."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Probe D4", "id": "n"},
            "generatedAt": "26.09.2026 00:20",
            "journal": [
                {"timeLabel": "00:05", "area": "Atemschutz", "text": "Trupp 2: Kontakt bestätigt", "nachtrag": True},
                {"timeLabel": "00:06", "area": "Manuell", "text": "Vor dem Abschluss"},
            ],
        }
    )
    doc = pdfium.PdfDocument(io.BytesIO(compose_report_pdf(payload, {}, {})))
    text = "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    assert "Trupp 2: Kontakt bestätigt" in text
    assert text.count("Nachtrag") == 1
    # …under the row's own time, not somewhere else on the page
    assert text.index("00:05") < text.index("Nachtrag") < text.index("00:06")


def _auswertung(lanes: int = 3, **over) -> dict:
    """An Auswertung block the way src/lib/auswertung.ts · auswertungForPdf sends it."""
    block = {
        "heading": "Auswertung",
        "note": "Für die Nachbesprechung – nicht Teil des unterzeichneten Rapports.",
        "figures": [
            {
                "label": "Alarm bis 1. Fahrzeug vor Ort",
                "value": "9 min",
                "sub": "TLF · 19:09",
                "footnote": "Definition A.",
            },
            {"label": "Funkkontakte eingehalten", "value": "80 %", "footnote": "Definition B.", "alert": True},
            {"label": "Einsatzdauer", "value": "—", "footnote": "Definition C."},
        ],
        "timeline": {
            "span": 80,
            "ticks": [{"at": m, "label": f"19:{m:02d}"} for m in range(0, 60, 10)],
            "groups": [
                {
                    "label": "Trupps",
                    "lanes": [
                        {
                            "label": f"Trupp {i + 1}",
                            "bars": [{"start": 10, "end": 40, "kind": "as"}],
                            "contacts": [14, 20],
                            "gaps": [{"start": 25, "end": 26, "level": 1}, {"start": 26, "end": 30, "level": 2}],
                        }
                        for i in range(lanes)
                    ],
                }
            ],
            "milestones": [{"at": 33, "label": "Feuer unter Kontrolle", "time": "19:33"}],
        },
        "lehrenNote": "Lehren / Sicherheit: siehe unter den Unterschriften",
    }
    block.update(over)
    return block


def _with_auswertung(block: dict | None, **options) -> bytes:
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Auswertung-Probe", "id": "p"},
            "generatedAt": "23.09.2026 20:30",
            "options": options,
            **({"auswertung": block} if block is not None else {}),
        }
    )
    return compose_report_pdf(payload, {})


def _landscape_pages(pdf: bytes) -> list[int]:
    doc = pdfium.PdfDocument(pdf)
    return [i for i in range(len(doc)) if doc[i].get_width() > doc[i].get_height()]


def test_the_auswertung_is_the_last_sheet_landscape_and_says_what_it_is():
    """F7: the internal debrief Beilage closes the rapport on its own landscape sheet, so the
    signed part above it goes out without it."""
    pdf = _with_auswertung(_auswertung())
    doc = pdfium.PdfDocument(pdf)
    assert _landscape_pages(pdf) == [len(doc) - 1]
    text = _text(pdf, len(doc) - 1)
    for words in (
        "Auswertung",
        "nicht Teil des unterzeichneten",
        "9 min",
        "80 %",
        "—",
        "Definition B.",
        "Feuer unter Kontrolle 19:33",
        "siehe unter den Unterschriften",
    ):
        assert words in text, words


def test_no_auswertung_without_its_block_or_with_the_option_off():
    assert _landscape_pages(_with_auswertung(None)) == []
    assert _landscape_pages(_with_auswertung(_auswertung(), auswertung=False)) == []


def test_the_swimlanes_are_vector_not_a_picture():
    """The chart is canvas strokes: it prints sharp at any size and stays text-searchable."""
    pdf = _with_auswertung(_auswertung())
    doc = pdfium.PdfDocument(pdf)
    page = doc[len(doc) - 1]
    assert not [o for o in page.get_objects() if o.type == pdfium_c.FPDF_PAGEOBJ_IMAGE]
    assert len([o for o in page.get_objects() if o.type == pdfium_c.FPDF_PAGEOBJ_PATH]) > 20


def test_a_long_lane_list_splits_and_every_part_repeats_the_axis():
    """Sixty Trupps do not fit one sheet: the chart splits between rows (never a LayoutError) and
    each sheet carries its own clock axis, so a page pulled out of the stack still reads."""
    pdf = _with_auswertung(_auswertung(lanes=60))
    pages = _landscape_pages(pdf)
    assert len(pages) >= 2
    for i in pages[: len(pages) - 1]:
        assert "19:10" in _text(pdf, i)
    assert "Trupp 60" in "".join(_text(pdf, i) for i in pages)


def test_an_auswertung_with_nothing_on_the_timeline_says_so():
    pdf = _with_auswertung(_auswertung(timeline=None, noTimeline="Keine Zeiten erfasst."))
    assert "Keine Zeiten erfasst." in _text(pdf, len(pdfium.PdfDocument(pdf)) - 1)


def _signature_payload(signatures: list[dict]):
    return ReportPayload.model_validate(
        {
            "incident": {"title": "Zimmerbrand", "id": "i"},
            "generatedAt": "15.10.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "meta": {"einsatzleiter": "Widmer Céline", "kommandant": "Keller Urs"},
            "signatures": signatures,
        }
    )


_STROKES = {"w": 1000, "h": 300, "d": [[10, 200, 60, 120, 120, 210, 200, 150, 260, 220, 330, 140]]}


def _signoff_page(pdf: bytes):
    doc = pdfium.PdfDocument(pdf)
    return next(p for p in (doc[i] for i in range(len(doc))) if "Unterschriften" in p.get_textpage().get_text_range())


def test_a_drawn_signature_prints_on_its_line_with_ort_datum_and_its_small_line():
    """Digital signatures (15.10.2026): a signature that still holds is drawn ON the Einsatzleiter's
    line beside the name, «Ort, Datum» is filled in for it, and a small line says when it was made
    and what it covers. The Kommandant's line, unsigned, prints exactly as before — empty."""
    payload = _signature_payload(
        [
            {
                "role": "el",
                "name": "Widmer Céline",
                "placeDate": "Oberwil, 15.10.2026",
                "at": "15.10.2026 04:12",
                "checksum": "3fa9 c210 7be1",
                "strokes": _STROKES,
            }
        ]
    )
    page = _signoff_page(compose_report_pdf(payload, {}))
    text = page.get_textpage().get_text_range()
    assert "Oberwil, 15.10.2026" in text
    assert "Am Bildschirm unterschrieben 15.10.2026 04:12 · Prüfsumme 3fa9 c210 7be1" in text
    # exactly one signature: the Kommandant's line has no small line of its own
    assert text.count("Am Bildschirm unterschrieben") == 1

    # ink right of the name, on the Einsatzleiter's row (the strokes are paths, not text)
    tp = page.get_textpage()
    name = next(tp.get_rect(i) for i in range(tp.count_rects()) if "Widmer" in tp.get_text_bounded(*tp.get_rect(i)))
    scale = 3
    img = page.render(scale=scale).to_pil().convert("L")
    px = img.load()
    y0 = int((page.get_height() - name[3]) * scale) - 30
    y1 = int((page.get_height() - name[1]) * scale) + 10
    x0 = int(name[2] * scale) + 40
    dark = sum(1 for y in range(y0, y1) for x in range(x0, img.size[0] - 60) if px[x, y] < 120)
    assert dark > 50


def test_the_lehren_print_below_the_signatures():
    """The signatures do not cover them (owner, 23.12.2026), so nothing above the line may be a Lehre."""
    payload = _signature_payload([])
    payload.meta.lehren = "Zugang Hinterhof früher sichern."
    payload.meta.remarks = "Schlüssel beim Nachbarn."
    doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
    text = "".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    order = [
        text.index(t) for t in ("Schlüssel beim Nachbarn", "Unterschriften", "Lehren / Sicherheit", "Zugang Hinterhof")
    ]
    assert order == sorted(order)
    assert text.count("Zugang Hinterhof") == 1


_HANDOVER = {
    "uebergabeAn": "Immobilien-Treuhand Musterdorf AG, Bewirtschaftung Wohnliegenschaften, Sabine Muster-Beispiel",
    "uebergabeTelefon": "061 555 01 42",
    "uebergabeAt": "24.12.2026 02:40",
    "uebergabeZustand": "Brand gelöscht, Wohnung 2. OG links nicht bewohnbar.\n\n"
    "1. PV-Anlage unter Spannung. Dach nicht betreten.\n2. Decke im 2. OG durchnässt.",
}


def _handover_payload(**meta):
    payload = _signature_payload([])
    return payload.model_copy(update={"meta": payload.meta.model_copy(update=meta)})


def test_the_handover_block_stands_above_the_signatures_with_a_line_for_the_receiver():
    """Übergabe Einsatzort (24.12.2026): the receiver with the phone, the time and the one text,
    then the receiver's own line – all above «Unterschriften», so the Einsatzleiter and the
    Kommandant sign it. The text keeps its writer's line breaks; the receiver's long name wraps."""
    pdf = compose_report_pdf(_handover_payload(**_HANDOVER), {})
    doc = pdfium.PdfDocument(pdf)
    text = "".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))
    order = [
        text.index(t)
        for t in (
            "Partnerorganisationen",
            "Übergabe Einsatzort",
            "Übergeben an:",
            "Zustand und offene Gefahren:",
            "Brand gelöscht",
            "Empfänger:",
            "Unterschriften",
            "Kommandant:",
        )
    ]
    assert order == sorted(order)
    for said in ("Sabine Muster-Beispiel", "061 555 01 42", "Zeit der Übergabe: 24.12.2026 02:40"):
        assert said in text
    lines = [ln.strip() for ln in text.splitlines()]
    assert any(ln.startswith("1. PV-Anlage") for ln in lines) and any(ln.startswith("2. Decke") for ln in lines)
    # three Visum lines now: the receiver's (empty, for a pen), the Einsatzleiter's, the Kommandant's
    assert sum("Ort, Datum" in ln for ln in lines) == 3
    assert "Am Bildschirm unterschrieben" not in text
    # the block and the signatures that cover it share a sheet
    assert "Übergabe Einsatzort" in _signoff_page(pdf).get_textpage().get_text_range()


def test_a_handover_that_fits_under_the_rest_starts_no_new_sheet():
    """The block and the signatures keep together; that alone must not cost a sheet."""
    bare = pdfium.PdfDocument(compose_report_pdf(_signature_payload([]), {}))
    short = {**_HANDOVER, "uebergabeZustand": "Brand gelöscht."}
    assert len(pdfium.PdfDocument(compose_report_pdf(_handover_payload(**short), {}))) == len(bare)


@pytest.mark.parametrize("dangers", [45, 90])
def test_a_handover_longer_than_a_sheet_keeps_its_end_with_the_receivers_line(dangers):
    long = "\n".join(f"{i}. Gefahr Nummer {i} bleibt bestehen." for i in range(1, dangers + 1))
    doc = pdfium.PdfDocument(
        compose_report_pdf(_handover_payload(uebergabeAn="Frau Muster", uebergabeZustand=long), {})
    )
    pages = [doc[i].get_textpage().get_text_range() for i in range(len(doc))]
    text = "".join(pages)
    assert [text.count(f"{i}. Gefahr Nummer {i} ") for i in range(1, dangers + 1)] == [1] * dangers
    signed = next(p for p in pages if "Empfänger:" in p)
    assert f"{dangers}. Gefahr Nummer {dangers} " in signed and f"{dangers - 3}. Gefahr" in signed


def test_a_long_receiver_prints_to_its_last_word():
    """The receiver is part of what is signed: the sheet on the screen shows it whole, so does the paper."""
    name = " ".join(["Verwaltung Musterdorf AG, Abteilung Wohnliegenschaften,"] * 12) + " Frau Schlusswort"
    doc = pdfium.PdfDocument(compose_report_pdf(_handover_payload(**{**_HANDOVER, "uebergabeAn": name}), {}))
    assert "Schlusswort" in "".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))


@pytest.mark.parametrize(
    "name",
    [
        "Frau Muster",
        "Verwaltung Musterdorf AG, Abteilung Wohnliegenschaften, Frau Muster",
        "Immobilien-Treuhand Musterdorf-Leimental AG, Bewirtschaftung Wohnliegenschaften, Sabine Hohenstein-Oberholzer",
    ],
)
def test_the_receivers_strokes_print_beside_a_name_of_any_length(name):
    """The name must not take the room of the strokes: the paper said «Am Bildschirm unterschrieben»
    and showed no signature."""

    def paper(signed: bool):
        payload = _handover_payload(**{**_HANDOVER, "uebergabeAn": name})
        sig = {
            "name": name,
            "placeDate": "Musterdorf, 24.12.2026",
            "at": "24.12.2026 02:41",
            "checksum": "4f2a 91c7 0be3",
        }
        if signed:
            sig = HandoverSignatureIn.model_validate({**sig, "strokes": _STROKES})
            payload = payload.model_copy(update={"handoverSignature": sig})
        doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
        return [doc[i] for i in range(len(doc))]

    def drawn(pages) -> int:
        """The paths taller than a rule and wider than a tick: here only a signature adds one."""
        boxes = [o.get_bounds() for p in pages for o in p.get_objects() if o.type == pdfium_c.FPDF_PAGEOBJ_PATH]
        return len([b for b in boxes if b[3] - b[1] > 8 and b[2] - b[0] > 20])

    pages = paper(signed=True)
    assert drawn(pages) == drawn(paper(signed=False)) + 1
    text = " ".join(" ".join(p.get_textpage().get_text_range() for p in pages).split())
    assert text.count(name) == 2 and "Am Bildschirm unterschrieben 24.12.2026 02:41" in text


def test_a_rapport_without_a_handover_prints_no_block_and_one_with_a_receiver_only_asks_for_the_rest():
    """The handover is optional: no record, no block – the sheet is the one it was. A handover with
    only its receiver prints write-in lines for the text, as every empty field of the form does."""
    bare = _signoff_page(compose_report_pdf(_signature_payload([]), {})).get_textpage().get_text_range()
    assert "Übergabe Einsatzort" not in bare and "Empfänger" not in bare
    # …and nothing of it goes into the stored payload of an Einsatz that has none
    assert not [k for k in _signature_payload([]).meta.model_dump() if k.startswith("uebergabe")]

    some = _signoff_page(compose_report_pdf(_handover_payload(uebergabeAn="Polizei Musterdorf"), {}))
    text = some.get_textpage().get_text_range()
    assert "Übergeben an: Polizei Musterdorf" in text and "Zustand und offene Gefahren:" in text


def test_an_unsigned_rapport_prints_no_signature_line():
    page = _signoff_page(compose_report_pdf(_signature_payload([]), {}))
    assert "Am Bildschirm unterschrieben" not in page.get_textpage().get_text_range()


def test_ort_datum_is_prefilled_with_the_place_and_only_the_einsatzleiter_gets_the_date():
    """Signed by pen (25.11.2026, owner): both sign at the station. The EL signs the day it prints,
    so his «Ort, Datum» is filled in whole; the Kommandant may sign days later, so his carries the
    place and leaves the date to the pen."""
    payload = _signature_payload([]).model_copy(update={"elPlaceDate": "Oberwil, 25.11.2026", "signPlace": "Oberwil"})
    text = _signoff_page(compose_report_pdf(payload, {})).get_textpage().get_text_range()
    lines = [ln for ln in text.splitlines() if "Ort, Datum" in ln]
    assert len(lines) == 2
    assert "Oberwil, 25.11.2026" in lines[0]
    assert "Oberwil," in lines[1] and "25.11.2026" not in lines[1]


def test_signature_strokes_are_bounded():
    """A payload can never make the composer draw an unbounded number of segments."""
    huge = {"w": 1000, "h": 300, "d": [[1, 2] * 5000] * 500 + [[1]]}
    payload = _signature_payload([{"role": "el", "strokes": huge}])
    d = payload.signatures[0].strokes.d
    assert len(d) == 200
    assert max(len(s) for s in d) == 4000
    compose_report_pdf(payload, {})  # and it still composes


def _all_text(pdf: bytes) -> str:
    doc = pdfium.PdfDocument(pdf)
    return "\n".join(doc[i].get_textpage().get_text_range() for i in range(len(doc)))


def _skizze_payload(annos: list[dict]) -> ReportPayload:
    return ReportPayload.model_validate(
        {
            "incident": {"title": "Skizze-Probe", "id": "p"},
            "generatedAt": "23.10.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "planPages": [{"label": "Tafel · Skizze", "blankAspect": 0.707, "annos": annos}],
        }
    )


def test_a_skizze_with_a_linie_and_a_flaeche_reaches_the_rapport():
    """Plan points are stored as `[x, y, floor]` since 22.07.2026, and the client sends them as
    stored. The renderer unpacked two, threw, and the composer skipped the page — so every
    Tafel-Skizze carrying a Linie or a Fläche left the Rapport without its picture."""
    payload = _skizze_payload(
        [
            {"kind": "draw", "pts": [[0.25, 0.46, 0], [0.6, 0.5, 0], [0.7, 0.3, 0]], "color": "#d23"},
            {"kind": "area", "pts": [[0.1, 0.1, 0], [0.3, 0.1, 0], [0.2, 0.3, 0]], "label": "Brandabschnitt"},
        ]
    )
    text = _all_text(compose_report_pdf(payload, {}))
    assert "Tafel · Skizze" in text
    assert "konnte nicht gedruckt werden" not in text


def test_a_figure_page_that_fails_to_render_says_so_on_the_paper(monkeypatch, caplog):
    """A sheet the renderer cannot draw must not vanish without a word: the reader of the Rapport
    is told which page is missing, and the server log says so at ERROR."""
    from app import kroki

    def broken(*_a, **_k):
        raise ValueError("boom")

    monkeypatch.setattr(kroki, "render_blank_page", broken)
    with caplog.at_level("ERROR"):
        text = _all_text(compose_report_pdf(_skizze_payload([]), {}))
    assert "Seite «Tafel · Skizze» konnte nicht gedruckt werden" in text
    assert any(r.levelname == "ERROR" and "Tafel · Skizze" in r.getMessage() for r in caplog.records)


def test_the_journal_bereich_never_breaks_a_word():
    """«Sofortmassnahme» printed as «Sofortmassna / hme» on every such row: the Bereich column was
    24 mm, sized before typed entries printed their Art there. The columns now fit their labels —
    and a one-day Einsatz prints the time alone, with its date once in the heading."""
    payload = ReportPayload.model_validate(
        {
            "incident": {"title": "Journal-Probe", "id": "p"},
            "generatedAt": "23.10.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "journalDay": "23.10.2026",
            "journal": [
                {"timeLabel": "07:03", "area": "Info", "text": "Eintreffen am Einsatzort"},
                {"timeLabel": "07:23", "area": "Sofortmassnahme", "text": "Hauswart meldet: 1 Person vermisst"},
            ],
        }
    )
    pdf = compose_report_pdf(payload, {})
    text = _all_text(pdf)
    assert "Einsatzjournal · 23.10.2026" in text
    assert "Sofortmassnahme" in text


def _beilagen_payload(n: int) -> ReportPayload:
    return ReportPayload.model_validate(
        {
            "incident": {"title": "Beilagen-Probe", "id": "p"},
            "generatedAt": "05.12.2026 01:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "attachments": [{"url": f"/api/media/a{i}"} for i in range(n)],
        }
    )


def _jpeg(w: int, h: int, orientation: int = 1) -> bytes:
    exif = Image.Exif()
    exif[0x0112] = orientation
    b = io.BytesIO()
    Image.new("RGB", (w, h), (30, 60, 200)).save(b, "JPEG", exif=exif)
    return b.getvalue()


def test_a_rapport_holds_one_decoded_photo_at_a_time():
    """ReportLab decodes every placed picture to name it in the PDF and kept each raster until the
    whole Rapport was built: six Beilagen of a 50 MP photo peaked at 2.2 GB. Python's own
    allocations show it: six 2000 × 1500 photos held seven rasters; now at most two at a time (the
    raster and ReportLab's hash input)."""
    import tracemalloc

    photo = _jpeg(2000, 1500)
    raster = 2000 * 1500 * 3
    payload = _beilagen_payload(6)
    compose_report_pdf(payload, {})  # fonts and styles load once, outside the measurement
    tracemalloc.start()
    try:
        compose_report_pdf(payload, {f"photo:/api/media/a{i}": photo for i in range(6)})
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < 3 * raster, f"peak {peak / 2**20:.0f} MB for six photos of {raster / 2**20:.0f} MB each"


def test_a_released_photo_prints_the_same_pdf(monkeypatch):
    """The hard rule of the memory fix: the PDF is byte-for-byte the one ReportLab's own Image
    flowable gives – a JPEG, a JPEG turned by its EXIF tag, a WebP, and a logo PNG with alpha."""
    from reportlab import rl_config
    from reportlab.platypus import Image as RLImage

    from app.report import styles

    monkeypatch.setattr(rl_config, "invariant", 1)  # no creation date or random document id
    rgba = io.BytesIO()
    Image.new("RGBA", (400, 120), (200, 20, 20, 128)).save(rgba, "PNG")
    webp = io.BytesIO()
    Image.new("RGB", (1200, 800), (20, 160, 60)).save(webp, "WEBP")
    figs = {
        "logo": rgba.getvalue(),
        "photo:/api/media/a0": _jpeg(1200, 900),
        "photo:/api/media/a1": _jpeg(1200, 900, orientation=6),
        "photo:/api/media/a2": _jpeg(900, 1200),
        "photo:/api/media/a3": webp.getvalue(),
    }
    ours = compose_report_pdf(_beilagen_payload(4), figs)
    monkeypatch.setattr(
        styles, "_Picture", lambda data, width, height: RLImage(io.BytesIO(data), width=width, height=height)
    )
    assert ours == compose_report_pdf(_beilagen_payload(4), figs)


_RED_SQUARE = (
    '<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="#e8392b"/></svg>'
)


def _legend_payload(*pages: tuple[float, list[str]], caption: str | None = None) -> ReportPayload:
    """Blank Skizze pages (height / width, symbol captions): every caption is a numbered legend line.
    `caption` is the muted line under each page's heading."""
    return ReportPayload.model_validate(
        {
            "incident": {"title": "Legende", "id": "p"},
            "generatedAt": "23.10.2026 09:00",
            "proof": {"statusLabel": "intakt", "count": 1, "head": "0"},
            "planPages": [
                {
                    "label": f"Tafel · Skizze {n + 1}",
                    "caption": caption,
                    "blankAspect": aspect,
                    "annos": [
                        {
                            "kind": "symbol",
                            "x": 0.1 + 0.1 * (i % 8),
                            "y": 0.1 + 0.1 * (i // 8),
                            "symbolSvg": _RED_SQUARE,
                            "caption": c,
                        }
                        for i, c in enumerate(captions)
                    ],
                }
                for n, (aspect, captions) in enumerate(pages)
            ],
        }
    )


_LONG_CAPTION = (
    "Atemschutz-Sammelplatz beim Haupteingang Nord, Zufahrt über Hauptstrasse, Wasserbezug ab Hydrant H12 Ost"
)


def test_a_wrapping_legend_stays_on_its_pictures_sheet():
    """Symbol captions of 104 characters wrap to three lines in the legend's half-width columns
    on a portrait sheet. The legend measured one line per row, so the picture took the room and
    the last rows printed on a sheet of their own, away from the discs they explain. Four of
    them, and twenty – a legend that still fits beside a smaller picture is not split either."""
    for n in (4, 20):
        doc = pdfium.PdfDocument(compose_report_pdf(_legend_payload((1.414, [_LONG_CAPTION] * n)), {}))
        texts = [doc[i].get_textpage().get_text_range() for i in range(len(doc))]
        sheet = next(i for i, t in enumerate(texts) if "Tafel · Skizze 1" in t)
        assert [i for i, t in enumerate(texts) if "Hydrant" in t] == [sheet], n
        assert sheet == len(doc) - 1, n  # nothing after the picture's sheet


def test_a_dense_wrapping_legend_leaves_the_picture_a_quarter_of_its_sheet():
    """A legend of long captions that cannot fit beside the picture leaves it a quarter of the
    room, and the legend runs on to the next sheet – the picture never gets a height of zero or
    below. Portrait with 40, and landscape with 68, where the one-line rows alone overfill it."""
    for aspect, n in ((1.414, 40), (0.707, 68)):
        doc = pdfium.PdfDocument(compose_report_pdf(_legend_payload((aspect, [_LONG_CAPTION] * n)), {}))
        page = doc[1]
        (picture,) = [o for o in page.get_objects() if o.type == pdfium_c.FPDF_PAGEOBJ_IMAGE]
        _, bottom, _, top = picture.get_bounds()
        assert top - bottom > page.get_height() / 8, n


def test_a_legend_that_does_not_wrap_prints_the_same_pdf(monkeypatch):
    """The hard rule of the wrap measure: with no wrapping row the PDF is byte-for-byte the one
    the one-line-per-row measure gave – landscape and portrait, odd and even line counts."""
    from reportlab import rl_config
    from reportlab.lib.units import mm

    from app.report import compose

    monkeypatch.setattr(rl_config, "invariant", 1)  # no creation date or random document id
    payload = _legend_payload((1.414, ["Melder 3. OG", "Fahrer Keller", "O₂ 20,4"]), (0.707, ["Brandherd"] * 4))
    ours = compose_report_pdf(payload, {})
    monkeypatch.setattr(
        compose, "_legend_height", lambda lines, *_: (5 * mm + ((len(lines) + 1) // 2) * 4.6 * mm) if lines else 0.0
    )
    assert ours == compose_report_pdf(payload, {})


_LONG_PAGE_CAPTION = (
    "Brand Mehrfamilienhaus, Hauptstrasse 12, Oberwil · Stand 05.12.2026 03:14 · gezeichnet von Gruppenführer "
    "Keller nach Rückmeldung Atemschutztrupp 2 aus dem 3. Obergeschoss, Treppenhaus rauchfrei, Lift ausser Betrieb"
)


def test_a_wrapping_page_caption_keeps_the_legend_on_its_pictures_sheet():
    """A plan or Kroki page's caption wraps under its heading. The 22 mm above the picture hold one
    caption line, so the further lines pushed the last legend rows onto a sheet of their own –
    Tafel photo pages already measured their caption; now every figure page does."""
    rows = [f"Abschnitt {i + 1}" for i in range(20)]  # enough that the picture fills the height
    for aspect in (1.414, 0.707):
        payload = _legend_payload((aspect, rows), caption=_LONG_PAGE_CAPTION)
        doc = pdfium.PdfDocument(compose_report_pdf(payload, {}))
        texts = [doc[i].get_textpage().get_text_range() for i in range(len(doc))]
        sheet = next(i for i, t in enumerate(texts) if "Tafel · Skizze 1" in t)
        assert [i for i, t in enumerate(texts) if "Abschnitt 20" in t] == [sheet], aspect
        assert sheet == len(doc) - 1, aspect  # nothing after the picture's sheet


def test_a_page_caption_that_does_not_wrap_prints_the_same_pdf(monkeypatch):
    """The hard rule of the caption measure: a figure page whose caption fits on one line prints
    byte-for-byte as before, when only Tafel photo pages measured their caption – the Kroki and
    plan pages, landscape and portrait, with and without a legend; a blank caption too."""
    from reportlab import rl_config

    from app.report import compose

    monkeypatch.setattr(rl_config, "invariant", 1)  # no creation date or random document id
    measure = compose._caption_extra
    for caption in ("Brand MFH · 05.12.2026 03:14", " "):
        plans = _legend_payload((1.414, ["Melder 3. OG", "Fahrer Keller", "O₂ 20,4"]), (0.707, []), caption=caption)
        payload = ReportPayload.model_validate(
            {
                **plans.model_dump(),
                # a real Kroki page with no network: an unknown tile host prints the grey base
                "kroki": {
                    "tiles": "https://tiles.invalid/{z}/{x}/{y}.png",
                    "entities": [{"coord": [7.55, 47.51], "symbol": "VKF Feuer"}],
                },
                "krokiCaption": caption,
            }
        )
        monkeypatch.setattr(compose, "_caption_extra", measure)
        ours = compose_report_pdf(payload, {})
        monkeypatch.setattr(compose, "_caption_extra", lambda *_: 0.0)
        assert ours == compose_report_pdf(payload, {}), repr(caption)
