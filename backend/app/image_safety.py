"""Pixel limits for every picture the server decodes – a small crafted file must not take the box down.

A picture's FILE size says nothing about its DECODED size: a 640 kB PNG of 13000 × 13000 px decodes
to 676 MB per copy, and the thumbnail's old steps (full decode, `exif_transpose` copy, scale) peaked
at ~2 GB (sweep 03.12.2026). So the upload routes and every decode of a stored picture (thumbnail,
Rapport, Objektbesuch report) go through this module:

· `within_limits` – the upload check. Reads the size from the HEADER, never decodes.
· `upright_thumbnail` – the decode. A picture within `MAX_PIXELS` goes through main's exact steps
  (open → EXIF turn → `thumbnail()`), so every normal photo gives the same bytes as before. Only a
  single-scan JPEG above it takes a new path: decoded at reduced scale (`draft`, 1/2 … 1/8), scaled,
  then turned. Raises `TooManyPixelsError` above the limit for the picture's format.
· `header` – format and size without a decode, for a caller with its own decode (the Rapport);
  `fits` – the same as a yes/no against a caller's own limit (map tiles in app/kroki.py).

The limits, per kind of picture (`pixel_limit`), each bounding one decode to a few hundred MB:

· `MAX_PIXELS` (64 MP) – the budget: everything decoded in full, as main did. Every picture that is
  not a single-scan JPEG stops here: PNG, GIF, a progressive or other multi-scan JPEG (its decoder
  keeps every coefficient of the full picture, ~3 B/px, whatever the draft scale), and the raster
  a JPEG drafts to. Above what any phone or tablet camera writes by default (48/50 MP sensors:
  8160 × 6144 = 50.1 MP); one 64 MP RGBA decode is 256 MB, main's turn-and-scale ~510 MB.
· `MAX_JPEG_PIXELS` (16384 × 16384 = 268 MP) – a single-scan (baseline) JPEG, what every camera
  writes, above the budget: it decodes reduced; covers the 108 and 200 MP sensor modes.
· `MAX_WEBP_PIXELS` (24 MP) – WebP, whose decoder holds two full RGBA canvases next to Pillow's
  copy: ~16 B/px (a 50 MP WebP thumbnail measured 786 MB). No camera writes WebP; the app
  re-encodes every photo to a 2200 px JPEG before the upload (src/lib/imagePrep.ts).

Pillow's own guard (`Image.MAX_IMAGE_PIXELS`) is set ONCE, here, to the JPEG limit: Pillow raises
`DecompressionBombError` at twice it on any `Image.open` in the process. That is looser than
Pillow's default, so every decode of OUTSIDE bytes goes through this module with a limit of its
own (uploads here, downloaded map tiles in app/kroki.py); the other decode sites read pictures
this server rendered itself.
"""

import contextlib
import io
import math
import mmap
from collections.abc import Callable
from pathlib import Path

from PIL import Image, ImageOps

MAX_JPEG_PIXELS = 16384 * 16384
MAX_PIXELS = 64_000_000
MAX_WEBP_PIXELS = 24_000_000

Image.MAX_IMAGE_PIXELS = MAX_JPEG_PIXELS

#: The only formats outside bytes are opened as. Without the list Pillow tries every plugin it has,
#: and some (ICO) decode pixels inside `Image.open`, before any check here could run. MPO opens
#: through the JPEG plugin.
OPEN_FORMATS = ("JPEG", "PNG", "WEBP", "GIF")

#: The formats `draft` can decode at reduced scale. MPO is how Pillow opens most phone JPEGs (a
#: JPEG with a second, preview picture appended).
JPEG_FORMATS = frozenset({"JPEG", "MPO"})


class TooManyPixelsError(ValueError):
    """The picture is over the pixel limit for its format; it was not decoded."""


