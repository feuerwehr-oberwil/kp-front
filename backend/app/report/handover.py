"""«Übergabe Einsatzort» on paper: the handover of the site to its receiver.

The block of the Rapport, above «Unterschriften» (`handover_story`, called by `compose_report_pdf`).
Rules for this area: docs/rapport.md · Übergabe Einsatzort.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from reportlab.lib.units import mm
from reportlab.platypus import Flowable, KeepTogether, Paragraph, Spacer

from .labels import L
from .styles import _esc, _FormRows

if TYPE_CHECKING:
    from collections.abc import Callable

    from reportlab.lib.styles import ParagraphStyle

    from .schema import HandoverSignatureIn, ReportMetaIn


def handover_filled(m: ReportMetaIn) -> bool:
    """Was anything of the handover recorded? An Einsatz without one prints no block: the record is
    optional, and an empty form of it on every Rapport would only cost paper."""
    return any((m.uebergabeAn, m.uebergabeTelefon, m.uebergabeAt, m.uebergabeZustand))


def receiver_rows(m: ReportMetaIn, inner_w: float) -> _FormRows:
    """To whom, when, and their phone – a recorded value on its line, a write-in rule where none is."""
    return _FormRows(
        inner_w,
        [
            # a Verwaltung with its department and a name is long: the whole width, it wraps, it is never cut
            [{"label": L["handoverTo"], "w": 1, "value": m.uebergabeAn, "lines": 4}],
            [
                {"label": L["kontaktpersonTelefon"], "w": 0.5, "value": m.uebergabeTelefon, "tel": True},
                {"label": L["handoverAt"], "w": 0.5, "value": m.uebergabeAt},
            ],
        ],
    )


def state_text(text: str, body: ParagraphStyle) -> Paragraph:
    """The ONE text of the handover, with the line breaks its writer made: a numbered danger stays
    on a line of its own."""
    return Paragraph(_esc(text).replace("\n", "<br/>"), body)


def receiver_line(inner_w: float, sig: HandoverSignatureIn | None) -> _FormRows:
    """The receiver's Visum line – the look of the Rapport's own: «Ort, Datum» and the line to sign
    on. Signed on the screen (`sig`, already checked against the stored record): the name, the
    strokes and «Am Bildschirm unterschrieben …». Else both rules stay empty, for a pen."""
    signed = (
        {"value": sig.name or None, "ink": sig.strokes, "foot": L["sigOnScreen"].format(at=sig.at, sum=sig.checksum)}
        if sig
        else {"value": None}
    )
    return _FormRows(
        inner_w,
        [
            [
                {"label": L["sigOrtDatum"], "w": 0.4, "value": (sig.placeDate or None) if sig else None},
                {"label": L["handoverReceiver"], "w": 0.6, "sign": True, **signed},
            ]
        ],
        pitch=11.5 * mm,
    )


def handover_story(
    m: ReportMetaIn,
    sig: HandoverSignatureIn | None,
    inner_w: float,
    st: dict[str, ParagraphStyle],
    head: Callable[[str], list[Flowable]],
    write_lines: Callable[[int], Flowable],
) -> list[Flowable]:
    """The Rapport's block «Übergabe Einsatzort»; nothing when no handover was recorded. It stands
    ABOVE «Unterschriften»: the Einsatzleiter and the Kommandant sign it with the rest."""
    if not handover_filled(m):
        return []
    text: Flowable = state_text(m.uebergabeZustand, st["body"]) if m.uebergabeZustand else write_lines(3)
    return [
        *head(L["handover"]),
        receiver_rows(m, inner_w),
        Spacer(1, 4 * mm),
        Paragraph(f"{_esc(L['handoverState'])}:", st["muted"]),
        Spacer(1, 1 * mm),
        text,
        # the line belongs to the text it confirms: never alone at the top of the next sheet
        KeepTogether([Spacer(1, 2 * mm), receiver_line(inner_w, sig), Spacer(1, 3 * mm)]),
    ]
