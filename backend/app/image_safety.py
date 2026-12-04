"""Pixel limits for every picture the server decodes – a small crafted file must not take the box down.

A picture's FILE size says nothing about its DECODED size: a 640 kB PNG of 13000 × 13000 px decodes
to 676 MB per copy, and the thumbnail's old steps (full decode, `exif_transpose` copy, scale) peaked
at ~2 GB (sweep 03.12.2026). So the upload routes and every decode of a stored picture (thumbnail,
Rapport, Objektbesuch report) go through this module:

· `within_limits` – the upload check. Reads the size from the HEADER, never decodes.
· `upright_thumbnail` – the decode. A JPEG decodes at reduced scale (`draft`, 1/2 … 1/8) BEFORE
  anything else, and the EXIF orientation is applied to the small result, so a huge camera JPEG
  costs a few MB. Raises `TooManyPixelsError` above the limit for the picture's format.
· `header` – format and size without a decode, for a caller with its own decode (the Rapport).

The limits, per kind of picture (`pixel_limit`), each bounding one decode to a few hundred MB:

· `MAX_JPEG_PIXELS` (16384 × 16384 = 268 MP) – a single-scan (baseline) JPEG, what every camera
  writes. It decodes reduced; covers the 108 and 200 MP sensor modes (16320 × 12240).
· `MAX_PIXELS` (64 MP) – everything decoded in full: PNG, and a progressive or other multi-scan
  JPEG (its decoder keeps every coefficient of the full picture, ~3 B/px, whatever the draft
  scale). Above what any phone or tablet camera writes by default (48/50 MP sensors: 8160 × 6144
  = 50.1 MP); 64 MP RGBA = 256 MB.
· `MAX_WEBP_PIXELS` (24 MP) – WebP, whose decoder holds two full RGBA canvases next to Pillow's
  copy: ~16 B/px (a 50 MP WebP thumbnail measured 786 MB). No camera writes WebP; the app
  re-encodes every photo to a 2200 px JPEG before the upload (src/lib/imagePrep.ts).

Pillow's own guard (`Image.MAX_IMAGE_PIXELS`) is set ONCE, here, to the JPEG limit: Pillow raises
`DecompressionBombError` at twice it on any `Image.open` in the process, a backstop for decode sites
that do not come through here (map tiles, radar, own renders – none of them takes an upload).
"""

import io
import mmap
from pathlib import Path

from PIL import Image, ImageOps

MAX_JPEG_PIXELS = 16384 * 16384
MAX_PIXELS = 64_000_000
MAX_WEBP_PIXELS = 24_000_000

Image.MAX_IMAGE_PIXELS = MAX_JPEG_PIXELS

#: The formats `draft` can decode at reduced scale. MPO is how Pillow opens most phone JPEGs (a
#: JPEG with a second, preview picture appended).
JPEG_FORMATS = frozenset({"JPEG", "MPO"})


class TooManyPixelsError(ValueError):
    """The picture is over the pixel limit for its format; it was not decoded."""


def _multi_scan(buf: bytes | mmap.mmap) -> bool:
    """True unless the JPEG's main picture is ONE scan. Walks the marker segments to the first SOS
    (an EXIF thumbnail inside APP1 carries its own), then looks whether another SOS comes before
    the EOI – inside entropy-coded data a 0xFF is always stuffed, so a raw FF DA is a marker.
    Anything it cannot walk counts as multi-scan, the lower limit."""
    i = 2
    while i + 4 <= len(buf):
        if buf[i] != 0xFF:
            return True
        marker = buf[i + 1]
        if marker == 0xFF:  # fill byte
            i += 1
            continue
        if marker == 0xD8 or 0xD0 <= marker <= 0xD7:
            i += 2
            continue
        length = int.from_bytes(buf[i + 2 : i + 4], "big")
        if marker == 0xDA:
            start = i + 2 + length
            next_scan, end = buf.find(b"\xff\xda", start), buf.find(b"\xff\xd9", start)
            return next_scan != -1 and (end == -1 or next_scan < end)
        i += 2 + length
    return True


def pixel_limit(im: Image.Image, raw: bytes | mmap.mmap) -> int:
    """The pixel limit for the opened picture `im`, whose file bytes are `raw`."""
    if im.format in JPEG_FORMATS:
        return MAX_PIXELS if _multi_scan(raw) else MAX_JPEG_PIXELS
    return MAX_WEBP_PIXELS if im.format == "WEBP" else MAX_PIXELS


def _check(im: Image.Image, raw: bytes | mmap.mmap) -> None:
    width, height = im.size
    limit = pixel_limit(im, raw)
    if width * height > limit:
        raise TooManyPixelsError(f"{width} × {height} px is over the limit of {limit} px for {im.format}")


def within_limits(path: str | Path) -> bool:
    """The upload check: False when the stored file's header names more pixels than the limit
    for its format. A header Pillow cannot read passes – the decode sites refuse that file
    themselves, as they always did."""
    try:
        with open(path, "rb") as fh, mmap.mmap(fh.fileno(), 0, access=mmap.ACCESS_READ) as raw, Image.open(fh) as im:
            _check(im, raw)
    except (TooManyPixelsError, Image.DecompressionBombError):
        return False
    except Exception:  # noqa: BLE001 – unreadable is not «too large»; see above
        return True
    return True


def header(data: bytes) -> tuple[str, int, int] | None:
    """Format, width and height from the header, without a decode; None when Pillow cannot read
    it. Over Pillow's own guard counts as the largest size there is."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            return im.format or "", *im.size
    except Image.DecompressionBombError:
        return "", MAX_JPEG_PIXELS, MAX_JPEG_PIXELS
    except Exception:  # noqa: BLE001 – unreadable is the caller's own decode to refuse
        return None


def upright_thumbnail(source: str | bytes, edge: int) -> Image.Image:
    """The picture at most `edge` px on its long side, turned by its EXIF orientation.

    Raises `TooManyPixelsError` (a `ValueError`) above the limit for its format, and whatever Pillow
    raises for a file it cannot decode (`OSError`, `ValueError`, `SyntaxError`). The box is square,
    so scaling before turning gives the same size as turning first."""
    raw = Path(source).read_bytes() if isinstance(source, str) else source
    with Image.open(io.BytesIO(raw)) as opened:
        _check(opened, raw)
        opened.getexif()  # read the orientation before the scale replaces the decoder
        opened.thumbnail((edge, edge))  # a JPEG drafts here: decoded at 1/2 … 1/8 scale
        return ImageOps.exif_transpose(opened) or opened.copy()
