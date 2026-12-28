"""Rebuild the database and the files from an off-site backup (``offsite_store``), into an EMPTY target.

    RESTORE_DATABASE_URL=postgresql://… python -m app.offsite_restore \\
        --app kp-front --folder <copy of the backup folder> --key <private age key file> \\
        --storage <empty storage directory> [--set <set name>] [--check]

``--folder`` is a local copy of the SharePoint folder, its ``<app>-files`` folder included. Without
``--set`` the newest complete set is taken. ``--check`` proves the backup and restores nothing.

The order is what makes a refusal harmless: every file is decrypted and compared with its checksum
in a private directory first, then the files move to their place, and the database is restored LAST, in
ONE transaction that also compares the row counts. A refusal takes the files out again; they stay when
the answer of the database was lost, because it may have committed. A killed run
leaves files and an empty database: empty the directory and run it again. Needs ``age`` and the PostgreSQL
client tools; the backend image has them. Shared with the sibling app by copy.
"""

import argparse
import contextlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path, PurePosixPath
from typing import Any

from .offsite_store import PARTS, BackupError, backup_sets, libpq_target, sha256_of, tool

#: PostgreSQL 16 does not know this line of a newer pg_dump. It stands before the first statement.
_NEWER_SETTING = b"SET transaction_timeout = 0;\n"


#: Exit code: everything in the backup is good, but the database names files it never had.
INCOMPLETE = 3


#: What a fresh volume can hold by itself.
_VOLUME_METADATA = frozenset({"lost+found", ".snapshot", "System Volume Information"})
_OWN_PREFIX = ".restore-"
#: The restoring transaction holds it, so that asking for it waits until that transaction has ended.
_LOCK = "SELECT pg_advisory_xact_lock(7340217)"
_COUNT_TABLES = "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')"


def _run(command: list[str], what: str, environment: dict[str, str] | None = None) -> str:
    # Fixed executables, argv without a shell.
    result = subprocess.run(command, capture_output=True, env=environment, stdin=subprocess.DEVNULL)  # noqa: S603
    if result.returncode != 0:
        raise BackupError(f"{what}: {result.stderr.decode(errors='replace').strip()[:800]}")
    return result.stdout.decode()


def decrypt(source: Path, key: Path, destination: Path) -> None:
    try:
        command = [tool("age"), "--decrypt", "--identity", str(key), "--output", str(destination), str(source)]
        _run(command, f"{source.name} cannot be decrypted")
    except BackupError as error:
        if "no identity matched" in str(error):
            raise BackupError(f"this private key does not open {source.name}") from None
        raise
    destination.touch()  # age writes no output for an empty file


def choose_set(folder: Path, app: str, wanted: str | None) -> str:
    sets = backup_sets(app, (p.name for p in folder.iterdir()))
    if wanted is None:
        complete = sorted(name for name, parts in sets.items() if parts == set(PARTS))
        if not complete:
            raise BackupError(f"{folder} holds no complete {app} backup")
        return complete[-1]
    if lacking := set(PARTS) - sets.get(wanted, set()):
        raise BackupError(f"backup {wanted} is not complete, missing: {', '.join(sorted(lacking))}")
    return wanted


def read_manifest(folder: Path, name: str, key: Path, app: str, work: Path) -> dict[str, Any]:
    decrypt(folder / f"{name}.manifest.age", key, work / "manifest.json")
    manifest: dict[str, Any] = json.loads((work / "manifest.json").read_text())
    if manifest["version"] != 1 or manifest["app"] != app:
        raise BackupError(f"{name} is a version {manifest['version']} backup of {manifest['app']}")
    for path in manifest["files"]:
        parts = PurePosixPath(path).parts
        if not parts or path.startswith("/") or ".." in parts:
            raise BackupError(f"the manifest names an unsafe path: {path!r}")
    return manifest


