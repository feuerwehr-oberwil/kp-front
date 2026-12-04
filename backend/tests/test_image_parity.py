"""THE HARD RULE of the pixel limits (app/image_safety), checked mechanically: a picture within the
budget gives the SAME ENCODED BYTES as main did – the Verlauf thumbnail (api/media · _render_thumb)
and the Objektbesuch report photo (object_visit_report · downscale_photo / _photo_flowable).

The reference functions below are main's code at 16e26c93c, copied verbatim apart from the storage
write. Where main raises, the new code must raise the same way.
"""

import io
import struct
import zlib
from collections.abc import Callable

import pytest
from PIL import Image, ImageDraw, ImageOps

import app.storage as storage_mod
from app import object_visit_report
from app.api import media as media_mod

# --- main (16e26c93c) ---------------------------------------------------------------------------


def main_render_thumb(source_path: str) -> bytes:
    """api/media.py · _render_thumb on main, returning the bytes it stored."""
    with Image.open(source_path) as opened:
        im = ImageOps.exif_transpose(opened) or opened
        im.thumbnail((320, 320))
        buf = io.BytesIO()
        im.convert("RGB").save(buf, format="JPEG", quality=78, optimize=True)
    return buf.getvalue()


def main_downscale_photo(data: bytes) -> bytes | None:
    """object_visit_report.py · downscale_photo on main (and the same steps in _photo_flowable)."""
    try:
        with Image.open(io.BytesIO(data)) as opened:
            im = ImageOps.exif_transpose(opened) or opened
            im.thumbnail((1400, 1400))
            buf = io.BytesIO()
            im.convert("RGB").save(buf, format="JPEG", quality=82, optimize=True)
            return buf.getvalue()
    except Exception:  # noqa: BLE001 – main returned None for any unreadable photo
        return None


# --- the pictures -------------------------------------------------------------------------------

SIZE = (1600, 1000)  # larger than both edges, so both paths scale


def _scene(size: tuple[int, int] = SIZE) -> Image.Image:
    """Gradients plus a red block in the stored top-left corner: content to scale and a side to
    see which way up it came out."""
    w, h = size
    r = Image.linear_gradient("L").resize(size)
    g = Image.linear_gradient("L").rotate(90).resize(size)
    im = Image.merge("RGB", (r, g, Image.new("L", size, 120)))
    im.paste((220, 20, 20), (0, 0, w // 4, h // 4))
    return im


def _stripes(size: tuple[int, int], a: tuple[int, int, int], b: tuple[int, int, int]) -> Image.Image:
    im = Image.new("RGB", size, a)
    draw = ImageDraw.Draw(im)
    for x in range(0, size[0], 2):
        draw.line([(x, 0), (x, size[1])], fill=b)
    return im


def _exif(orientation: int | None) -> Image.Exif:
    exif = Image.Exif()
    if orientation is not None:
        exif[0x0112] = orientation
    return exif


def _save(im: Image.Image, fmt: str, **options: object) -> bytes:
    buf = io.BytesIO()
    im.save(buf, fmt, **options)
    return buf.getvalue()


def _chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def _exif_after_pixels(png: bytes) -> bytes:
    """The same PNG with its eXIf chunk moved behind IDAT (the PNG spec allows both places)."""
    i = png.index(b"eXIf") - 4
    length = int.from_bytes(png[i : i + 4], "big")
    exif_chunk = png[i : i + 12 + length]
    rest = png[:i] + png[i + 12 + length :]
    return rest[:-12] + exif_chunk + rest[-12:]


def _interlaced_png(im: Image.Image) -> bytes:
    """An Adam7-interlaced RGB PNG – Pillow reads them but cannot write them."""
    w, h = im.size
    px = im.convert("RGB").tobytes()
    raw = bytearray()
    for x0, y0, dx, dy in (
        (0, 0, 8, 8),
        (4, 0, 8, 8),
        (0, 4, 4, 8),
        (2, 0, 4, 4),
        (0, 2, 2, 4),
        (1, 0, 2, 2),
        (0, 1, 1, 2),
    ):
        if x0 >= w or y0 >= h:
            continue
        for y in range(y0, h, dy):
            raw.append(0)
            for x in range(x0, w, dx):
                raw += px[(y * w + x) * 3 : (y * w + x) * 3 + 3]
    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 1)
    return (
        b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(bytes(raw))) + _chunk(b"IEND", b"")
    )


