"""The off-site backup's engine against a SharePoint folder on disk. Shared with the sibling app.

``age`` is a stand-in here (the test machines have none); ``scripts/offsite-drill.sh`` runs the
real tools in the real image, with the restore.
"""

import datetime
import json
import logging
import sys
from pathlib import Path

import pytest

from app import offsite_restore, offsite_store
from app.offsite_store import BackupError, Dump, Target, backup_sets, expired_sets, object_name, upload_set
from tests.offsite_fake import DRIVE, FOLDER, SECRET, FakeSharePoint

APP = "kp-front"
PUBLIC = "age1" + "q" * 58
TARGET = Target("tenant", "client", SECRET, DRIVE, FOLDER, PUBLIC)
PARTS = {"dump.age", "manifest.age", "objects.txt"}

FAKE_AGE = f"""#!{sys.executable}
import pathlib, sys
arguments = sys.argv[1:]
value = lambda name: arguments[arguments.index(name) + 1]
header = b"age-encryption.org/v1\\n"
if "--encrypt" in arguments:
    with open(value("--output"), "wb") as out:
        out.write(header + value("--recipient").encode() + b"\\n")
        while chunk := sys.stdin.buffer.read(65536):
            out.write(chunk)
        out.write(b"END")
else:
    body = pathlib.Path(arguments[-1]).read_bytes()
    recipient, _, content = body.removeprefix(header).partition(b"\\n")
    if recipient != pathlib.Path(value("--identity")).read_bytes():
        sys.exit("age: error: no identity matched any of the recipients")
    if not content.endswith(b"END"):
        sys.exit("age: error: unexpected EOF")
    if content[:-3]:  # the real one opens its output with the first byte
        pathlib.Path(value("--output")).write_bytes(content[:-3])
"""


@pytest.fixture(autouse=True)
def _tools(tmp_path, monkeypatch):
    age = tmp_path / "bin" / "age"
    age.parent.mkdir()
    age.write_text(FAKE_AGE)
    age.chmod(0o700)
    monkeypatch.setattr(offsite_store.shutil, "which", lambda name: str(age) if name == "age" else None)


@pytest.fixture
def waits(monkeypatch) -> list[float]:
    asked: list[float] = []

    async def sleep(seconds: float) -> None:
        asked.append(seconds)

    monkeypatch.setattr(offsite_store.asyncio, "sleep", sleep)
    return asked


@pytest.fixture
def folder(tmp_path) -> FakeSharePoint:
    return FakeSharePoint(tmp_path / "sharepoint", page_size=2)


@pytest.fixture
def night(tmp_path, folder):
    """Run one night over ``tmp_path/source``; the clock of the set names is real."""
    source = tmp_path / "source"
    source.mkdir()
    work = tmp_path / "work"
    work.mkdir()

    async def run(files: dict[str, bytes], *, named: set[str] | None = None, busy=False, target=TARGET) -> dict:
        for old in [p for p in source.rglob("*") if p.is_file()]:
            if old.relative_to(source).as_posix() not in files:
                old.unlink()
        for name, content in files.items():
            path = source / name
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.exists() or path.read_bytes() != content:
                path.unlink(missing_ok=True)
                path.write_bytes(content)
        dump = work / "db.dump.age"
        dump.write_bytes(b"encrypted dump")

        async def is_busy() -> bool:
            return busy() if callable(busy) else busy

        async with folder.client as client:
            return await upload_set(
                client,
                app=APP,
                target=target,
                dump=Dump(
                    dump, offsite_store.sha256_of(dump), {"incident": 3}, frozenset(files if named is None else named)
                ),
                files=source,
                index=tmp_path / "index.json",
                work=work,
                busy=is_busy,
            )

    return run


def _age_sets(folder: FakeSharePoint, days: int, *, newest: bool = False) -> None:
    """Pretend every set in the folder (or only the newest) was made ``days`` ago."""
    date = datetime.datetime.now(datetime.UTC).date() - datetime.timedelta(days=days)
    names = [p.name.split(".")[0] for p in folder.root.iterdir() if p.is_file()]
    for path in [p for p in folder.root.iterdir() if p.is_file() and (not newest or p.name.startswith(max(names)))]:
        path.rename(path.with_name(f"{APP}_{date}T{path.name.split('T', 1)[1]}"))