def _single_scan(buf: bytes | mmap.mmap) -> bool:
    """True when the JPEG decodes in ONE pass: a baseline or extended sequential frame (SOF0/SOF1)
    whose first scan carries every component – libjpeg's own test. Anything else (progressive,
    components in separate scans, a header this walk cannot follow) keeps a full-size coefficient
    buffer, so it is False. Reads the marker segments up to the first scan only; an EXIF thumbnail
    inside APP1 is skipped with its segment."""
    components = None
    i = 2
    while i + 4 <= len(buf):
        if buf[i] != 0xFF:
            return False
        marker = buf[i + 1]
        if marker == 0xFF:  # fill byte
            i += 1
            continue
        length = int.from_bytes(buf[i + 2 : i + 4], "big")
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):  # a frame header (SOFn)
            if marker not in (0xC0, 0xC1) or i + 9 >= len(buf):
                return False
            components = buf[i + 9]
        elif marker == 0xDA:  # the first scan
            return components is not None and i + 4 < len(buf) and buf[i + 4] == components
        i += 2 + length
    return False


def pixel_limit(im: Image.Image, raw: bytes | mmap.mmap) -> int:
    """The pixel limit for the opened picture `im`, whose file bytes are `raw`."""
    if im.format in JPEG_FORMATS:
        return MAX_JPEG_PIXELS if _single_scan(raw) else MAX_PIXELS
    return MAX_WEBP_PIXELS if im.format == "WEBP" else MAX_PIXELS


def _check(im: Image.Image, raw: bytes | mmap.mmap) -> None:
    width, height = im.size
    limit = pixel_limit(im, raw)
    if width * height > limit:
        raise TooManyPixelsError(f"{width} × {height} px is over the limit of {limit} px for {im.format}")