def unpack_files(store: Path, manifest: dict[str, Any], key: Path, destination: Path, work: Path) -> None:
    """Decrypt every file and compare it with its size and checksum."""
    files = manifest["files"]
    absent = sorted(path for path, file in files.items() if not (store / file["object"]).is_file())
    if absent:
        raise BackupError(f"{len(absent)} of {len(files)} files are not in {store}, the first is {absent[0]}")
    for path, file in files.items():
        plain = work / "file"
        decrypt(store / file["object"], key, plain)
        if plain.stat().st_size != file["size"] or sha256_of(plain) != file["sha256"]:
            raise BackupError(f"{path} is not the file that was backed up")
        target = destination / path
        target.parent.mkdir(parents=True, exist_ok=True)
        plain.replace(target)


def unpack_database(folder: Path, name: str, manifest: dict[str, Any], key: Path, work: Path) -> Path:
    """The dump as SQL, complete before the first statement runs."""
    encrypted = folder / f"{name}.dump.age"
    if sha256_of(encrypted) != manifest["dump"]["sha256"]:
        raise BackupError(f"{encrypted.name} is damaged or belongs to another set")
    decrypt(encrypted, key, work / "db.dump")
    sql = work / "db.sql"
    _run(
        [tool("pg_restore"), "--no-owner", "--no-acl", f"--file={sql}", str(work / "db.dump")],
        "the dump cannot be read",
    )
    return sql


def _without_newer_setting(sql: Path) -> Path:
    older = sql.with_suffix(".older.sql")
    with sql.open("rb") as source, older.open("wb") as destination:
        for line in source:
            if line == _NEWER_SETTING:
                break
            destination.write(line)
        shutil.copyfileobj(source, destination)
    return older


