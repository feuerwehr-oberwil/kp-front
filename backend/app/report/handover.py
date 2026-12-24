"""«Übergabe Einsatzort» on paper: the handover of the site to its receiver.

Two papers: the block of the Rapport, above «Unterschriften» (`handover_story`, called by
`compose_report_pdf`), and the receiver's own copy, the one-page sheet «Übergabeprotokoll»
(`compose_handover_pdf`, POST …/handover/pdf). Rules for this area: docs/rapport.md · Übergabe
Einsatzort.
"""

from __future__ import annotations

import io
from typing import TYPE_CHECKING

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import (
    BaseDocTemplate,
    Flowable,
    Frame,
    HRFlowable,
    KeepTogether,
    PageTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
)

from .labels import _LINE_STUB, _WRITE_DASH, L
from .styles import _WRITE, _esc, _FormRows, _logo_flowable, _NumberedCanvas, _str_w, _styles

if TYPE_CHECKING:
    from collections.abc import Callable

    from reportlab.lib.styles import ParagraphStyle

    from .schema import HandoverSheetMeta, HandoverSheetPayload, HandoverSignatureIn, ReportMetaIn


#: lines for the receiver: far more than any name needs, and still less than a sheet. The name is
#: part of what the receiver signs, so the paper never ends it in «…»
_NAME_LINES = 40


def handover_filled(m: ReportMetaIn | HandoverSheetMeta) -> bool:
    """Was anything of the handover recorded? An Einsatz without one prints no block: the record is
    optional, and an empty form of it on every Rapport would only cost paper."""
    return any((m.uebergabeAn, m.uebergabeTelefon, m.uebergabeAt, m.uebergabeZustand))


def receiver_rows(m: ReportMetaIn | HandoverSheetMeta, inner_w: float) -> _FormRows:
    """To whom, when, and their phone – a recorded value on its line, a write-in rule where none is."""
    return _FormRows(
        inner_w,
        [
            # a Verwaltung with its department and a name is long: the whole width, it wraps, it is never cut
            [{"label": L["handoverTo"], "w": 1, "value": m.uebergabeAn, "lines": _NAME_LINES}],
            [
                {"label": L["kontaktpersonTelefon"], "w": 0.5, "value": m.uebergabeTelefon, "tel": True},
                {"label": L["handoverAt"], "w": 0.5, "value": m.uebergabeAt},
            ],
        ],
    )


#: the lines of the text that stay with the receiver's line when the page breaks between them
_TAIL_LINES = 4


def state_text(text: str, body: ParagraphStyle, inner_w: float) -> tuple[list[Flowable], list[Flowable]]:
    """The ONE text of the handover, with the line breaks its writer made: a numbered danger stays
    on a line of its own. In two parts that print as one: the text down to its last lines, and
    those last lines – the caller keeps them with the line the receiver signs, which would else
    stand on a page that says nothing of what it confirms."""
    p = Paragraph(_esc(text.strip()).replace("\n", "<br/>"), body)
    _, height = p.wrap(inner_w, 0)
    parts = p.split(inner_w, height - _TAIL_LINES * body.leading) if height > _TAIL_LINES * body.leading else []
    return ([parts[0]], parts[1:]) if len(parts) > 1 else ([], [p])


#: the least width the strokes get beside the receiver's name; a name that leaves less stands on a line of its own
_INK_MIN_W = 35 * mm


def receiver_line(inner_w: float, sig: HandoverSignatureIn | None) -> _FormRows:
    """The receiver's Visum line – the look of the Rapport's own: «Ort, Datum» and the line to sign
    on. Signed on the screen (`sig`, already checked against the stored record): the name, the
    strokes and «Am Bildschirm unterschrieben …». Else both rules stay empty, for a pen. A name too
    long to share the line with the strokes – a Verwaltung with its department – stands whole above it."""
    place = {"label": L["sigOrtDatum"], "w": 0.4, "value": (sig.placeDate or None) if sig else None}
    line = {"label": L["handoverReceiver"], "w": 0.6, "sign": True, "value": None}
    if not sig:
        return _FormRows(inner_w, [[place, line]], pitch=11.5 * mm)
    line |= {"ink": sig.strokes, "foot": L["sigOnScreen"].format(at=sig.at, sum=sig.checksum)}
    label_w = _str_w(f"{L['handoverReceiver']}:", "Helvetica", 9.5)
    if inner_w * 0.6 - label_w - _str_w(sig.name, "Helvetica", 9) - 8 * mm >= _INK_MIN_W:
        return _FormRows(inner_w, [[place, line | {"value": sig.name or None}]], pitch=11.5 * mm)
    name = {"label": L["handoverReceiver"], "w": 1, "value": sig.name, "lines": _NAME_LINES}
    return _FormRows(inner_w, [[name], [place, line | {"label": L["handoverSignature"]}]], pitch=11.5 * mm)


