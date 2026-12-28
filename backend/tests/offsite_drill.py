"""The off-site backup end to end, with the real pg_dump, age, pg_restore and psql. No network.

seed → first night → second night (only the new file goes up) → a cut object list deletes nothing,
a whole one lets the expired set go → delete the source → refuse the
wrong key, missing, cut and foreign files → restore into an empty target → compare every row and
file → refuse a target that is in use. ``scripts/offsite-drill.sh`` runs it in the backend image
against a throwaway PostgreSQL. ``--big <GB>`` instead backs up that much and prints the peak memory.

Shared with the sibling app by copy; ``offsite_drill_seed.py`` is each app's own.
"""

import asyncio
import hashlib
import os
import resource
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker, create_async_engine

from app import offsite_restore
from tests.offsite_drill_seed import APP, STORAGE, run_backup, seed
from tests.offsite_fake import FakeSharePoint

SOURCE_URL = os.environ["DATABASE_URL"].replace("postgresql://", "postgresql+asyncpg://")
TARGET_URL = SOURCE_URL.rsplit("/", 1)[0] + "/restored"


def expect(holds: bool, what: str) -> None:
    if not holds:
        sys.exit(f"FAIL: {what}")
    print(f"  ok: {what}")


async def rows(engine: AsyncEngine) -> dict[str, str]:
    """Table → count and a checksum over every value of every row."""
    async with engine.connect() as db:
        tables = await db.execute(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1"))
        found = {}
        for table in tables.scalars().all():
            query = (
                "SELECT count(*) || ' ' || coalesce(md5(string_agg(md5(t::text), '' ORDER BY md5(t::text))), '')"
                ' FROM "TABLE" t'.replace("TABLE", table)
            )
            found[table] = (await db.execute(text(query))).scalar_one()
        return found


def files(root: Path) -> dict[str, str]:
    visible = [
        p for p in root.rglob("*") if p.is_file() and not any(q.startswith(".") for q in p.relative_to(root).parts)
    ]
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in visible}


def restore(folder: Path, key: Path, storage: Path, *more: str) -> subprocess.CompletedProcess[str]:
    command = [sys.executable, "-m", "app.offsite_restore", "--app", APP, "--folder", str(folder), "--key", str(key)]
    environment = {**os.environ, "RESTORE_DATABASE_URL": TARGET_URL}
    result = subprocess.run(  # noqa: S603
        [*command, "--storage", str(storage), *more], capture_output=True, text=True, env=environment
    )
    print("    " + (result.stdout + result.stderr).strip().replace("\n", "\n    "))
    return result