def _literal(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def check_empty(storage: Path, database_url: str, own: Path | None = None) -> None:
    """Refuse a target that holds anything but volume metadata and ``own``, this run's directory."""
    storage.mkdir(parents=True, exist_ok=True)
    used = sorted(p.name for p in storage.iterdir() if p != own and p.name not in _VOLUME_METADATA)
    if used:
        hint = (
            ", an interrupted restore left it: empty the directory if the database has no tables"
            if used[0].startswith(_OWN_PREFIX)
            else ""
        )
        raise BackupError(f"refused: {storage} is not empty ({used[0]}){hint}")
    if psql(database_url, _COUNT_TABLES) != "0":
        raise BackupError("refused: the target database already has tables")


def psql(database_url: str, command: str) -> str:
    connection, environment = libpq_target(database_url)
    arguments = [tool("psql"), "--no-psqlrc", "-qAt", "-v", "ON_ERROR_STOP=1", "-c", command, "--dbname", connection]
    return _run(arguments, "the target database does not answer", environment).strip()


def _confirmed_empty(database_url: str) -> bool:
    try:
        # READ COMMITTED by name: under a stricter default the count would not see what the wait was for
        begin = "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout = '60s'"
        return psql(database_url, f"{begin}; {_LOCK}; {_COUNT_TABLES}") == "0"
    except BackupError:
        return False


def restore_database(database_url: str, sql: Path, tables: dict[str, int], work: Path) -> None:
    if int(psql(database_url, "SHOW server_version_num")) < 170000:
        sql = _without_newer_setting(sql)
    checks = work / "counts.sql"
    with checks.open("w") as file:
        for table, rows in tables.items():
            quoted = '"' + table.replace('"', '""') + '"'
            message = _literal(f"{table}: the row count differs from the backup")
            file.write(
                # The names come from the authenticated manifest and are quoted.
                f"DO $check$ BEGIN IF (SELECT count(*) FROM public.{quoted}) <> {int(rows)} "  # noqa: S608
                f"THEN RAISE EXCEPTION USING MESSAGE = {message}; END IF; END $check$;\n"
            )
    connection, environment = libpq_target(database_url)
    _run(
        [
            *(tool("psql"), "--no-psqlrc", "-q", "-v", "ON_ERROR_STOP=1", "--single-transaction", "-c", _LOCK),
            *("-o", os.devnull, "-f", str(sql), "-f", str(checks), "--dbname", connection),
        ],
        "the database step failed",
        environment,
    )


@contextlib.contextmanager
def _private_directory(storage: Path) -> Iterator[Path]:
    """Beside the target files, so that moving them is a rename."""
    with tempfile.TemporaryDirectory(prefix=_OWN_PREFIX, dir=storage) as work:
        yield Path(work)


@contextlib.contextmanager
def _in_place(unpacked: Path, storage: Path, database_url: str) -> Iterator[None]:
    """Move the files into the storage for the block that restores the database. When that fails, back
    again – but only from a database that is confirmed to be empty."""
    moved: list[Path] = []
    in_block = False
    try:
        for entry in sorted(unpacked.iterdir()):
            moved.append(entry.rename(storage / entry.name))
        in_block = True
        yield
    except BaseException as error:
        if in_block and not _confirmed_empty(database_url):
            raise BackupError(
                "the database may be restored although the step failed, so the files stay in place. "
                f"Compare both with the backup, or empty both and run it again. The cause: {error}"
            ) from error
        for entry in moved:
            entry.rename(unpacked / entry.name)
        if isinstance(error, BackupError):
            raise BackupError(f"nothing was changed: {error}") from error
        raise


def restore(
    *, app: str, folder: Path, key: Path, storage: Path, database_url: str, wanted: str | None, check_only: bool
) -> tuple[str, list[str]]:
    """Returns what was done, and the files the database names that the backup never had."""
    name = choose_set(folder, app, wanted)
    storage.mkdir(parents=True, exist_ok=True)
    if not check_only:
        check_empty(storage, database_url)
    with _private_directory(storage) as work:
        manifest = read_manifest(folder, name, key, app, work)
        sql = unpack_database(folder, name, manifest, key, work)
        unpacked = work / "files"
        unpacked.mkdir()
        unpack_files(folder / f"{app}-files", manifest, key, unpacked, work)
        tables = manifest["dump"]["tables"]
        if not check_only:
            check_empty(storage, database_url, own=work)  # unpacking can take minutes
            with _in_place(unpacked, storage, database_url):
                restore_database(database_url, sql, tables, work)
    done = "Checked, nothing restored" if check_only else "Restored"
    size = sum(file["size"] for file in manifest["files"].values())
    lines = [f"{done}: {name}", f"{sum(tables.values())} rows in {len(tables)} tables"]
    lines.append(f"{len(manifest['files'])} files, {size} bytes, every checksum equal")
    return "\n".join(lines), manifest["missing"]


def main() -> int:
    parser = argparse.ArgumentParser(prog="python -m app.offsite_restore", description=(__doc__ or "").split("\n")[0])
    parser.add_argument("--app", required=True, choices=["kp-front", "kp-rueck"])
    parser.add_argument("--folder", required=True, type=Path)
    parser.add_argument("--key", required=True, type=Path)
    parser.add_argument("--storage", required=True, type=Path)
    parser.add_argument("--set", dest="wanted")
    parser.add_argument("--check", action="store_true", help="prove the backup, restore nothing")
    given = parser.parse_args()
    database_url = os.environ.get("RESTORE_DATABASE_URL", "")
    if not database_url and not given.check:
        parser.error("set RESTORE_DATABASE_URL to the empty target database")
    os.umask(0o077)
    try:
        done, missing = restore(
            app=given.app,
            folder=given.folder,
            key=given.key,
            storage=given.storage,
            database_url=database_url,
            wanted=given.wanted,
            check_only=given.check,
        )
    except (BackupError, OSError, ValueError, KeyError) as error:
        print(f"Restore stopped: {error}", file=sys.stderr)
        return 1
    print(done)
    if missing:
        print(f"INCOMPLETE: {len(missing)} files were already gone when the backup was made:", file=sys.stderr)
        print("\n".join(f"  {path}" for path in missing), file=sys.stderr)
        return INCOMPLETE
    return 0


if __name__ == "__main__":
    sys.exit(main())
