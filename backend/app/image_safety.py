"""Pixel limits for every picture the server decodes – a small crafted file must not take the box down.

A picture's FILE size says nothing about its DECODED size: a 640 kB PNG of 13000 × 13000 px decodes
to 169 MB per copy, and the thumbnail's old steps (full decode, `exif_transpose` copy, scale) peaked
at ~2 GB (sweep 03.12.2026). So the upload routes and every decode of a stored picture (thumbnail,
Rapport, Objektbesuch report) go through this module:

· `within_limits` – the upload check. Reads the size from the HEADER, never decodes.
· `upright_thumbnail` – the decode. A JPEG decodes at reduced scale (`draft`, 1/2 … 1/8) BEFORE
  anything else, and the EXIF orientation is applied to the small result, so a huge camera JPEG
  costs a few MB. Raises `TooManyPixelsError` above the limit for the picture's format.

The two limits, per format:

· `MAX_PIXELS` (64 MP) – a picture decoded in FULL: PNG, WebP, and a JPEG the Rapport prints as
  it is. Above what any phone or tablet camera writes by default (12 MP; 48/50 MP sensors: 8160 ×
  6144 = 50.1 MP) and low enough that one decode stays bounded: 64 MP RGBA = 256 MB.
· `MAX_JPEG_PIXELS` (16384 × 16384 = 268 MP) – a JPEG, which this module decodes reduced. Covers
  the 108 and 200 MP sensor modes (16320 × 12240); at 1/8 scale that is at most 4 MP.

Pillow's own guard (`Image.MAX_IMAGE_PIXELS`) is set ONCE, here, to the JPEG limit: Pillow raises
`DecompressionBombError` at twice it on any `Image.open` in the process, a backstop for decode sites
that do not come through here (map tiles, radar, own renders – none of them takes an upload).
"""

import io
from pathlib import Path

from PIL import Image, ImageOps

MAX_PIXELS = 64_000_000
MAX_JPEG_PIXELS = 16384 * 16384

Image.MAX_IMAGE_PIXELS = MAX_JPEG_PIXELS

#: The formats `draft` can decode at reduced scale. MPO is how Pillow opens most phone JPEGs (a
#: JPEG with a second, preview picture appended).
_DRAFTABLE = frozenset({"JPEG", "MPO"})


class TooManyPixelsError(ValueError):
    """The picture is over the pixel limit for its format; it was not decoded."""


def _limit(im: Image.Image) -> int:
    return MAX_JPEG_PIXELS if im.format in _DRAFTABLE else MAX_PIXELS


def _check(im: Image.Image) -> None:
    width, height = im.size
    limit = _limit(im)
    if width * height > limit:
        raise TooManyPixelsError(f"{width} × {height} px is over the limit of {limit} px for {im.format}")


def _source(source: str | bytes) -> str | io.BytesIO:
    return io.BytesIO(source) if isinstance(source, bytes) else source


def within_limits(path: str | Path) -> bool:
    """The upload check: False when the stored file's header names more pixels than the limit
    for its format. A header Pillow cannot read passes – the decode sites refuse that file
    themselves, as they always did."""
    try:
        with Image.open(path) as im:
            _check(im)
    except (TooManyPixelsError, Image.DecompressionBombError):
        return False
    except Exception:  # noqa: BLE001 – unreadable is not «too large»; see above
        return True
    return True


def needs_full_decode_limit(data: bytes) -> bool:
    """True when `data` is a picture over `MAX_PIXELS` – one that must not be decoded in full
    (the Rapport hands its bytes to ReportLab, which does). Header only; unreadable is False."""
    try:
        with Image.open(io.BytesIO(data)) as im:
            width, height = im.size
    except Image.DecompressionBombError:
        return True
    except Exception:  # noqa: BLE001 – unreadable is the caller's own decode to refuse
        return False
    return width * height > MAX_PIXELS


def upright_thumbnail(source: str | bytes, edge: int) -> Image.Image:
    """The picture at most `edge` px on its long side, turned by its EXIF orientation.

    Raises `TooManyPixelsError` (a `ValueError`) above the limit for its format, and whatever Pillow
    raises for a file it cannot decode (`OSError`, `ValueError`). The box is square, so scaling
    before turning gives the same size as turning first."""
    with Image.open(_source(source)) as opened:
        _check(opened)
        opened.getexif()  # read the orientation before the scale replaces the decoder
        opened.thumbnail((edge, edge))  # a JPEG drafts here: decoded at 1/2 … 1/8 scale
        return ImageOps.exif_transpose(opened) or opened.copy()
