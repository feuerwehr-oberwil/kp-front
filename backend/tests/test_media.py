"""Media upload/serve (POST /api/incidents/{id}/media, GET /api/media/{id}).

Photos/audio are the incident's legal artifacts, so this covers the whole guard rail:
- editor uploads a photo → 201 and the same bytes stream back with the content type;
- a viewer can read but not upload (CurrentEditor vs CurrentUser);
- unauthenticated requests are rejected on both routes;
- the content-type allowlist rejects executables/html (415) and a bogus kind is 422;
- unknown incident → 404; DB row whose blob vanished from storage → 404, not a 500;
- the storage-key path-traversal guard refuses keys that escape the root.
"""

import asyncio
import io
import pathlib
import struct
import time
import uuid
import zlib

import pytest
from PIL import Image, ImageChops, ImageOps, ImageStat
from sqlalchemy import func, select

import app.storage as storage_mod
from app import image_safety
from app.api import media as media_mod
from app.models import Media
from tests.image_fixtures import blank_png, camera_jpeg

JPEG = b"\xff\xd8\xff\xe0fakejpegbytes"
# minimal ISO-BMFF header: 32-byte ftyp box (size + 'ftyp' + brand) + payload
M4A = b"\x00\x00\x00\x20ftypM4A \x00\x00\x00\x00M4A mp42isom\x00\x00\x00\x00" + b"audiodata"


@pytest.fixture(autouse=True)
def isolated_storage(tmp_path, monkeypatch):
    """Point the storage root at a per-test tmp dir so tests never touch data/storage."""
    monkeypatch.setattr(storage_mod, "_ROOT", str(tmp_path))


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200


async def _create_incident(client) -> str:
    r = await client.post("/api/incidents", json={"title": "Test Einsatz"})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _jpeg_bytes() -> bytes:
    """A real JPEG (Pillow): its markers carry MPEG-like sync bits past the start."""
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.effect_noise((64, 64), 60).convert("RGB").save(buf, "JPEG")
    return buf.getvalue()


def _photo(name: str = "foto.jpg", content_type: str = "image/jpeg", data: bytes = JPEG):
    return {"file": (name, data, content_type)}


async def test_upload_and_serve_roundtrip(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["kind"] == "photo"
    assert body["url"] == f"/api/media/{body['id']}"

    served = await client.get(body["url"])
    assert served.status_code == 200
    assert served.content == JPEG
    assert served.headers["content-type"] == "image/jpeg"


async def test_viewer_can_read_but_not_upload(client, editor, viewer):
    await _login(client, editor)
    inc = await _create_incident(client)
    up = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    assert up.status_code == 201

    await _login(client, viewer)
    denied = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    assert denied.status_code == 403
    served = await client.get(up.json()["url"])
    assert served.status_code == 200


async def test_unauthenticated_is_rejected(client):
    r = await client.post(f"/api/incidents/{uuid.uuid4()}/media", files=_photo(), data={"kind": "photo"})
    assert r.status_code == 401
    r = await client.get(f"/api/media/{uuid.uuid4()}")
    assert r.status_code == 401


async def test_content_type_allowlist(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    # html as photo → 415 (stored blobs must never become a serving vector)
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("x.html", b"<script>", "text/html")},
        data={"kind": "photo"},
    )
    assert r.status_code == 415
    # image type under kind=audio is also rejected — the allowlist is per kind
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "audio"})
    assert r.status_code == 415
    # bogus kind → 422
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "video"})
    assert r.status_code == 422


async def test_m4a_upload_roundtrip(client, editor):
    """Voice Memos export: audio/mp4 (and x-m4a) with a real ftyp signature is accepted."""
    await _login(client, editor)
    inc = await _create_incident(client)
    for ct in ("audio/mp4", "audio/x-m4a"):
        r = await client.post(
            f"/api/incidents/{inc}/media",
            files={"file": ("memo.m4a", M4A, ct)},
            data={"kind": "audio"},
        )
        assert r.status_code == 201, r.text
        served = await client.get(r.json()["url"])
        assert served.status_code == 200
        assert served.content == M4A
        assert served.headers["content-type"] == ct


