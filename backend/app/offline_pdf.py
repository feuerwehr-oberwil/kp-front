"""Readable copy of a tablet's offline record. The ZIP keeps the unmodified source and files."""

import datetime
import io
from zoneinfo import ZoneInfo

from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

from . import kroki
from .report.kroki_view import _KROKI_PX, _kroki_view
from .report.schema import KrokiIn
from .report.styles import _esc, _fit_image, _styles

_TZ = ZoneInfo("Europe/Zurich")


def _stamp(value: str) -> str:
    """Keep the clock text of old rows that lack an absolute timestamp."""
    try:
        at = datetime.datetime.fromisoformat(value)
    except ValueError:
        return value
    return (at.astimezone(_TZ) if at.tzinfo else at).strftime("%d.%m.%Y · %H:%M")


def _map(scene: KrokiIn, legend: list[str]) -> bytes:
    """Render the tablet scene with the same framing and approved tile sources as the Rapport."""
    pack = kroki.get_pack()
    if pack is None:
        raise ValueError("Symbolsatz fehlt")
    width, height = _KROKI_PX
    view = _kroki_view(scene, width, height)
    drawing = kroki.KrokiScene(
        entities=[item.model_dump() for item in scene.entities],
        drawings=[item.model_dump() for item in scene.drawings],
    )
    buf = io.BytesIO()
    with kroki.render_kroki(
        drawing,
        pack,
        kroki.approved_tile_template(scene.tiles),
        width=width,
        height=height,
        view=view,
        cache=kroki.get_tile_cache(),
        sym_mul=kroki.kroki_symbol_mul(view.overlay_z if view.overlay_z is not None else view.z),
        max_tile_z=scene.maxTileZoom or 19,
        attribution=scene.attribution,
        legend_out=legend,
    ) as image:
        image.save(buf, "PNG")
    return buf.getvalue()


def render_offline_pdf(payload: dict, files: list[bytes]) -> bytes:
    """Print the tablet's Verlauf and cross-reference its photos without loading the live Einsatz."""
    source = payload["source"]
    buf = io.BytesIO()
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        title="Beilage · Offline erfasster Einsatz",
        leftMargin=18 * mm,
        rightMargin=18 * mm,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
    )
    styles = _styles()
    story: list = []

    def line(text: str, style: str = "body") -> None:
        story.append(Paragraph(_esc(text).replace("\n", "<br/>"), styles[style]))

    def picture(data: bytes) -> None:
        image = _fit_image(data, 168 * mm, 200 * mm)
        if image is None:
            raise ValueError("Bild fehlt in der Beilage")
        story.append(image)

    line("Übung · Offline erfasst" if source.get("is_exercise") else "Einsatz · Offline erfasst", "eyebrow")
    line(source["title"], "title")
    line(" · ".join(filter(None, [_stamp(payload["started_at"]), source.get("address")])), "subline")
    if source.get("text"):
        line(source["text"])
    line("Verlauf", "h2")
    photos = []
    links: dict[str, list[str]] = {}
    for item, data in zip(payload["media"], files, strict=True):
        if item["kind"] == "photo":
            photos.append((item, data))
            name = f"Foto {len(photos)}"
        else:
            name = f"{item['filename']} (ZIP)"
        links.setdefault(item["rowId"], []).append(name)
    for row in payload["lines"]:
        line(" · ".join([_stamp(row["at"]), *links.get(row["id"], [])]), "label")
        if row["text"]:
            line(row["text"])
        story.append(Spacer(1, 2 * mm))
    if not payload["lines"]:
        line("Keine Einträge", "muted")
    line("Die Originaldaten und alle Dateien liegen im ZIP.", "muted")
    if payload.get("kroki"):
        story.append(PageBreak())
        line("Lagekarte", "h2")
        legend: list[str] = []
        picture(_map(KrokiIn.model_validate(payload["kroki"]), legend))
        for entry in legend:
            line(entry, "cell")
    for number, (item, data) in enumerate(photos, 1):
        story.append(PageBreak())
        line(f"Foto {number}", "h2")
        line(f"{_stamp(item['createdAt'])} · {item['filename']}", "subline")
        picture(data)
    doc.build(story)
    return buf.getvalue()
