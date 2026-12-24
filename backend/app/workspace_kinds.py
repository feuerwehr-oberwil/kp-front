"""Board objects a saving build does not know are KEPT (review of #338, 10.10.2026).

An older build drops a board kind it has never heard of at its load gate, and its next full save
then carries a workspace without those objects — which the server stored as «deleted», for every
device. The client gate now passes unknown kinds through untouched (src/lib/workspace ·
isPassengerAnno), but builds already in the field do not, so the server keeps the promise for
them: a save stamped with a `schemaVersion` below the version a STORED object's kind arrived with
never removes that object. The object is put back, into the unified `objects` and into the
legacy `board` view alike, exactly as it was stored.

A build at or above that version is trusted to delete: it knows the kind, so an absence is a
decision. Every board kind has a row in `app/data/board_kinds.json` (and a new one bumps the
client's `WORKSPACE_SCHEMA_VERSION` with it) – one file both sides are tested against.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi import HTTPException, status

#: board-anno kind → the workspace schema version that introduced it (app/data/board_kinds.json,
#: checked against src/types.ts · BoardKind by src/lib/boardKinds.test.ts)
BOARD_KIND_SINCE: dict[str, int] = json.loads(
    (Path(__file__).parent / "data" / "board_kinds.json").read_text(encoding="utf-8")
)["since"]


def _sheet_anno(obj: Any) -> tuple[str, dict[str, Any]] | None:
    if not isinstance(obj, dict):
        return None
    sheet = obj.get("sheet")
    if not isinstance(sheet, dict) or not isinstance(sheet.get("planId"), str):
        return None
    anno = sheet.get("anno")
    if not isinstance(anno, dict) or not isinstance(anno.get("kind"), str):
        return None
    return sheet["planId"], anno


def keep_newer_board_kinds(workspace: dict[str, Any], stored: dict[str, Any] | None) -> list[str]:
    """Put back every stored board object whose kind is newer than the saving build. Mutates
    `workspace` (the body about to be stored); returns the ids it put back."""
    sv = workspace.get("schemaVersion")
    version = sv if isinstance(sv, int) and not isinstance(sv, bool) else 1
    newer = {kind for kind, since in BOARD_KIND_SINCE.items() if since > version}
    if not newer or not isinstance(stored, dict):
        return []
    raw_objects = stored.get("objects")
    stored_objects: list[Any] = raw_objects if isinstance(raw_objects, list) else []
    keep = []
    for obj in stored_objects:
        hit = _sheet_anno(obj)
        if hit and hit[1]["kind"] in newer:
            keep.append(obj)
    if not keep:
        return []
    put_back: list[str] = []
    objects = workspace.get("objects")
    if isinstance(objects, list):
        have = {o.get("id") for o in objects if isinstance(o, dict)}
        for obj in keep:
            if obj.get("id") not in have:
                objects.append(obj)
                put_back.append(obj.get("id"))
    board = workspace.get("board")
    if isinstance(board, dict) or not isinstance(objects, list):
        board = board if isinstance(board, dict) else {}
        for obj in keep:
            plan_id, anno = _sheet_anno(obj)  # type: ignore[misc]
            raw_sheet = board.get(plan_id)
            sheet: list[Any] = raw_sheet if isinstance(raw_sheet, list) else []
            if not any(isinstance(a, dict) and a.get("id") == anno.get("id") for a in sheet):
                sheet = [*sheet, anno]
                if obj.get("id") not in put_back:
                    put_back.append(obj.get("id"))
            board[plan_id] = sheet
        workspace["board"] = board
    return put_back


# ── a save from an OLDER build never overwrites a newer build's blob (sweep 30.10.2026 #19) ──
# The kind guard above covers board objects only. Everything else an older build cannot read —
# an entry its load gate skipped, a top-level key its payload never writes — goes missing from
# its full save, and its Trupp or record slice replaces those keys wholesale with what it kept.
# So a save stamped below the stored blob's `schemaVersion` is refused, whole: 409
# `workspace_older_build`, nothing written, nothing merged. The client parks its copy for
# «Einträge sichern», adopts the server's blob and — being older — turns read-only and reloads
# into the newer build (src/lib/api/workspaceSync · parkOlderBuild, src/lib/swUpdate).
# Writers it does NOT guard: the capture page (a fresh read and a pure change on the raw blob, per
# tap — it never skipped anything) and the server's own writers (alarm webhook, demo reset,
# repairs), which run at the server's version.

WORKSPACE_OLDER_BUILD_CODE = "workspace_older_build"

#: What a SLICE save without a version is taken for. Slices carry `schemaVersion` since
#: 30.10.2026; builds before that stamped full blobs with at most 3, so an unversioned slice is
#: at most that old — refused only once the stored blob is newer than 3.
UNVERSIONED_SLICE_VERSION = 3


def schema_version_of(value: object, default: int) -> int:
    """A `schemaVersion` as an int — `default` when absent or not an int (a bool is not one)."""
    return value if isinstance(value, int) and not isinstance(value, bool) else default


#: Every synced key and kind with the version it arrived with, and `on`: the newest version whose data
#: may be written (checked against the client by src/lib/workspaceManifest.test.ts)
MANIFEST: dict[str, Any] = json.loads(
    (Path(__file__).parent / "data" / "workspace_manifest.json").read_text(encoding="utf-8")
)
#: Handed to every client as `dataVersion` (GET /api/config): src/lib/dataVersion · dataOn
DATA_VERSION_ON: int = MANIFEST["on"]


def holds_data(value: object) -> bool:
    """Is this data of its key? A build writes every key it knows, so nothing and an empty list, text or
    object are none. `False` and `0` are: an older build would delete them."""
    return value is not None and value not in ("", [], {})


def newest_data(workspace: dict[str, Any], version: int) -> int:
    """The oldest build that can save this blob without losing something: the newest version among
    the keys that hold data (`holds_data`) and the kinds on the Karte and the sheets. A kind this server
    does not know counts as `version`, the saving build's."""
    since = [MANIFEST["keys"].get(key, 1) for key, value in workspace.items() if holds_data(value)]
    board = workspace.get("board")
    sheets = list(board.values()) if isinstance(board, dict) else []
    for rows, kinds in (
        (workspace.get("entities"), MANIFEST["entityKinds"]),
        (workspace.get("drawings"), MANIFEST["drawKinds"]),
        *((sheet, BOARD_KIND_SINCE) for sheet in sheets),
    ):
        if isinstance(rows, list):
            since += [kinds.get(str(row.get("kind")), version) for row in rows if isinstance(row, dict)]
    return max(since, default=1)