async def test_m4a_without_isobmff_signature_rejected(client, editor):
    """A file merely labelled m4a (no ftyp box) must not be stored."""
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("fake.m4a", b"not an mp4 container at all", "audio/mp4")},
        data={"kind": "audio"},
    )
    assert r.status_code == 415
    assert not [p for p in pathlib.Path(storage_mod._ROOT).rglob("*") if p.is_file()]


async def test_a_recording_with_its_codec_in_the_type_is_stored(client, editor):
    """Chrome's MediaRecorder says `audio/webm;codecs=opus`: the voice note is a WebM like any other."""
    await _login(client, editor)
    inc = await _create_incident(client)
    data = b"\x1a\x45\xdf\xa3\x9fB\x86\x81\x01"
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("aufnahme.webm", data, "audio/webm;codecs=opus")},
        data={"kind": "audio"},
    )
    assert r.status_code == 201, r.text
    got = await client.get(r.json()["url"])
    assert got.content == data
    assert got.headers["content-type"] == "audio/webm"


@pytest.mark.parametrize(
    "name,ctype,real",
    [
        ("memo.webm", "audio/webm", b"\x1a\x45\xdf\xa3\x9fB\x86\x81\x01"),
        ("memo.ogg", "audio/ogg", b"OggS\x00\x02" + b"\x00" * 8),
        ("memo.wav", "audio/wav", b"RIFF\x24\x00\x00\x00WAVEfmt "),
        ("memo.mp3", "audio/mpeg", b"ID3\x04\x00\x00\x00\x00\x00\x00"),
        ("memo.mp3", "audio/mpeg", b"\xff\xfb\x90\x64" + b"\x00" * 8),
        ("memo.mp3", "audio/mpeg", b"\x00" * 300 + b"\xff\xfb\x90\x64"),  # padding before the first frame
        ("memo.wav", "audio/wav", b"RF64\xff\xff\xff\xffWAVEds64"),
        ("memo.wav", "audio/wav", b"RIFX\x00\x00\x00\x24WAVEfmt "),
    ],
)
async def test_audio_is_stored_only_when_it_is_that_audio(client, editor, name, ctype, real):
    """Hunt 24.11.2026, access-control F9: WebM, Ogg, WAV and MP3 were stored on the label
    alone – the Verlauf kept a «recording» the player could not open."""
    await _login(client, editor)
    inc = await _create_incident(client)
    fake = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": (name, b"not audio at all, just text", ctype)},
        data={"kind": "audio"},
    )
    assert fake.status_code == 415
    if ctype == "audio/mpeg":  # AAC (ADTS) shares the frame sync but is no MP3
        adts = await client.post(
            f"/api/incidents/{inc}/media",
            files={"file": (name, b"\xff\xf1\x50\x80" + b"\x00" * 8, ctype)},
            data={"kind": "audio"},
        )
        assert adts.status_code == 415
        # …nor a photo labelled MP3, whose bytes hold the sync bits somewhere
        jpeg = await client.post(
            f"/api/incidents/{inc}/media", files={"file": (name, _jpeg_bytes(), ctype)}, data={"kind": "audio"}
        )
        assert jpeg.status_code == 415
    ok = await client.post(f"/api/incidents/{inc}/media", files={"file": (name, real, ctype)}, data={"kind": "audio"})
    assert ok.status_code == 201, ok.text


async def test_octet_stream_named_m4a_rejected(client, editor):
    """The allowlist is by content type — a .m4a filename doesn't rescue octet-stream."""
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("memo.m4a", M4A, "application/octet-stream")},
        data={"kind": "audio"},
    )
    assert r.status_code == 415


