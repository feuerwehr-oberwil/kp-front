"""An app update as a patch (app/app_patches.py): which builds the server keeps, what it answers, and
the format both halves share – `fixtures/app_patch.json` holds one patch, made here and read by the
service worker's own code in src/lib/swAppPatch.test.ts.

After a change of the format: `PYTHONPATH=. uv run python tests/test_app_patches.py` writes the
fixture again.
"""

import asyncio
import base64
import gzip
import json
import random
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

from app import app_patches, storage
from app.config import settings
from app.spa import mount_spa

FIXTURE = Path(__file__).parent / "fixtures" / "app_patch.json"


def _script(seed: int, lines: int = 60) -> list[str]:
    words = random.Random(seed)
    return [f"const v{i} = {words.randrange(10**9)}; draw(v{i}, 'TLF {words.randrange(99)}');\n" for i in range(lines)]


def _contract() -> tuple[dict[str, bytes], dict[str, bytes]]:
    """Two builds with every case of a patch: other bytes at the same place, an insertion, a part
    that moved to the front (a step back in the old file), two chunks of one name, one new chunk."""
    app = _script(1)
    changed = [line.replace("draw", "show") if i % 9 == 0 else line for i, line in enumerate(app)]
    moved = [*changed[40:], "// neu: Löschwasser\n", *changed[:40]]
    old = {"App-aaaaaaaa.js": app, "help-bbbbbbbb.js": _script(2), "help-cccccccc.js": _script(3, 30)}
    new = {
        "App-dddddddd.js": moved,
        "help-eeeeeeee.js": _script(3, 30)[1:],
        "help-bbbbbbbb.js": _script(2),
        "Neu-ffffffff.js": _script(4),
    }
    return tuple({name: "".join(lines).encode() for name, lines in build.items()} for build in (old, new))  # type: ignore[return-value]


def test_the_patch_is_the_one_the_worker_reads():
    old, new = _contract()
    fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
    patch = app_patches.make_patch(old, new)
    assert base64.b64decode(fixture["patch"]) == patch
    header = json.loads(patch.split(b"\n", 1)[0])
    # the unchanged file is not in it, the new one is left to a plain request
    assert [(f["name"], f["from"]) for f in header["files"]] == [
        ("App-dddddddd.js", "App-aaaaaaaa.js"),
        ("help-eeeeeeee.js", "help-cccccccc.js"),
    ]
    assert len(gzip.compress(patch)) < len(new["App-dddddddd.js"]) / 4


def test_a_rewritten_file_is_left_out():
    old = {"App-aaaaaaaa.js": "".join(_script(1)).encode()}
    patch = app_patches.make_patch(old, {"App-bbbbbbbb.js": "".join(_script(9)).encode()})
    assert json.loads(patch.split(b"\n", 1)[0]) == {"files": []}