def handover_story(
    m: ReportMetaIn,
    sig: HandoverSignatureIn | None,
    inner_w: float,
    st: dict[str, ParagraphStyle],
    head: Callable[[str], list[Flowable]],
    write_lines: Callable[[int], Flowable],
) -> tuple[list[Flowable], list[Flowable]]:
    """The Rapport's block «Übergabe Einsatzort»; nothing when no handover was recorded. It stands
    ABOVE «Unterschriften»: the Einsatzleiter and the Kommandant sign it with the rest. In two
    parts: what may run over a page, and the end of the text with the line the receiver signs –
    `compose_report_pdf` keeps those together."""
    if not handover_filled(m):
        return [], []
    text, tail = state_text(m.uebergabeZustand, st["body"], inner_w) if m.uebergabeZustand else ([], [write_lines(3)])
    return (
        [
            *head(L["handover"]),
            receiver_rows(m, inner_w),
            Spacer(1, 4 * mm),
            Paragraph(f"{_esc(L['handoverState'])}:", st["muted"]),
            Spacer(1, 1 * mm),
            *text,
        ],
        [*tail, Spacer(1, 2 * mm), receiver_line(inner_w, sig), Spacer(1, 3 * mm)],
    )


def compose_handover_pdf(payload: HandoverSheetPayload, logo: bytes | None = None) -> bytes:
    """The sheet «Übergabeprotokoll»: the receiver's copy of the handover, for somebody outside the
    station. The station's mark, the Einsatz (what, where, when), the Einsatzleiter by name, the
    receiver, the time, the one text, the receiver's line. A value that was not recorded is a
    write-in rule, so the sheet also works with a pen. One page for any usual text; a text longer
    than the sheet runs on, it is never cut."""
    st = _styles()
    buf = io.BytesIO()
    pw, ph = A4
    margin = 14 * mm
    inner_w = pw - 2 * margin
    doc = BaseDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=margin,
        rightMargin=margin,
        topMargin=margin,
        bottomMargin=margin,
        title=f"{L['handoverSheet']} — {payload.incident.title}",
        author="KP Front",
    )
    frame = Frame(margin, margin, inner_w, ph - 2 * margin, id="p", leftPadding=0, rightPadding=0)
    doc.addPageTemplates([PageTemplate(id="portrait", frames=[frame], pagesize=A4)])
    m, inc = payload.meta, payload.incident

    def head(text: str) -> list[Flowable]:
        """A section heading as the Rapport sets it: the bold line, the dark rule, kept with what follows."""
        hr = HRFlowable(
            width="100%", thickness=1.1, color=colors.HexColor("#282828"), spaceBefore=0, spaceAfter=7, lineCap="butt"
        )
        hr.keepWithNext = 1
        return [Paragraph(_esc(text), st["h2"]), hr]

    def write_lines(n: int, row_h: float = 8 * mm) -> Table:
        """`n` dotted lines for a pen (the Rapport's own look)."""
        t = Table(
            [[Paragraph(_LINE_STUB, st["body"])] for _ in range(n)],
            colWidths=[inner_w],
            rowHeights=[row_h - 7, *[row_h] * (n - 1)],
        )
        t.setStyle(
            TableStyle(
                [
                    ("LINEBELOW", (0, 0), (-1, -1), 0.5, _WRITE, *_WRITE_DASH),
                    ("VALIGN", (0, 0), (-1, -1), "BOTTOM"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ]
            )
        )
        return t

    story: list[Flowable] = []
    if inc.isExercise:
        story.append(Paragraph(_esc(L["exercise"]), st["exercise"]))
    title = Paragraph(_esc(L["handoverSheet"]), st["title"])
    subtitle = Paragraph(_esc(f"{L['generatedAt']}: {payload.generatedAt}"), st["muted"])
    mark = _logo_flowable(logo)
    if mark is None:
        story += [title, subtitle]
    else:
        # mark and title on one line, the Rapport's letterhead
        lw = mark.drawWidth + 5 * mm
        letterhead = Table([[mark, [title, subtitle]]], colWidths=[lw, inner_w - lw])
        letterhead.setStyle(
            TableStyle(
                [
                    ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ]
            )
        )
        story.append(letterhead)
    story.append(Spacer(1, 10))
    # the Einsatz: what, where, when, and who led it – and to whom the site went
    story.append(
        _FormRows(
            inner_w,
            [
                [
                    {"label": L["handoverEinsatz"], "w": 0.5, "value": inc.title},
                    {"label": L["alarmierung"], "w": 0.5, "value": m.alarmiertAt},
                ],
                [{"label": L["address"], "w": 1.0, "value": inc.address}],
                [
                    {"label": L["einsatzleiter"], "w": 0.5, "value": m.einsatzleiter},
                    {"label": L["handoverAt"], "w": 0.5, "value": m.uebergabeAt},
                ],
                [{"label": L["handoverTo"], "w": 1.0, "value": m.uebergabeAn, "lines": _NAME_LINES}],
                [{"label": L["kontaktpersonTelefon"], "w": 0.5, "value": m.uebergabeTelefon, "tel": True}],
            ],
            boxed=True,
        )
    )
    story.append(Spacer(1, 2))
    story += head(L["handoverState"])
    text, tail = state_text(m.uebergabeZustand, st["body"], inner_w) if m.uebergabeZustand else ([], [write_lines(6)])
    story += text
    # the end of the text, the confirmation and the line stay together: nobody signs a page that
    # does not say what for
    story.append(
        KeepTogether(
            [
                *tail,
                *head(L["handoverSignature"]),
                Paragraph(_esc(L["handoverConfirm"]), st["body"]),
                Spacer(1, 4 * mm),
                receiver_line(inner_w, payload.handoverSignature),
            ]
        )
    )

    class _Stamped(_NumberedCanvas):
        footer_label = " · ".join(x for x in (inc.title, m.alarmiertAt or payload.generatedAt) if x)
        page_label = L["handoverPage"]  # a lost page shows: the receiver has no staple and no app

    doc.build(story, canvasmaker=_Stamped)
    return buf.getvalue()