async def test_size_limit_enforced_and_partial_cleaned(client, editor, monkeypatch):
    """Over the cap → 413, and neither a partial blob nor a Media row survives."""
    monkeypatch.setattr(media_mod, "MAX_UPLOAD_BYTES", len(M4A) + 4)
    await _login(client, editor)
    inc = await _create_incident(client)

    # exactly at the limit → accepted
    at_limit = M4A + b"\x00" * 4
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("memo.m4a", at_limit, "audio/mp4")},
        data={"kind": "audio"},
    )
    assert r.status_code == 201, r.text

    # one byte over → 413 and only the accepted upload's file remains on disk
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("big.m4a", at_limit + b"\x00", "audio/mp4")},
        data={"kind": "audio"},
    )
    assert r.status_code == 413
    # The persistent backup guard is metadata, not an uploaded/partial media blob.
    files = [p for p in (pathlib.Path(storage_mod._ROOT) / "media").rglob("*") if p.is_file()]
    assert len(files) == 1


async def test_pdf_label_on_a_non_pdf_body_is_refused(client, editor):
    """L6: the content type is client-supplied, and a stored blob is served back under that
    trusted label — so a 'PDF' has to start with %PDF-."""
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("bericht.pdf", b"<html>kein pdf</html>", "application/pdf")},
        data={"kind": "file"},
    )
    assert r.status_code == 415, r.text
    assert "entspricht nicht" in r.json()["detail"]

    ok = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("bericht.pdf", b"%PDF-1.4\nleer", "application/pdf")},
        data={"kind": "file"},
    )
    assert ok.status_code == 201, ok.text


async def test_image_magic_bytes_are_checked_and_a_real_png_passes(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)

    # GIF bytes wearing a JPEG label — refused before anything is stored
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("foto.jpg", b"GIF89a not a jpeg", "image/jpeg")},
        data={"kind": "photo"},
    )
    assert r.status_code == 415, r.text

    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), (10, 20, 30)).save(buf, format="PNG")
    ok = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("foto.png", buf.getvalue(), "image/png")},
        data={"kind": "photo"},
    )
    assert ok.status_code == 201, ok.text


async def test_upload_to_unknown_incident_404(client, editor):
    await _login(client, editor)
    r = await client.post(f"/api/incidents/{uuid.uuid4()}/media", files=_photo(), data={"kind": "photo"})
    assert r.status_code == 404