def _palette(orientation: int) -> bytes:
    """A palette PNG of 1 px red / blue stripes with a transparent index – a nearest-neighbour tie
    on every other column."""
    im = Image.new("P", SIZE, 1)
    im.putpalette([0, 0, 0, 220, 20, 20, 20, 20, 220] + [0] * (256 - 3) * 3)
    draw = ImageDraw.Draw(im)
    for x in range(0, SIZE[0], 2):
        draw.line([(x, 0), (x, SIZE[1])], fill=2)
    draw.rectangle((0, 0, 40, 40), fill=0)
    return _save(im, "PNG", transparency=0, exif=_exif(orientation))


def _one_bit(orientation: int) -> bytes:
    im = Image.new("1", SIZE, 0)
    draw = ImageDraw.Draw(im)
    for x in range(0, SIZE[0], 2):
        draw.line([(x, 0), (x, SIZE[1])], fill=1)
    return _save(im, "PNG", exif=_exif(orientation))


PICTURES: dict[str, Callable[[], bytes]] = {
    "jpeg, no exif": lambda: _save(_scene(), "JPEG"),
    **{f"jpeg, orientation {o}": (lambda o=o: _save(_scene(), "JPEG", exif=_exif(o))) for o in range(1, 9)},
    "progressive jpeg, no exif": lambda: _save(_scene(), "JPEG", progressive=True),
    **{
        f"progressive jpeg, orientation {o}": (lambda o=o: _save(_scene(), "JPEG", progressive=True, exif=_exif(o)))
        for o in range(1, 9)
    },
    "cmyk jpeg": lambda: _save(_scene().convert("CMYK"), "JPEG", exif=_exif(6)),
    "grayscale jpeg": lambda: _save(_scene().convert("L"), "JPEG", exif=_exif(6)),
    "black-and-yellow stripes jpeg": lambda: _save(_stripes(SIZE, (0, 0, 0), (250, 220, 0)), "JPEG", exif=_exif(6)),
    "png rgb, orientation 6": lambda: _save(_scene(), "PNG", exif=_exif(6)),
    "png rgba": lambda: _save(_scene().convert("RGBA"), "PNG", exif=_exif(3)),
    # orientation 8 mirrors the stored x axis: nearest-neighbour samples land on the other stripe
    # when the scale comes before the turn
    "png palette, transparency, orientation 8": lambda: _palette(8),
    "png 1-bit, orientation 8": lambda: _one_bit(8),
    "png 16-bit": lambda: _save(Image.linear_gradient("L").resize(SIZE).convert("I;16"), "PNG"),
    "png interlaced": lambda: _interlaced_png(_scene((400, 300))),
    "png, exif before the pixels": lambda: _save(_scene(), "PNG", exif=_exif(8)),
    "png, exif after the pixels": lambda: _exif_after_pixels(_save(_scene(), "PNG", exif=_exif(8))),
    "webp lossy": lambda: _save(_scene(), "WEBP", quality=80),
    "webp lossless": lambda: _save(_scene(), "WEBP", lossless=True),
    "webp alpha": lambda: _save(_scene().convert("RGBA"), "WEBP", quality=80),
    "webp, orientation 6": lambda: _save(_scene(), "WEBP", quality=80, exif=_exif(6)),
}


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))


@pytest.mark.parametrize("name", PICTURES)
def test_a_picture_within_the_budget_gives_mains_bytes(name, tmp_path, monkeypatch):
    data = PICTURES[name]()
    source = tmp_path / "photo"
    source.write_bytes(data)

    # the Verlauf thumbnail
    try:
        expected: bytes | type[Exception] = main_render_thumb(str(source))
    except Exception as error:  # noqa: BLE001 – main's failure is part of the reference
        expected = type(error)
    if isinstance(expected, bytes):
        media_mod._render_thumb(str(source), "thumb.jpg")
        assert storage_mod.get_bytes("thumb.jpg") == expected
    else:
        with pytest.raises(expected):
            media_mod._render_thumb(str(source), "thumb.jpg")

    # the Objektbesuch report photo (the delivery cache and the flowable take the same steps)
    reference = main_downscale_photo(data)
    assert object_visit_report.downscale_photo(data) == reference
    embedded: list[bytes] = []
    monkeypatch.setattr(object_visit_report, "Image", lambda buf, **_: embedded.append(buf.getvalue()))
    object_visit_report._photo_flowable(data, 100, 100)
    assert embedded == ([] if reference is None else [reference])