async def drill(scratch: Path, key: Path) -> None:
    source = create_async_engine(SOURCE_URL)
    sessions = async_sessionmaker(source, expire_on_commit=False)
    sharepoint = FakeSharePoint(scratch / "sharepoint", page_size=2)

    await seed(sessions, 1)
    async with sharepoint.client as client:
        first = await run_backup(source, sessions, client)
        await asyncio.sleep(1.1)  # a set is named by the second
        await seed(sessions, 2)
        rows_before, files_before = await rows(source), files(STORAGE)
        second = await run_backup(source, sessions, client)
    print(f"  first night {first}\n  second night {second}")
    expect(
        first["uploadedFiles"] > 0 and second["uploadedFiles"] == 1, "the second night uploads one file, the new one"
    )
    expect(sum(int(r.split()[0]) for r in rows_before.values()) > 0, "the source is not empty")
    encrypted = [p for p in sharepoint.root.rglob("*") if p.is_file() and p.suffix != ".txt"]
    expect(all(p.read_bytes().startswith(b"age-encryption.org/v1") for p in encrypted), "every upload is encrypted")

    expired = sharepoint.root / f"{APP}_2020-01-02T011700Z"
    for path in list(sharepoint.root.glob(f"{first['set']}.*")):
        shutil.copy(path, path.with_name(path.name.replace(first["set"], expired.name)))
    unneeded = sharepoint.root / f"{APP}-files" / f"{'0' * 64}.age"
    unneeded.write_bytes(b"age-encryption.org/v1 no set names this")
    [kept] = sharepoint.root.glob(f"{first['set']}.objects.txt")
    whole_list = kept.read_bytes()
    kept.write_bytes(whole_list[: len(whole_list) // 2])
    stored_before = {p for p in sharepoint.root.rglob("*") if p.is_file()}
    async with sharepoint.client as client:
        await asyncio.sleep(1.1)
        third = await run_backup(source, sessions, client)
        lost = stored_before - {p for p in sharepoint.root.rglob("*") if p.is_file()}
        expect(
            "not whole" in third["cleanupError"] and not lost, "a cut object list: nothing is deleted, and it says so"
        )
        kept.write_bytes(whole_list)
        await asyncio.sleep(1.1)
        second = await run_backup(source, sessions, client)
    lost = stored_before - {p for p in sharepoint.root.rglob("*") if p.is_file()}
    gone = {p.name.split(".")[0] for p in lost - {unneeded}}
    expect(
        second["cleanupError"] is None and unneeded in lost and gone == {expired.name},
        "with the whole list only the expired set and the unneeded file go",
    )

    async with source.connect() as db:
        await db.execution_options(isolation_level="AUTOCOMMIT")
        await db.execute(text("CREATE DATABASE restored"))
        await db.execute(text("DROP SCHEMA public CASCADE"))
        await db.execute(text("CREATE SCHEMA public"))
    shutil.rmtree(STORAGE, ignore_errors=True)
    print("  the source database and its files are gone")

    target = create_async_engine(TARGET_URL)
    storage = scratch / "restored"
    folder = sharepoint.root
    other = scratch / "other.txt"
    subprocess.run(["age-keygen", "-o", str(other)], check=True, capture_output=True)  # noqa: ASYNC221, S603, S607
    stored = max((folder / f"{APP}-files").iterdir(), key=lambda p: p.stat().st_size)
    [dump] = folder.glob(f"{second['set']}.dump.age")
    whole = {path: path.read_bytes() for path in (stored, dump)}

    async def refused(what: str, words: str, with_key: Path = key) -> None:
        result = restore(folder, with_key, storage)
        untouched = not await rows(target) and not files(storage)
        expect(result.returncode == 1 and words in result.stderr and untouched, f"{what}: refused, target untouched")
        for path, content in whole.items():
            path.write_bytes(content)

    await refused("wrong key", "this private key does not open", other)
    stored.unlink()
    await refused("missing file", "files are not in")
    stored.write_bytes(whole[stored][:-20])
    await refused("cut file", "cannot be decrypted")
    dump.write_bytes(whole[dump][:-20])
    await refused("cut dump", "is damaged")

    # A database whose own default is the stricter isolation: a COMMIT that is still running must be seen.
    async with target.connect() as db:
        await db.execution_options(isolation_level="AUTOCOMMIT")
        await db.execute(text("ALTER DATABASE restored SET default_transaction_isolation TO 'repeatable read'"))
    await target.dispose()
    async with target.connect() as db:
        await db.execute(text(offsite_restore._LOCK))
        await db.execute(text("CREATE TABLE late (id int)"))
        empty = asyncio.create_task(asyncio.to_thread(offsite_restore._confirmed_empty, TARGET_URL))
        await asyncio.sleep(1)
        await db.commit()
        expect(not await empty, "a restore that commits late is not taken for an empty database")
        await db.execute(text("DROP TABLE late"))
        await db.commit()
    expect(offsite_restore._confirmed_empty(TARGET_URL), "an empty database is confirmed as empty")

    expect(restore(folder, key, scratch / "check", "--check").returncode == 0, "--check proves the backup")
    expect(not await rows(target), "--check restores nothing")
    expect(restore(folder, key, storage).returncode == 0, "restore into the empty target")
    expect(await rows(target) == rows_before, f"all {len(rows_before)} tables are equal, row by row")
    expect(files(storage) == files_before, f"all {len(files_before)} files are equal")
    expect("not empty" in restore(folder, key, storage).stderr, "a second restore over it is refused")
    expect("already has tables" in restore(folder, key, scratch / "empty").stderr, "a database in use is refused")
    expect(await rows(target) == rows_before, "the refusals changed nothing")


async def big(scratch: Path, gigabytes: float) -> None:
    source = create_async_engine(SOURCE_URL)
    sessions = async_sessionmaker(source, expire_on_commit=False)
    # No example data: its running Einsatz would hold back a first copy of this size.
    count = max(1, round(gigabytes * 1024 / 100))
    for number in range(count):  # 100 MB each, the upload limit: sparse, with a distinct start
        path = STORAGE / "media" / f"big-{number}.mp4"
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("wb") as file:
            file.write(os.urandom(4096))
            file.truncate(100 * 1024 * 1024)
    before = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
    for night in (1, 2):
        started, cpu = time.monotonic(), time.process_time()
        async with FakeSharePoint(scratch / "sharepoint").client as client:
            report = await run_backup(source, sessions, client)
        own = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
        tools = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss // 1024
        print(f"night {night}: {report}")
        print(f"  {time.monotonic() - started:.0f} s, {time.process_time() - cpu:.0f} s CPU of the app process")
        print(f"  peak memory: app process {own} MB (before the backup {before} MB), largest tool {tools} MB")
        await asyncio.sleep(1.1)


async def main() -> None:
    with tempfile.TemporaryDirectory(prefix="offsite-drill-") as directory:
        scratch = Path(directory)
        if "--big" in sys.argv:
            await big(scratch, float(sys.argv[sys.argv.index("--big") + 1]))
        else:
            await drill(scratch, Path(os.environ["DRILL_KEY"]))
            print(f"offsite-drill: PASS – {APP}, database and files are identical")


if __name__ == "__main__":
    asyncio.run(main())