async def test_missing_blob_is_404_not_500(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    up = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    assert up.status_code == 201
    # simulate a restored DB pointing at a lost/older storage volume
    for blob in [p for p in (pathlib.Path(storage_mod._ROOT) / "media").rglob("*") if p.is_file()]:
        blob.unlink()
    r = await client.get(up.json()["url"])
    assert r.status_code == 404


def test_storage_key_traversal_is_rejected():
    with pytest.raises(ValueError):
        storage_mod._full("../outside")
    with pytest.raises(ValueError):
        storage_mod._full("media/../../etc/passwd")
    # a normal nested key stays under the root
    assert storage_mod._full("media/abc/def.jpg").startswith(storage_mod._ROOT)


async def test_media_zip_archives_everything_with_manifest_hashes(client, editor):
    """One ZIP per Einsatz for the digital Ablage: every stored Beilage in original bytes,
    plus a manifest whose SHA-256 lets an archive copy be verified years later."""
    import hashlib
    import io
    import json
    import zipfile

    await _login(client, editor)
    inc = await _create_incident(client)
    up1 = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    up2 = await client.post(
        f"/api/incidents/{inc}/media",
        files={"file": ("memo.m4a", M4A, "audio/mp4")},
        data={"kind": "audio"},
    )
    assert up1.status_code == 201 and up2.status_code == 201

    r = await client.get(f"/api/incidents/{inc}/media.zip")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = zf.namelist()
    assert "manifest.json" in names
    manifest = json.loads(zf.read("manifest.json"))
    assert manifest["incident"]["title"] == "Test Einsatz"
    assert len(manifest["files"]) == 2
    # every manifest entry names a file in the archive, and its hash matches the bytes
    for entry in manifest["files"]:
        assert entry["name"] in names
        assert hashlib.sha256(zf.read(entry["name"])).hexdigest() == entry["sha256"]
    # the originals are byte-identical — full quality, not a re-encode
    photo_name = next(e["name"] for e in manifest["files"] if e["kind"] == "photo")
    assert zf.read(photo_name) == JPEG


async def test_media_zip_absent_without_media_and_without_session(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    assert (await client.get(f"/api/incidents/{inc}/media.zip")).status_code == 404
    await client.post("/api/auth/logout")
    assert (await client.get(f"/api/incidents/{inc}/media.zip")).status_code == 401


def _real_jpeg(size: tuple[int, int] = (2200, 1650)) -> bytes:
    """A decodable JPEG — the fake header above is enough for storage, not for Pillow."""
    import io

    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", size, (200, 60, 40)).save(buf, format="JPEG")
    return buf.getvalue()


# The thumbnail is a crash fix, not an optimisation: the Verlauf paints every picture of an
# Einsatz at ~40 px, and pointing those chips at the full 2200 px upload cost ~14 MB of decoded
# bitmap each — enough for iOS to kill the tab on a phone. So what matters here is that the
# route really returns a SMALL image, that it stays a photos-only route, and that it is
# idempotent (rendered once, served from storage afterwards).
async def test_thumb_is_small_and_rendered_once(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})
    assert r.status_code == 201, r.text
    mid = r.json()["id"]

    full = await client.get(f"/api/media/{mid}")
    thumb = await client.get(f"/api/media/{mid}/thumb")
    assert thumb.status_code == 200
    assert thumb.headers["content-type"] == "image/jpeg"
    assert len(thumb.content) < len(full.content)

    import io

    from PIL import Image

    with Image.open(io.BytesIO(thumb.content)) as im:
        assert max(im.size) <= media_mod.THUMB_EDGE

    # second call serves the stored derivative — same bytes, no re-render
    again = await client.get(f"/api/media/{mid}/thumb")
    assert again.content == thumb.content


async def test_thumb_of_a_non_photo_is_404(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media", files={"file": ("notiz.txt", b"hallo", "text/plain")}, data={"kind": "file"}
    )
    assert r.status_code == 201, r.text
    assert (await client.get(f"/api/media/{r.json()['id']}/thumb")).status_code == 404


async def test_undecodable_photo_gets_no_thumbnail_never_the_original(client, editor):
    """The chip shows nothing rather than the full picture: the original is the full decode on a
    phone this route exists to prevent (sweep 03.12.2026)."""
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={"kind": "photo"})
    assert r.status_code == 201, r.text
    assert (await client.get(f"/api/media/{r.json()['id']}/thumb")).status_code == 404


# --- pixel limits (app/image_safety) -------------------------------------------------------
# A 640 kB PNG of 13000 × 13000 px used to cost ~2 GB of server memory per thumbnail request.
# THE HARD RULE: every picture a phone or tablet camera makes uploads and thumbnails as before.


def _thumb_as_on_main(data: bytes) -> Image.Image:
    """The thumbnail steps before the pixel limits: turn, then scale – the reference."""
    with Image.open(io.BytesIO(data)) as opened:
        im = ImageOps.exif_transpose(opened) or opened
        im.thumbnail((media_mod.THUMB_EDGE, media_mod.THUMB_EDGE))
        return im.convert("RGB")