def _webp_size(raw: bytes | mmap.mmap) -> tuple[int, int] | None:
    """A WebP's canvas size from its RIFF header, or None for a file that is not a WebP. Read
    before `Image.open`, which reads the whole file and sets up the decoder's full canvases."""
    if raw[:4] != b"RIFF" or raw[8:12] != b"WEBP":
        return None
    chunk = raw[12:16]
    if chunk == b"VP8X" and len(raw) >= 30:
        return 1 + int.from_bytes(raw[24:27], "little"), 1 + int.from_bytes(raw[27:30], "little")
    if chunk == b"VP8 " and len(raw) >= 30:
        return int.from_bytes(raw[26:28], "little") & 0x3FFF, int.from_bytes(raw[28:30], "little") & 0x3FFF
    if chunk == b"VP8L" and len(raw) >= 25:
        bits = int.from_bytes(raw[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    return MAX_WEBP_PIXELS, MAX_WEBP_PIXELS  # a WebP this cannot read counts as too large


def _precheck(raw: bytes | mmap.mmap) -> None:
    """The check that must run before `Image.open`: a WebP over its limit."""
    size = _webp_size(raw)
    if size is not None and size[0] * size[1] > MAX_WEBP_PIXELS:
        raise TooManyPixelsError(f"{size[0]} × {size[1]} px is over the limit of {MAX_WEBP_PIXELS} px for WEBP")


def within_limits(path: str | Path) -> bool:
    """The upload check: False when the stored file's header names more pixels than the limit
    for its format. A header Pillow cannot read passes – the decode sites refuse that file
    themselves, as they always did."""
    try:
        with open(path, "rb") as fh, mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ) as raw:
            _precheck(raw)
            if _webp_size(raw) is not None:  # passed its header check; Pillow would read it all
                return True
            with Image.open(fh, formats=OPEN_FORMATS) as im:
                _check(im, raw)
    except (TooManyPixelsError, Image.DecompressionBombError):
        return False
    except Exception:  # noqa: BLE001 – unreadable is not «too large»; see above
        return True
    return True


def fits(data: bytes, max_pixels: int) -> bool:
    """True when `data` is a picture Pillow can read whose header names at most `max_pixels` –
    the check for a decode site that expects small pictures from outside (a map tile). Unreadable
    is False: such a site drops what it cannot decode anyway."""
    head = header(data)
    return head is not None and head[1] * head[2] <= max_pixels


def header(data: bytes) -> tuple[str, int, int] | None:
    """Format, width and height from the header, without a decode; None when Pillow cannot read
    it as one of `OPEN_FORMATS`. Over Pillow's own guard counts as the largest size there is."""
    if (webp := _webp_size(data)) is not None:
        return "WEBP", *webp
    try:
        with Image.open(io.BytesIO(data), formats=OPEN_FORMATS) as im:
            return im.format or "", *im.size
    except Image.DecompressionBombError:
        return "", MAX_JPEG_PIXELS, MAX_JPEG_PIXELS
    except Exception:  # noqa: BLE001 – unreadable is the caller's own decode to refuse
        return None


#: EXIF orientation → the turn that makes the picture upright (what `ImageOps.exif_transpose` does).
_TURN = {
    2: Image.Transpose.FLIP_LEFT_RIGHT,
    3: Image.Transpose.ROTATE_180,
    4: Image.Transpose.FLIP_TOP_BOTTOM,
    5: Image.Transpose.TRANSPOSE,
    6: Image.Transpose.ROTATE_270,
    7: Image.Transpose.TRANSVERSE,
    8: Image.Transpose.ROTATE_90,
}


def _fit(width: int, height: int, edge: int) -> tuple[int, int]:
    """The size `Image.thumbnail((edge, edge))` gives a `width` × `height` picture – its own
    rounding, copied from Pillow 13; a picture that already fits keeps its size."""

    def round_aspect(number: float, key: Callable[[int], float]) -> int:
        return max(min(math.floor(number), math.ceil(number), key=key), 1)

    if edge >= width and edge >= height:
        return width, height
    aspect = width / height
    if aspect <= 1:  # Pillow: provided_x / provided_y >= aspect, with a square box
        return round_aspect(edge * aspect, key=lambda n: abs(aspect - n / edge)), edge
    return edge, round_aspect(edge / aspect, key=lambda n: 0 if n == 0 else abs(aspect - edge / n))


def upright_thumbnail(source: str | bytes, edge: int) -> Image.Image:
    """The picture at most `edge` px on its long side, turned by its EXIF orientation.

    Within `MAX_PIXELS`: main's exact steps, `exif_transpose` then `thumbnail((edge, edge))`, so the
    caller's encode gives main's bytes. A single-scan JPEG above it: drafted to the size it scales
    to, resized to main's size (`_fit`, from the upright picture), then turned – a new path,
    because main could not decode these in its memory.

    Raises `TooManyPixelsError` (a `ValueError`) above the limit for its format, and whatever Pillow
    raises for a file it cannot decode (`OSError`, `ValueError`, `SyntaxError`, `EOFError`). A
    stored file is mapped, not read: only its header pages are touched before the decode."""
    with contextlib.ExitStack() as stack:
        if isinstance(source, bytes):
            raw: bytes | mmap.mmap = source
            _precheck(raw)
            opened = stack.enter_context(Image.open(io.BytesIO(source), formats=OPEN_FORMATS))
        else:
            fh = stack.enter_context(open(source, "rb"))
            raw = stack.enter_context(mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ))
            _precheck(raw)
            opened = stack.enter_context(Image.open(fh, formats=OPEN_FORMATS))
        _check(opened, raw)
        width, height = opened.size
        if width * height <= MAX_PIXELS:
            # main's steps, untouched (exif_transpose hands back a copy, so nothing here depends
            # on the file once it is closed)
            im = ImageOps.exif_transpose(opened) or opened.copy()
            im.thumbnail((edge, edge))
            return im
        # only a single-scan JPEG gets here (`pixel_limit`)
        turn = _TURN.get(opened.getexif().get(0x0112, 1))
        sideways = turn in (
            Image.Transpose.TRANSPOSE,
            Image.Transpose.ROTATE_270,
            Image.Transpose.TRANSVERSE,
            Image.Transpose.ROTATE_90,
        )
        # main's rounding is that of the UPRIGHT picture; scaled in the stored orientation, then turned
        upright = _fit(height, width, edge) if sideways else _fit(width, height, edge)
        target = (upright[1], upright[0]) if sideways else upright
        scale = edge / max(width, height)
        # The draft target is rounded DOWN – Pillow picks the factor by floor division, so 8191 px
        # for a 4096 px target would otherwise decode at full size. A JPEG decodes at the smallest
        # of 1/2 … 1/8 that still covers it; the box crops the draft's rounding back out.
        drafted = opened.draft(None, (max(1, int(width * scale)), max(1, int(height * scale))))
        if opened.size[0] * opened.size[1] > MAX_PIXELS:
            raise TooManyPixelsError(f"{width} × {height} px still decodes to {opened.size}")
        box = drafted[1] if drafted else None
        im = opened.resize(target, Image.Resampling.BICUBIC, box=box, reducing_gap=2.0)
        return im.transpose(turn) if turn is not None else im