async def test_a_second_night_uploads_only_what_is_new(night, folder):
    first = await night({"plans/a.pdf": b"A", "media/b.jpg": b"B", "media/same.jpg": b"B"})
    assert (first["files"], first["uploadedFiles"]) == (3, 2)
    second = await night({"plans/a.pdf": b"A", "media/b.jpg": b"B", "media/c.jpg": b"C"})
    assert (second["files"], second["uploadedFiles"], second["uploadedBytes"]) == (3, 1, 1)
    assert len(folder.names(f"{APP}-files")) == 3
    # nothing readable: neither a path nor a content hash is in a name
    assert all("a.pdf" not in name for name in folder.names() + folder.names(f"{APP}-files"))


async def test_the_dump_goes_up_last_so_an_interrupted_night_is_no_backup(night, folder, tmp_path, waits):
    folder.fail("PUT", f"{object_name(PUBLIC, offsite_store.hashlib.sha256(b'BB').hexdigest())}", 403)
    with pytest.raises(BackupError, match="403"):
        await night({"a": b"A", "b": b"BB"})
    assert list(backup_sets(APP, folder.names()).values()) == [{"objects.txt"}]
    with pytest.raises(BackupError, match="no complete"):
        offsite_restore.choose_set(folder.root, APP, None)
    # the next night continues: the file that arrived is not sent again
    assert (await night({"a": b"A", "b": b"BB"}))["uploadedFiles"] == 1


async def test_a_large_file_goes_up_in_parts_and_survives_a_throttle_and_a_lost_answer(
    night, folder, waits, monkeypatch
):
    monkeypatch.setattr(offsite_store, "CHUNK", 320 * 1024)
    content = bytes(range(256)) * 4000  # 1 MB: four parts
    folder.fail("PUT", "upload.example", 429, {"Retry-After": "7"})
    folder.lose("PUT", "upload.example")
    await night({"film.mp4": content})
    assert waits == [7.0, 4.0]
    [stored] = (folder.root / f"{APP}-files").iterdir()
    assert stored.read_bytes().endswith(content + b"END")
    assert folder.largest_body <= 320 * 1024
    assert folder.largest_held < 1000  # no part stays in memory after its request


async def test_a_wait_longer_than_the_run_allows_ends_it_at_once(night, folder, waits):
    folder.fail("PUT", "objects.txt", 429, {"Retry-After": "7200"})
    with pytest.raises(BackupError, match="429"):
        await night({"a": b"A"})
    assert waits == []


async def test_a_deleted_file_leaves_the_backup_after_the_retention_and_not_before(night, folder):
    await night({"kept": b"K", "deleted": b"D"})
    _age_sets(folder, 20)
    await night({"kept": b"K"})
    assert len(folder.names(f"{APP}-files")) == 2
    _age_sets(folder, offsite_store.KEEP_MONTHLY_DAYS + 1)
    (folder.root / "Notizen.docx").write_bytes(b"a person's own file")
    await night({"kept": b"K"})
    assert folder.names(f"{APP}-files") == [object_name(PUBLIC, offsite_store.hashlib.sha256(b"K").hexdigest())]
    assert len(backup_sets(APP, folder.names())) == 1
    assert "Notizen.docx" in folder.names()