@pytest.fixture
def deploy(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Puts a build into the served folder and starts the server's part of it: returns its id."""
    monkeypatch.setattr(storage, "_ROOT", str(tmp_path / "storage"))
    monkeypatch.setattr(app_patches, "_failed", set())
    monkeypatch.setattr(settings, "spa_dir", str(tmp_path / "dist"))
    assets = tmp_path / "dist" / "assets"
    assets.mkdir(parents=True)

    def put(stamp: str, files: dict[str, bytes]) -> str:
        for old in assets.iterdir():
            old.unlink()
        for name, data in files.items():
            (assets / name).write_bytes(data)
        (tmp_path / "dist" / "index.html").write_text(f"<html><head>{stamp}</head></html>")
        listed = ",".join(f'{{url:"assets/{name}",revision:null}}' for name in files)
        (tmp_path / "dist" / "sw.js").write_text(f'precacheAndRoute([{{url:"index.html",revision:"x"}},{listed}])')
        app_patches.remember_build(tmp_path / "dist")
        return app_patches.build_id(tmp_path / "dist")

    return put


@pytest.fixture
def client(deploy) -> httpx.AsyncClient:
    deploy("before the server starts", {"App-00000000.js": b"0"})
    app = FastAPI()
    mount_spa(app)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_a_known_build_gets_the_patch_to_the_running_one(deploy, client: httpx.AsyncClient):
    old, new = _contract()
    first = deploy("1", old)
    second = deploy("2", new)
    answer = await client.get(f"/app-patch/{first}")
    assert answer.status_code == 200
    assert answer.headers["content-type"] == app_patches.MEDIA_TYPE
    assert answer.headers["content-encoding"] == "gzip"
    assert answer.headers["cache-control"] == "no-store"
    assert answer.headers[app_patches.BUILD_HEADER] == second
    assert answer.content == app_patches.make_patch(old, new)

    # the next deploy: both older builds lead to IT, not to the build the kept patch was made for
    third = deploy("3", {**new, "App-99999999.js": new["App-dddddddd.js"] + b"// 3\n"})
    for build in (first, second):
        files = json.loads((await client.get(f"/app-patch/{build}")).content.split(b"\n", 1)[0])["files"]
        assert "App-99999999.js" in [f["name"] for f in files]
    assert (await client.get(f"/app-patch/{third}")).status_code == 404


@pytest.mark.asyncio
async def test_no_patch_is_a_plain_404(deploy, client: httpx.AsyncClient):
    old, new = _contract()
    first = deploy("1", old)
    deploy("2", new)
    for build in ("0" * 32, "..%2Fbuilds.json", ""):
        assert (await client.get(f"/app-patch/{build}")).status_code == 404
    assert (await client.get(f"/app-patch/{first}", headers={"Accept-Encoding": "br"})).status_code == 404


@pytest.mark.asyncio
async def test_a_lost_file_costs_the_patch_and_nothing_else(deploy, client: httpx.AsyncClient):
    old, new = _contract()
    first = deploy("1", old)
    deploy("2", new)
    storage.delete(app_patches._file_key("App-aaaaaaaa.js"))
    assert (await client.get(f"/app-patch/{first}")).status_code == 404


@pytest.mark.asyncio
async def test_a_patch_that_failed_is_not_tried_for_the_next_device(
    deploy, client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
):
    old, new = _contract()
    first = deploy("1", old)
    deploy("2", new)
    tries = []

    def full(*_args: object) -> bytes:
        tries.append(1)
        raise OSError("No space left on device")

    monkeypatch.setattr(app_patches, "make_patch", full)
    answers = await asyncio.gather(*(client.get(f"/app-patch/{first}") for _ in range(4)))
    assert [answer.status_code for answer in answers] == [404] * 4
    assert len(tries) == 1


@pytest.mark.asyncio
async def test_index_html_names_its_build(deploy, client: httpx.AsyncClient):
    # what public/sw-app-patch.js compares, so a deploy in mid-install cannot leave a mix
    answer = await client.get("/index.html")
    assert answer.headers[app_patches.BUILD_HEADER] == app_patches.build_id(Path(settings.spa_dir))
    assert app_patches.BUILD_HEADER not in (await client.get("/sw.js")).headers


def test_a_nearly_full_volume_keeps_no_build(deploy, monkeypatch: pytest.MonkeyPatch):
    old, new = _contract()
    first = deploy("1", old)
    second = deploy("2", new)
    monkeypatch.setattr(app_patches, "_free_bytes", lambda: app_patches.RESERVE_BYTES - 1)
    assert app_patches._patch_from(first, Path(settings.spa_dir)) is None
    deploy("3", {"App-00000003.js": b"3"})
    assert list(app_patches._builds())[:2] == [second, first]
    assert not storage.exists(app_patches._file_key("App-00000003.js"))


def test_a_server_that_started_last_with_an_older_build_leaves_the_newer_one_its_patches(deploy, tmp_path: Path):
    # two containers on one volume: the index names the older build first, the newer one still serves
    old, new = _contract()
    first = deploy("1", old)
    second = deploy("2", new)
    dist = tmp_path / "dist"
    served = {path: path.read_bytes() for path in dist.rglob("*") if path.is_file()}
    deploy("1", old)
    for path, data in served.items():
        path.write_bytes(data)
    assert app_patches.build_id(dist) == second
    patch = app_patches._patch_from(first, dist)
    # …and the answer does not need the file: the other server deletes it when it starts again
    assert patch and patch == storage.get_bytes(app_patches._patch_key(first, second))


def test_old_builds_go_with_the_files_only_they_had(deploy, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(app_patches, "KEEP_BUILDS", 2)
    shared = {"vendor-00000000.js": b"never changes"}
    storage.put_bytes(app_patches._file_key("App-ffffffff.js"), b"left behind by an interrupted start")
    builds = [deploy(str(n), {**shared, f"App-{n:08}.js": b"%d" % n}) for n in range(4)]
    assert list(app_patches._builds()) == [builds[3], builds[2]]
    kept = sorted(p.name for p in Path(storage.local_path("app-files/files/x")).parent.iterdir())
    assert kept == ["App-00000002.js.gz", "App-00000003.js.gz", "vendor-00000000.js.gz"]


def test_a_file_dropped_beside_a_backup_stays_when_a_build_brings_it_back(deploy, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(app_patches, "KEEP_BUILDS", 1)
    first = {"App-00000001.js": b"1"}
    deploy("1", first)
    with storage.backup_guard():
        deploy("2", {"App-00000002.js": b"2"})
        deploy("1", first)
    storage.collect_deferred_deletes()
    assert storage.exists(app_patches._file_key("App-00000001.js"))


@pytest.mark.asyncio
async def test_a_failure_to_keep_a_build_stays_beside_the_start(
    deploy, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    deploy("1", {"App-00000001.js": b"1"})
    (tmp_path / "dist" / "index.html").write_text("a new build")

    def full(*_args: object, **_kwargs: object) -> str:
        raise OSError("No space left on device")

    monkeypatch.setattr(storage, "put_bytes", full)
    await app_patches.keep_running_build(tmp_path / "dist")
    await app_patches.keep_running_build(tmp_path / "no build here")


def test_a_rollback_makes_the_older_build_the_running_one(deploy):
    old, new = _contract()
    first = deploy("1", old)
    second = deploy("2", new)
    assert deploy("1", old) == first
    assert list(app_patches._builds())[:2] == [first, second]


if __name__ == "__main__":
    old, new = _contract()
    texts = {side: {n: d.decode() for n, d in build.items()} for side, build in (("old", old), ("new", new))}
    patch = base64.b64encode(app_patches.make_patch(old, new)).decode()
    FIXTURE.write_text(json.dumps({**texts, "patch": patch}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
