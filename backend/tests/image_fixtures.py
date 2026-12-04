"""Pictures generated inside a test, for the pixel limits (app/image_safety) – no large binaries in
the repo.

`blank_png` is a REAL, decodable PNG of any size that costs the test almost nothing: the zero rows
are compressed one at a time, so 13000 × 13000 px is ~170 kB and never held in memory.
`camera_jpeg` is what a phone writes: a JPEG with an EXIF orientation tag.
"""

import io
import struct
import zlib

from PIL import Image


def _chunk(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))


def blank_png(width: int, height: int) -> bytes:
    """A black 8-bit greyscale PNG of `width` × `height` px."""
    packer = zlib.compressobj(9)
    row = b"\x00" * (width + 1)  # filter byte + one byte per pixel
    idat = b"".join(packer.compress(row) for _ in range(height)) + packer.flush()
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


def camera_jpeg(width: int, height: int, orientation: int = 1) -> bytes:
    """A `width` × `height` JPEG (stored pixels) with a red block in its stored top-left corner –
    so a test can see which way up a thumbnail came out – and an EXIF Orientation tag."""
    im = Image.new("RGB", (width, height), (30, 60, 200))
    im.paste((220, 30, 30), (0, 0, width // 4, height // 4))
    exif = Image.Exif()
    exif[0x0112] = orientation
    buf = io.BytesIO()
    im.save(buf, format="JPEG", exif=exif)
    return buf.getvalue()