def settle_stamp(workspace: dict[str, Any], stored: dict[str, Any] | None) -> None:
    """A save from a build newer than `DATA_VERSION_ON` is stamped with what its DATA needs, not with
    the build's own number. The web is newer than the phone apps for days or weeks after every
    release: its first save would turn each of them read-only over data that is not there. Never
    below the stored stamp. Mutates `workspace` (the body about to be stored)."""
    version = schema_version_of(workspace.get("schemaVersion"), 1)
    if version > DATA_VERSION_ON:
        have = schema_version_of(stored.get("schemaVersion"), 1) if isinstance(stored, dict) else 1
        workspace["schemaVersion"] = min(version, max(DATA_VERSION_ON, have, newest_data(workspace, version)))


def refuse_older_build(stored: dict[str, Any] | None, version: int) -> None:
    """Raise the 409 when a save stamped `version` would overwrite a blob a NEWER build wrote.
    A blob with no stamp predates versioning (1); an equal or newer save goes through."""
    have = schema_version_of(stored.get("schemaVersion"), 1) if isinstance(stored, dict) else 1
    if version < have:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "code": WORKSPACE_OLDER_BUILD_CODE,
                "message": "Einsatzdaten stammen von einer neueren App-Version – App aktualisieren",
                "stored_version": have,
                "your_version": version,
            },
        )


#: record-slice key → the workspace schema version it arrived with; a key not listed is as old as 1
RECORD_KEY_SINCE: dict[str, int] = json.loads(
    (Path(__file__).parent / "data" / "record_slice_keys.json").read_text(encoding="utf-8")
)["since"]


def record_slice_stamp(sent: dict[str, Any], stored: dict[str, Any]) -> int | None:
    """The `schemaVersion` the blob needs after a record slice, or None to leave the stored stamp as
    it is.

    A slice replaces its own keys and does not speak for the rest of the blob, so it does not
    re-stamp it – except when it brings DATA of a key newer than the stored stamp: a build at the
    stored version would then pass `refuse_older_build` and delete that key with its next full
    save. An empty list is no data (every current build's slice carries one). The stamp is the version
    the key arrived with, never the number the client sent: a wrong one would shut every build out."""
    have = schema_version_of(stored.get("schemaVersion"), 1)
    newest = max((since for key, since in RECORD_KEY_SINCE.items() if holds_data(sent.get(key))), default=1)
    return newest if newest > have else None
