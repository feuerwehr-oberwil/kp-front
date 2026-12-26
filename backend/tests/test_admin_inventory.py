"""`admin_inventory`: a folder of tool lists and photos into the store, and the demo's own folder."""

import json
import shutil
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest
from PIL import Image
from sqlalchemy import select

from app import admin_inventory as cli
from app.models import ReferenceDataset
from tests.image_fixtures import blank_png

DEMO = Path(__file__).resolve().parents[2] / "examples" / "demo-data" / "vehicles"


def test_the_demo_vehicle_is_valid_and_every_arrow_stays_in_its_compartment() -> None:
    uploads = cli.read_folder(DEMO)
    assert [u.id for u in uploads] == ["inventory:tlf:links", "inventory:tlf:rechts", "inventory:tlf"]
    doc = json.loads((DEMO / "tlf.json").read_text())
    for place in doc["places"]:
        x, y, w, h = place["frame"]
        for item in place["items"]:
            if at := item.get("at"):
                assert x <= at[0] <= x + w and y <= at[1] <= y + h, item["label"]


def test_the_demo_vehicle_carries_what_the_material_catalogue_says_is_on_it() -> None:
    items = [i for p in json.loads((DEMO / "tlf.json").read_text())["places"] for i in p["items"]]
    on_board = {
        name: sum(int(i["qty"]) for i in items if i["label"].startswith(name))
        for name in {"Schlauch 40er", "Schlauch 75er", "Drucklüfter", "Ölbindemittel"}
    }
    catalogue = json.loads((DEMO.parent / "config.json").read_text())["mittel"]["catalogue"]
    stock = {m["label"]: s["qty"] for m in catalogue for s in m["stock"] if s["source"] == "tlf"}
    assert on_board == {name: stock[name] for name in on_board}


def test_a_list_without_its_photo_is_refused(tmp_path: Path) -> None:
    shutil.copy(DEMO / "tlf.json", tmp_path)
    with pytest.raises(SystemExit):
        cli.read_folder(tmp_path)


@pytest.mark.parametrize("picture", [b"not a picture", blank_png(10, 10), blank_png(1600, 780)[:60]])
def test_a_wrong_picture_is_refused_before_anything_is_stored(tmp_path: Path, picture: bytes) -> None:
    for name in ("tlf.json", "tlf-links.webp"):
        shutil.copy(DEMO / name, tmp_path)
    (tmp_path / "tlf-rechts.png").write_bytes(picture)
    with pytest.raises(SystemExit):
        cli.read_folder(tmp_path)


async def test_a_second_load_updates_the_list_and_leaves_the_photos(db_session, monkeypatch) -> None:
    class Session:
        async def __aenter__(self):
            return db_session

        async def __aexit__(self, *_):
            return None

    monkeypatch.setattr(cli, "async_session_maker", Session)
    uploads = cli.read_folder(DEMO)
    assert await cli._load(uploads) == 3
    assert await cli._load(uploads) == 1
    rows = (await db_session.execute(select(ReferenceDataset).where(ReferenceDataset.kind == "inventory"))).scalars()
    assert {r.id: r.current_version for r in rows} == {
        "inventory:tlf:links": 1,
        "inventory:tlf:rechts": 1,
        "inventory:tlf": 2,
    }


def test_a_push_sends_the_photos_before_the_list_and_skips_the_stored_ones(monkeypatch) -> None:
    sent: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return httpx.Response(200, json=[{"id": "inventory:tlf:links"}])
        sent.append(request.url.path.removeprefix("/api/reference/"))
        return httpx.Response(200, json={})

    @contextmanager
    def client(base: str, _secret: str, *, timeout: float):
        yield httpx.Client(base_url=base, transport=httpx.MockTransport(answer))

    monkeypatch.setattr(cli, "admin_client", client)
    uploads = cli.read_folder(DEMO)
    assert cli._push(uploads, "http://station.test", "secret", dry_run=True) == 2
    assert sent == []
    assert cli._push(uploads, "http://station.test", "secret", dry_run=False) == 2
    assert sent == ["inventory:tlf:rechts", "inventory:tlf"]


def test_a_phone_jpeg_with_an_embedded_preview_is_a_jpeg(tmp_path: Path) -> None:
    doc = json.loads((DEMO / "tlf.json").read_text())
    doc["sides"] = [{"id": "links", "label": "Links", "w": 40, "h": 20}]
    doc["places"] = []
    (tmp_path / "tlf.json").write_text(json.dumps(doc))
    picture = Image.new("RGB", (40, 20))
    picture.save(tmp_path / "tlf-links.jpg", format="MPO", save_all=True, append_images=[picture])
    assert [u.content_type for u in cli.read_folder(tmp_path)] == ["image/jpeg", "application/json"]