@pytest.mark.parametrize("orientation", [1, 3, 6, 8])
async def test_a_camera_photo_thumbnail_is_the_same_as_before(client, editor, orientation):
    data = camera_jpeg(4032, 3024, orientation)  # a 12 MP phone photo
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=data), data={"kind": "photo"})
    assert r.status_code == 201, r.text
    thumb = await client.get(f"/api/media/{r.json()['id']}/thumb")
    assert thumb.status_code == 200

    expected = _thumb_as_on_main(data)
    with Image.open(io.BytesIO(thumb.content)) as got:
        assert got.size == expected.size
        diff = ImageChops.difference(got.convert("RGB"), expected).convert("L")
        assert ImageStat.Stat(diff).mean[0] < 4  # same picture, same way up; only JPEG noise


async def test_a_50_megapixel_camera_jpeg_is_accepted_and_thumbnailed(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    data = camera_jpeg(8160, 6144, 6)  # 50 MP sensor, held upright
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=data), data={"kind": "photo"})
    assert r.status_code == 201, r.text
    thumb = await client.get(f"/api/media/{r.json()['id']}/thumb")
    assert thumb.status_code == 200
    with Image.open(io.BytesIO(thumb.content)) as im:
        assert im.size == _thumb_as_on_main(data).size  # 241 × 320: portrait, as before


async def test_a_crafted_huge_png_is_refused_at_upload_and_not_stored(client, editor, db_session, tmp_path):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media",
        files=_photo("b.png", "image/png", blank_png(13000, 13000)),
        data={"kind": "photo"},
    )
    assert r.status_code == 413
    assert (await db_session.execute(select(func.count()).select_from(Media))).scalar_one() == 0
    assert not list((tmp_path / "media").rglob("*.png"))


@pytest.mark.parametrize(("progressive", "status"), [(False, 201), (True, 413)])
async def test_only_a_single_scan_jpeg_may_pass_64_megapixels(client, editor, progressive, status):
    """A progressive JPEG keeps every coefficient of the full picture whatever the draft scale
    (a 256 MP one measured 770 MB), so it gets the full-decode limit; a baseline one – what a
    camera writes, the 108 and 200 MP modes included – decodes reduced."""
    buf = io.BytesIO()
    Image.new("L", (9000, 8000), 90).save(buf, "JPEG", progressive=progressive)
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=buf.getvalue()), data={"kind": "photo"})
    assert r.status_code == status, r.text


async def test_a_webp_over_its_limit_is_refused():
    """WebP decodes at ~16 B/px (two full canvases in libwebp), so it has its own, lower limit."""
    buf = io.BytesIO()
    Image.new("RGB", (5000, 5000), (30, 60, 200)).save(buf, "WEBP", quality=50)
    path = pathlib.Path(storage_mod._ROOT) / "big.webp"
    path.write_bytes(buf.getvalue())
    assert not image_safety.within_limits(path)
    small = io.BytesIO()
    Image.new("RGB", (4000, 3000)).save(small, "WEBP", quality=50)
    path.write_bytes(small.getvalue())
    assert image_safety.within_limits(path)


@pytest.mark.parametrize("options", [{"quality": 50}, {"lossless": True}, {"exif": b"Exif\x00\x00MM"}])
def test_the_webp_size_is_read_before_pillow_opens_it(options):
    """VP8, VP8L and VP8X headers: the size the WebP limit is checked on before the decoder exists."""
    buf = io.BytesIO()
    Image.new("RGB", (321, 123)).save(buf, "WEBP", **options)
    assert image_safety._webp_size(buf.getvalue()) == (321, 123)


async def test_a_thumbnail_decode_that_fails_in_any_way_is_a_404(client, editor, monkeypatch):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})

    def broken_exif(source: str, dest: str) -> None:
        raise struct.error("unpack requires a buffer of 4 bytes")  # Pillow on a truncated EXIF block

    monkeypatch.setattr(media_mod, "_render_thumb", broken_exif)
    assert (await client.get(f"/api/media/{r.json()['id']}/thumb")).status_code == 404