@pytest.mark.parametrize(
    "damage",
    [None, lambda whole: b"", lambda whole: whole[:65], lambda whole: whole[: len(whole) // 2], lambda whole: b"\xff"],
    ids=["missing", "empty", "one name lost", "cut", "unreadable"],
)
async def test_nothing_is_deleted_unless_every_kept_list_is_whole(night, folder, caplog, damage):
    """An expired set and a file nobody needs are there, and stay: the bad list could have named it."""
    await night({"kept": b"K", "expired": b"E"})
    _age_sets(folder, offsite_store.KEEP_MONTHLY_DAYS + 1)
    folder.fail("DELETE", "", 403)
    await night({"kept": b"K", "deleted": b"D"})
    _age_sets(folder, 1, newest=True)
    newest = max(folder.root.glob("*.objects.txt"))
    whole = newest.read_bytes()
    newest.unlink()
    if damage is not None:
        newest.write_bytes(damage(whole))
    before = set(folder.names()) | set(folder.names(f"{APP}-files"))
    report = await night({"kept": b"K"})
    assert before <= set(folder.names()) | set(folder.names(f"{APP}-files"))
    assert "is not whole" in report["cleanupError"] and "is not whole" in caplog.text


async def test_a_failed_clean_up_does_not_undo_a_complete_backup(night, folder, caplog):
    await night({"kept": b"K", "deleted": b"D"})
    _age_sets(folder, 400)
    folder.fail("DELETE", "", 403)
    report = await night({"kept": b"K"})
    assert "403" in report["cleanupError"]
    assert "the clean-up failed" in caplog.text


def test_thirty_days_and_the_first_complete_set_of_each_month_are_kept():
    today = datetime.date(2026, 12, 28)
    dates = [today - datetime.timedelta(days=n) for n in range(420)]
    sets = {f"{APP}_{date}T021700Z": set(PARTS) for date in dates}
    sets[f"{APP}_2026-06-01T021700Z"] = {"objects.txt"}  # an unfinished night is not June's
    kept = sorted(name.split("_")[1][:10] for name in sets.keys() - set(expired_sets(sets, today)))
    monthly = [d for d in kept if d < "2026-11-28"]
    assert monthly == [f"2026-{m:02d}-01" if m != 6 else "2026-06-02" for m in range(1, 12)]
    assert len(kept) - len(monthly) == 31


@pytest.mark.parametrize("with_files", [True, False])
async def test_a_set_without_files_is_not_the_one_of_its_month_while_another_has_them(night, folder, with_files):
    """The first night of October ran without its volume."""
    today = datetime.datetime.now(datetime.UTC).date()
    month = (today - datetime.timedelta(days=70)).replace(day=1)
    for day, files in ((1, {}), (2, {"a": b"A"} if with_files else {}), (3, {"a": b"A"} if with_files else {})):
        report = await night(files, named=set())
        for path in folder.root.glob(f"{report['set']}.*"):
            path.rename(path.with_name(path.name.replace(report["set"], f"{APP}_{month.replace(day=day)}T021700Z")))
    report = await night({"now": b"N"})
    assert report["cleanupError"] is None
    kept = f"{APP}_{month.replace(day=2 if with_files else 1)}T021700Z"
    assert backup_sets(APP, folder.names()) == {kept: PARTS, report["set"]: PARTS}
    assert len(folder.names(f"{APP}-files")) == (2 if with_files else 1)


async def test_a_broken_list_of_a_set_past_every_limit_does_not_stop_the_clean_up(night, folder):
    await night({"a": b"A"})
    _age_sets(folder, offsite_store.KEEP_MONTHLY_DAYS + 1)
    [broken] = folder.root.glob("*.objects.txt")
    folder.fail("GET", broken.name, 404)
    report = await night({"b": b"B"})
    assert report["cleanupError"] is None
    assert list(backup_sets(APP, folder.names())) == [report["set"]]


async def test_a_new_key_uploads_every_file_again(night, folder):
    await night({"a": b"A"})
    other = Target(**{**TARGET.__dict__, "recipient": "age1" + "z" * 58})
    assert (await night({"a": b"A"}, target=other))["uploadedFiles"] == 1


async def test_a_running_einsatz_pauses_a_large_upload_but_not_a_days_photos(night, tmp_path, monkeypatch):
    monkeypatch.setattr(offsite_store, "BUSY_UPLOAD_LIMIT", 10)
    await night({})  # the first copy is complete
    (tmp_path / "index.json").unlink()
    with pytest.raises(BackupError, match="paused for a running Einsatz after 0 of 2"):
        await night({"old": b"x" * 20, "small": b"y"}, busy=(tmp_path / "index.json").exists)  # once all is read
    assert (await night({"small": b"y", "photo": b"z" * 9}, busy=True))["uploadedFiles"] == 2


async def test_the_first_copy_asks_for_a_running_einsatz_before_every_file(night, folder, monkeypatch):
    """However little is left; what is done stays done."""
    files = {"1": b"x", "2": b"yy"}
    read: list[str] = []
    real = offsite_store.sha256_of
    monkeypatch.setattr(offsite_store, "sha256_of", lambda path: read.append(path.name) or real(path))
    with pytest.raises(BackupError, match="paused for a running Einsatz, 1 files are not read yet"):
        await night(files, busy=lambda: "1" in read)
    with pytest.raises(BackupError, match="paused for a running Einsatz after 1 of 2 new files"):
        await night(files, busy=lambda: bool(list(folder.root.glob(f"{APP}-files/*.age"))))
    assert (await night(files))["uploadedFiles"] == 1
    assert (await night({**files, "3": b"z"}, busy=True))["uploadedFiles"] == 1  # a later, small night


async def test_a_running_einsatz_pauses_the_reading_between_two_files(night, monkeypatch):
    monkeypatch.setattr(offsite_store, "BUSY_UPLOAD_LIMIT", 4)
    read: list[str] = []
    real = offsite_store.sha256_of
    monkeypatch.setattr(offsite_store, "sha256_of", lambda path: read.append(path.name) or real(path))
    files = {"1": b"x" * 20, "2": b"y" * 20, "3": b"z" * 5}
    with pytest.raises(BackupError, match="paused for a running Einsatz, 3 files are not read yet"):
        await night(files, busy=True)
    assert "1" not in read
    with pytest.raises(BackupError, match="1 files are not read yet"):
        await night({**files, "0": b"0" * 20}, busy=lambda: "2" in read)
    read.clear()
    await night({**files, "0": b"0" * 20})
    assert "3" in read and not {"1", "2"} & set(read)  # what was read stays known


async def test_a_file_missing_at_the_source_is_named_and_the_backup_is_made(night, folder, caplog):
    assert (await night({"a": b"A"}, named={"a", "lost"}))["missingFiles"] == 1
    assert "1 file(s) the database names are not in the storage: lost" in caplog.text


async def test_an_empty_storage_still_saves_the_database_but_is_no_success(night, folder):
    """A volume that is not mounted: the old files must not expire from it either."""
    await night({"a": b"A"})
    _age_sets(folder, offsite_store.KEEP_MONTHLY_DAYS + 1)
    with pytest.raises(BackupError, match="is the volume mounted"):
        await night({}, named={"a"})
    assert list(backup_sets(APP, folder.names()).values()) == [PARTS, PARTS]
    assert len(folder.names(f"{APP}-files")) == 1


async def test_no_secret_reaches_the_log_or_an_error(night, folder, caplog, waits, monkeypatch):
    caplog.set_level(logging.INFO)
    monkeypatch.setattr(offsite_store, "CHUNK", 320 * 1024)
    folder.fail("PUT", "upload.example", 503)
    folder.fail("PUT", "upload.example", 400)
    with pytest.raises(BackupError) as refused:
        await night({"film": b"x" * 700_000})
    wrong = Target(**{**TARGET.__dict__, "client_secret": "wrong-value"})
    with pytest.raises(BackupError, match="AADSTS7000215") as denied:
        await night({"a": b"A"}, target=wrong)
    private = Target(**{**TARGET.__dict__, "recipient": "AGE-SECRET-KEY-1ABC"})
    with pytest.raises(BackupError, match="not a public key") as leaked:
        await night({"a": b"A"}, target=private)
    ours = [r.getMessage() for r in caplog.records if r.name.startswith("app")]
    said = "\n".join([*ours, str(refused.value), str(denied.value), str(leaked.value)])
    assert "503" in said and "400" in said
    for secret in (SECRET, "wrong-value", "AGE-SECRET", "?secret=", "Bearer"):
        assert secret not in said


@pytest.mark.parametrize(
    "body",
    [
        {"error": {"code": "https://upload.example/up?secret=1", "message": "https://upload.example/up?secret=1"}},
        {"error": "https://upload.example/up?secret=1", "error_description": f"AADSTS50011 sent {SECRET}"},
        {"error": ["?secret=1"]},
    ],
)
async def test_an_answer_that_repeats_the_request_does_not_reach_the_log(night, folder, caplog, waits, body):
    folder.error_body = body
    folder.fail("PUT", "objects.txt", 503)
    folder.fail("PUT", "objects.txt", 400)
    with pytest.raises(BackupError, match="answered 400") as refused:
        await night({"a": b"A"})
    said = str(refused.value) + "".join(r.getMessage() for r in caplog.records if r.name.startswith("app"))
    assert "secret=" not in said and SECRET not in said


# --- the way back, up to the database (the drill restores one) -----------------------------


@pytest.fixture
def key(tmp_path) -> Path:
    path = tmp_path / "key.txt"
    path.write_text(PUBLIC)  # the stand-in's «private key»
    return path


def _unpack(folder: FakeSharePoint, key: Path, tmp_path: Path) -> Path:
    work, out = tmp_path / "restore-work", tmp_path / "out"
    work.mkdir(exist_ok=True)
    name = offsite_restore.choose_set(folder.root, APP, None)
    manifest = offsite_restore.read_manifest(folder.root, name, key, APP, work)
    offsite_restore.unpack_files(folder.root / f"{APP}-files", manifest, key, out, work)
    return out


async def test_every_file_comes_back_byte_for_byte(night, folder, key, tmp_path):
    files = {"plans/a.pdf": b"A" * 5000, "media/x/b.jpg": b"B", "media/x/same.jpg": b"B", "empty": b""}
    await night(files)
    out = _unpack(folder, key, tmp_path)
    assert {p.relative_to(out).as_posix(): p.read_bytes() for p in out.rglob("*") if p.is_file()} == files


async def test_a_backup_with_missing_files_names_them_and_is_no_plain_success(
    night, folder, key, tmp_path, monkeypatch, capsys
):
    monkeypatch.setattr(offsite_restore, "unpack_database", lambda *given: tmp_path / "db.sql")
    given = f"x --app {APP} --folder {folder.root} --key {key} --storage {tmp_path / 'target'} --check"
    monkeypatch.setattr("sys.argv", given.split())
    await night({"a": b"A"})
    assert offsite_restore.main() == 0
    _age_sets(folder, 1)
    await night({"a": b"A"}, named={"a", "gone/1.jpg", "gone/2.jpg"})
    assert offsite_restore.main() == 3
    said = capsys.readouterr().err
    assert "2 files" in said and "gone/1.jpg" in said and "gone/2.jpg" in said


@pytest.fixture
def restore(folder, key, tmp_path, monkeypatch):
    """Restore into ``tmp_path/target``. ``database`` stands in for the target's one transaction."""

    def run(database=lambda: None, tables: str = "0") -> None:
        monkeypatch.setattr(offsite_restore, "unpack_database", lambda *given: tmp_path / "db.sql")
        monkeypatch.setattr(offsite_restore, "psql", lambda url, query: tables)
        monkeypatch.setattr(offsite_restore, "restore_database", lambda *given: database())
        offsite_restore.restore(
            app=APP,
            folder=folder.root,
            key=key,
            storage=tmp_path / "target",
            database_url="postgresql://target",
            wanted=None,
            check_only=False,
        )

    return run


async def test_only_volume_metadata_may_be_in_the_target_directory(night, restore, tmp_path):
    await night({"a": b"A"})
    (tmp_path / "target" / "lost+found").mkdir(parents=True)
    (tmp_path / "target" / ".hidden").write_text("somebody's data")
    with pytest.raises(BackupError, match=r"is not empty \(\.hidden\)"):
        restore()
    (tmp_path / "target" / ".hidden").unlink()
    with pytest.raises(BackupError, match="already has tables"):
        restore(tables="1")
    restore()
    assert (tmp_path / "target" / "a").read_bytes() == b"A"


async def test_a_target_that_fills_while_the_files_are_unpacked_is_refused(night, restore, tmp_path, monkeypatch):
    await night({"a": b"A"})
    unpack = offsite_restore.unpack_files

    def slow(*given):
        unpack(*given)
        (tmp_path / "target" / "b").write_text("written meanwhile")

    monkeypatch.setattr(offsite_restore, "unpack_files", slow)
    with pytest.raises(BackupError, match="is not empty"):
        restore(database=lambda: pytest.fail("the database was written"))
    assert [p.name for p in (tmp_path / "target").iterdir()] == ["b"]


async def test_the_files_are_in_place_before_the_database_and_leave_again_when_it_fails(night, restore, tmp_path):
    await night({"media/a": b"A", "b": b"B"})
    target = tmp_path / "target"

    def refused():
        assert (target / "media/a").exists() and (target / "b").exists()
        raise BackupError("the database refused")

    with pytest.raises(BackupError, match="nothing was changed: the database refused"):
        restore(refused)
    assert list(target.iterdir()) == []
    restore()  # and it can be repeated
    assert (target / "media/a").exists()


@pytest.mark.parametrize("answer", ["46", None], ids=["it committed", "no answer"])
async def test_the_files_stay_when_the_database_may_have_committed(night, restore, tmp_path, monkeypatch, answer):
    """The connection broke after the COMMIT was sent."""
    await night({"b": b"B"})

    def psql(url, query):
        if answer is None:
            raise BackupError("the target database does not answer")
        return answer

    def lost():
        monkeypatch.setattr(offsite_restore, "psql", psql)
        raise BackupError("the connection to the server was lost")

    with pytest.raises(BackupError, match=r"may be restored.*was lost") as stopped:
        restore(lost)
    assert "nothing was changed" not in str(stopped.value)
    assert (tmp_path / "target/b").read_bytes() == b"B"


async def test_the_wrong_key_a_missing_a_cut_and_a_swapped_file_are_refused(night, folder, key, tmp_path):
    await night({"a": b"A" * 100, "b": b"B" * 100})
    wrong = tmp_path / "wrong.txt"
    wrong.write_text("age1other")
    with pytest.raises(BackupError, match="this private key does not open"):
        _unpack(folder, wrong, tmp_path)
    first, second = sorted((folder.root / f"{APP}-files").iterdir())
    whole = first.read_bytes()
    first.write_bytes(whole[:-10])
    with pytest.raises(BackupError, match="cannot be decrypted"):
        _unpack(folder, key, tmp_path)
    first.write_bytes(second.read_bytes())
    with pytest.raises(BackupError, match="is not the file that was backed up"):
        _unpack(folder, key, tmp_path)
    first.unlink()
    with pytest.raises(BackupError, match="1 of 2 files are not in"):
        _unpack(folder, key, tmp_path)


async def test_a_manifest_that_leaves_the_target_directory_is_refused(night, folder, key, tmp_path):
    await night({"a": b"A"})
    [manifest] = folder.root.glob("*.manifest.age")
    header, _, body = manifest.read_bytes().rpartition(b"\n")
    content = json.loads(body[:-3])
    content["files"] = {"../outside": content["files"]["a"]}
    manifest.write_bytes(header + b"\n" + json.dumps(content).encode() + b"END")
    with pytest.raises(BackupError, match="unsafe path"):
        _unpack(folder, key, tmp_path)


def test_the_newer_setting_is_dropped_from_the_preamble_only(tmp_path):
    sql = tmp_path / "db.sql"
    line = b"SET transaction_timeout = 0;\n"
    sql.write_bytes(b"SET a = 1;\n" + line + b"COPY t FROM stdin;\n" + line + b"\\.\n")
    assert offsite_restore._without_newer_setting(sql).read_bytes() == (
        b"SET a = 1;\nCOPY t FROM stdin;\n" + line + b"\\.\n"
    )