def test_a_camera_jpeg_with_an_exif_thumbnail_and_a_preview_is_single_scan():
    """A phone JPEG carries a whole JPEG thumbnail inside its EXIF block and, as MPO, a second
    picture after its end – neither may make the main picture count as multi-scan."""
    small = io.BytesIO()
    Image.new("RGB", (16, 12)).save(small, "JPEG")
    thumb = b"Exif\x00\x00" + small.getvalue()
    app1 = b"\xff\xe1" + (len(thumb) + 2).to_bytes(2, "big") + thumb
    main = _real_jpeg((64, 48))
    phone = main[:2] + app1 + main[2:] + small.getvalue()
    assert image_safety._single_scan(phone)
    progressive = io.BytesIO()
    Image.new("RGB", (64, 48)).save(progressive, "JPEG", progressive=True)
    assert not image_safety._single_scan(progressive.getvalue())
    # a sequential frame whose first scan carries one of three components decodes buffered too
    sos = main.index(b"\xff\xda")
    assert not image_safety._single_scan(main[: sos + 4] + b"\x01" + main[sos + 5 :])


async def test_a_stored_picture_over_the_limit_gets_no_thumbnail(client, editor, db_session):
    """An old upload from before the limit: refused at the decode, and never sent as the original."""
    await _login(client, editor)
    inc = await _create_incident(client)
    key = storage_mod.new_key(f"media/{inc}", ".png")
    storage_mod.put_bytes(key, blank_png(13000, 13000))
    media = Media(incident_id=uuid.UUID(inc), kind="photo", storage_key=key, content_type="image/png")
    db_session.add(media)
    await db_session.commit()
    got = await client.get(f"/api/media/{media.id}/thumb")
    assert got.status_code == 404
    assert not storage_mod.exists(media_mod._thumb_key(key))


@pytest.mark.parametrize(
    ("fmt", "size", "orientation", "edge"),
    [
        ("JPEG", (2200, 1467), 1, 320),  # the app's own upload size
        ("JPEG", (2200, 1467), 6, 320),
        ("PNG", (640, 425), 6, 320),
        ("WEBP", (640, 425), 6, 320),
        ("JPEG", (3019, 4032), 1, 1400),  # the Objektbesuch report's edge
        ("JPEG", (3019, 4032), 6, 1400),
    ],
)
def test_the_thumbnail_has_mains_size_to_the_pixel(fmt, size, orientation, edge):
    """main turned the full picture, then `thumbnail()` rounded the UPRIGHT size; a draft first
    must not move that rounding by a pixel (hard rule)."""
    im = Image.new("RGB", size, (30, 60, 200))
    exif = Image.Exif()
    exif[0x0112] = orientation
    buf = io.BytesIO()
    im.save(buf, fmt, exif=exif)
    data = buf.getvalue()
    with Image.open(io.BytesIO(data)) as opened:
        on_main = ImageOps.exif_transpose(opened) or opened
        on_main.thumbnail((edge, edge))
        assert image_safety.upright_thumbnail(data, edge).size == on_main.size


def test_a_png_turned_by_an_xmp_orientation_after_its_pixels_is_turned_as_on_main():
    """A PNG may carry its metadata AFTER IDAT; main's exif_transpose found an XMP orientation
    there, so the thumbnail must too."""
    exif = Image.Exif()
    exif[0x0110] = "cam"  # an eXIf chunk before IDAT, without an orientation
    buf = io.BytesIO()
    Image.new("RGB", (640, 425), (30, 60, 200)).save(buf, "PNG", exif=exif)
    xmp = (
        b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        b'<rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"/></rdf:RDF></x:xmpmeta>'
    )
    body = b"iTXt" + b"XML:com.adobe.xmp\x00\x00\x00\x00\x00" + xmp
    itxt = struct.pack(">I", len(body) - 4) + body + struct.pack(">I", zlib.crc32(body))
    png = buf.getvalue()
    data = png[:-12] + itxt + png[-12:]  # before IEND
    with Image.open(io.BytesIO(data)) as opened:
        on_main = ImageOps.exif_transpose(opened) or opened
        on_main.thumbnail((media_mod.THUMB_EDGE, media_mod.THUMB_EDGE))
    assert on_main.size == (212, 320)
    assert image_safety.upright_thumbnail(data, media_mod.THUMB_EDGE).size == on_main.size


async def test_a_render_that_does_not_finish_in_time_answers_503(client, editor, monkeypatch):
    """A stalled render keeps its slot; the request does not wait for it without bound."""
    import threading

    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})
    release = threading.Event()

    def stalled(source: str, dest: str) -> None:
        release.wait(5)

    monkeypatch.setattr(media_mod, "_render_thumb", stalled)
    monkeypatch.setattr(media_mod, "_THUMB_WAIT_S", 0.2)
    try:
        assert (await client.get(f"/api/media/{r.json()['id']}/thumb")).status_code == 503
    finally:
        release.set()
        await asyncio.gather(*media_mod._thumb_jobs.values())  # hand the slot back before the loop ends


async def test_parallel_thumbnail_requests_render_once(client, editor, monkeypatch):
    """Ten devices opening the Verlauf at the same moment start ONE decode of a picture."""
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})
    mid = r.json()["id"]
    renders = 0
    real = media_mod._render_thumb

    def counting(source: str, dest: str) -> None:
        nonlocal renders
        renders += 1
        time.sleep(0.2)  # long enough for every request to arrive while it runs
        real(source, dest)

    monkeypatch.setattr(media_mod, "_render_thumb", counting)
    got = await asyncio.gather(*(client.get(f"/api/media/{mid}/thumb") for _ in range(5)))
    assert [g.status_code for g in got] == [200] * 5
    assert renders == 1


async def test_thumb_requires_a_session(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})
    mid = r.json()["id"]
    client.cookies.clear()
    assert (await client.get(f"/api/media/{mid}/thumb")).status_code == 401


# --- idempotent upload: a retry after a lost response must not store a second copy -------


async def test_a_retried_upload_returns_the_first_and_stores_nothing_new(client, editor, db_session, tmp_path):
    """A proxy timeout loses the response, not the upload: the client retries with the SAME
    upload id, and gets the file the first request already stored."""
    from sqlalchemy import func, select

    from app.models import Media

    await _login(client, editor)
    inc = await _create_incident(client)
    form = {"kind": "photo", "upload_id": "mq1763200000000-01abc"}
    first = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data=form)
    again = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data=form)
    assert first.status_code == 201, first.text
    assert again.status_code in (200, 201), again.text
    assert again.json() == first.json()
    assert (await db_session.execute(select(func.count()).select_from(Media))).scalar_one() == 1
    assert len([p for p in tmp_path.rglob("*") if p.is_file() and ".kp-backup" not in p.parts]) == 1

    # the id is per Einsatz – and a different capture is a different file
    other = await client.post(f"/api/incidents/{inc}/media", files=_photo(), data={**form, "upload_id": "mq2"})
    assert other.json()["id"] != first.json()["id"]


# --- crash leftovers: an upload killed mid-write leaves only an unpublished temp file -----


def test_stale_upload_temp_files_are_swept_and_fresh_ones_kept(tmp_path):
    import os
    import time

    media = tmp_path / "media" / "inc"
    media.mkdir(parents=True)
    stale, fresh, blob = media / ".upload-dead", media / ".upload-live", media / "photo.jpg"
    for p in (stale, fresh, blob):
        p.write_bytes(b"x")
    old = time.time() - 2 * 3600
    os.utime(stale, (old, old))
    os.utime(blob, (old, old))

    assert storage_mod.sweep_upload_leftovers() == 1
    assert not stale.exists()
    assert fresh.exists(), "an upload still being written by another process stays"
    assert blob.exists()


def test_a_nameless_file_downloads_as_a_datei():
    """ENT.12 (17.11.2026): a non-image Verlauf file is a «Datei» — «Beilage» is the Rapport's
    enclosure — so the id fallback says so; the operator's own name still wins."""
    mid = uuid.uuid4()
    assert media_mod._disposition_name(None, mid, ".pdf") == f"datei-{mid}.pdf"
    assert media_mod._disposition_name("Plan EG.pdf", mid, ".pdf") == "Plan EG.pdf"


# --- the Tafel page rendition (docs/board-templates.md › Foto-Seiten) ----------------------
# A photo page shows on every device, offline and on paper as ONE bitmap: upright, bounded, and
# never the original (an accepted upload can be a small file of a huge picture, #932).


async def _photo_row(db_session, mid: str) -> Media:
    return (await db_session.execute(select(Media).where(Media.id == uuid.UUID(mid)))).scalar_one()


async def test_the_page_rendition_is_upright_bounded_and_stored_once(client, editor, db_session):
    await _login(client, editor)
    inc = await _create_incident(client)
    # stored 3000 × 2000 with EXIF 6: upright it is portrait, the red block top-RIGHT
    r = await client.post(
        f"/api/incidents/{inc}/media", files=_photo(data=camera_jpeg(3000, 2000, 6)), data={"kind": "photo"}
    )
    assert r.status_code == 201, r.text
    page = await client.get(f"/api/media/{r.json()['id']}/page")
    assert page.status_code == 200
    assert page.headers["content-type"] == "image/jpeg"
    with Image.open(io.BytesIO(page.content)) as im:
        assert im.size == (1467, media_mod.PAGE_EDGE)
        assert im.getpixel((im.width - 20, 20))[0] > 180  # red: turned, not left sideways
        assert im.getpixel((20, 20))[0] < 80
    media = await _photo_row(db_session, r.json()["id"])
    assert storage_mod.get_bytes(media_mod.page_key(media.storage_key)) == page.content
    assert (await client.get(f"/api/media/{media.id}/page")).content == page.content


async def test_a_picture_over_the_limit_gets_no_page_never_the_original(client, editor, db_session):
    await _login(client, editor)
    inc = await _create_incident(client)
    key = storage_mod.new_key(f"media/{inc}", ".png")
    storage_mod.put_bytes(key, blank_png(13000, 13000))
    media = Media(incident_id=uuid.UUID(inc), kind="photo", storage_key=key, content_type="image/png")
    db_session.add(media)
    await db_session.commit()
    got = await client.get(f"/api/media/{media.id}/page")
    assert got.status_code == 404
    assert not got.content.startswith(b"\x89PNG")
    assert not storage_mod.exists(media_mod.page_key(key))


async def test_a_page_of_a_non_photo_is_404(client, editor):
    await _login(client, editor)
    inc = await _create_incident(client)
    r = await client.post(
        f"/api/incidents/{inc}/media", files={"file": ("notiz.txt", b"hallo", "text/plain")}, data={"kind": "file"}
    )
    assert r.status_code == 201, r.text
    got = await client.get(f"/api/media/{r.json()['id']}/page")
    assert got.status_code == 404
    assert got.json()["detail"] == "Medium nicht gefunden"  # the route's refusal, not a missing route


async def test_deleting_the_einsatz_removes_the_page_rendition(client, editor, db_session):
    await _login(client, editor)
    r = await client.post("/api/incidents", json={"title": "Übung Treppenhaus", "is_exercise": True})
    inc = r.json()["id"]
    r = await client.post(f"/api/incidents/{inc}/media", files=_photo(data=_real_jpeg()), data={"kind": "photo"})
    assert (await client.get(f"/api/media/{r.json()['id']}/page")).status_code == 200
    page = media_mod.page_key((await _photo_row(db_session, r.json()["id"])).storage_key)
    assert storage_mod.exists(page)
    assert (await client.delete(f"/api/incidents/{inc}")).status_code == 204
    assert not storage_mod.exists(page)
