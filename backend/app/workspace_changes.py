"""The difference between two states of the workspace blob, and what the last revisions changed.

One edit changes a few hundred bytes of a blob that is ~38 KB gzipped on the busiest Einsatz on
record, and it used to travel whole: up with every save, down to every device that follows
(25.12.2026). With this module both directions can carry the difference instead
(api/incidents · `have` on the read, `PUT …/workspace/changes`). The client half is
src/lib/api/workspaceChanges.ts; both are tested against tests/fixtures/workspace_changes.json.

⚠️ **A difference is only another spelling of the same blob, and it is never trusted.** It
travels with `check_of` the WHOLE blob it must lead to. The side that rebuilds the blob compares,
and on any doubt the whole copy travels, exactly as before (docs/sync-and-offline.md · «The
difference instead of the blob»). So nothing here has to be right for the record to be right:
a wrong or missing row in this memory costs bytes, never an entry.

The steps of a difference, applied in order (`path` = object keys, or the `id` of a row):

  ["=", path, value]        this key or row is now `value` (`[]` = the whole blob)
  ["-", path]               this key or row is gone
  ["+", path, index, row]   a new row, at this place of the list
"""

import json
import logging
import re
import uuid
import zlib
from collections import OrderedDict
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from .transaction_hooks import after_commit

logger = logging.getLogger(__name__)

Step = list[Any]

#: The most steps one save may carry (schemas · WorkspaceChangesPut). Each step copies the list it
#: changes, under the row lock: 10 000 of them held it for 6 s. A device with more to say sends the
#: whole blob (lib/api/workspaceChanges · MAX_STEPS, the same number).
MAX_STEPS = 300


def _rows_by_id(value: list[Any]) -> dict[str, Any] | None:
    """The rows of a list by their `id`; None when the list is not one of rows with ids of their own."""
    rows: dict[str, Any] = {}
    for row in value:
        rid = row.get("id") if isinstance(row, dict) else None
        if not isinstance(rid, str) or rid in rows:
            return None
        rows[rid] = row
    return rows


def diff(before: Any, after: Any) -> list[Step]:
    """The steps that turn `before` into `after`."""
    steps: list[Step] = []
    _diff(before, after, [], steps)
    return steps


def _same(a: Any, b: Any) -> bool:
    """Equal as JSON. ⚠️ Not `==`: to Python `True` is `1`, and a change from one to the other is one."""
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(_same(value, b[key]) for key, value in a.items())
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(map(_same, a, b))
    return a == b and isinstance(a, bool) == isinstance(b, bool)


def _diff(before: Any, after: Any, path: list[str], steps: list[Step]) -> None:
    if before is after:  # a slice save keeps the stored rest of the blob
        return
    if isinstance(before, dict) and isinstance(after, dict):
        steps.extend(["-", [*path, key]] for key in before if key not in after)
        for key, value in after.items():
            if key in before:
                _diff(before[key], value, [*path, key], steps)
            else:
                steps.append(["=", [*path, key], value])
        return
    if isinstance(before, list) and isinstance(after, list):
        old, new = _rows_by_id(before), _rows_by_id(after)
        # a list whose rows only came, went or changed. Rows that changed places: the whole list.
        if old is not None and new is not None and [i for i in old if i in new] == [i for i in new if i in old]:
            steps.extend(["-", [*path, rid]] for rid in old if rid not in new)
            for index, (rid, row) in enumerate(new.items()):
                if rid in old:
                    _diff(old[rid], row, [*path, rid], steps)
                else:
                    steps.append(["+", path, index, row])
            return
    if not _same(before, after):
        steps.append(["=", path, after])


def _key_order(key: str) -> tuple[int, bytes]:
    raw = key.encode("utf-8", "surrogatepass")
    return len(raw), raw


def _as_stored(value: Any) -> Any:
    """`value` with the keys of every object in the order JSONB keeps them: shorter first, then bytewise."""
    if isinstance(value, dict):
        return {key: _as_stored(value[key]) for key in sorted(value, key=_key_order)}
    if isinstance(value, list):
        return [_as_stored(item) for item in value]
    return value


def apply(before: Any, steps: list[Step]) -> Any:
    """`before` with the steps applied, its keys in JSONB's order when `before`'s are. A new value:
    `before` is not touched, and shares its unchanged parts. ValueError on a step that does not fit."""
    try:
        for step in steps:
            op, path = step[0], step[1]
            if not isinstance(path, list) or not all(isinstance(part, str) for part in path):
                raise ValueError("path")
            if op == "=" and len(step) == 3:
                before = _as_stored(step[2]) if not path else _at(before, path, op, step[2])
            elif (op == "-" and len(step) == 2 and path) or (op == "+" and len(step) == 4):
                before = _at(before, path, op, step[2:])
            else:
                raise ValueError("step")
    except (LookupError, TypeError, RecursionError) as exc:
        raise ValueError("the changes do not fit the stored workspace") from exc
    return before


def _at(node: Any, path: list[str], op: str, arg: Any) -> Any:
    if op == "+" and not path:
        index, row = arg
        if not isinstance(node, list) or type(index) is not int or not 0 <= index <= len(node):
            raise ValueError("place")
        return [*node[:index], _as_stored(row), *node[index:]]
    head, rest = path[0], path[1:]
    if isinstance(node, dict):
        if not rest and op == "-":
            if head not in node:
                raise ValueError("key")
            return {key: value for key, value in node.items() if key != head}
        if not rest and op == "=":
            fresh = head not in node
            node = {**node, head: _as_stored(arg)}
            return {key: node[key] for key in sorted(node, key=_key_order)} if fresh else node
        return {**node, head: _at(node[head], rest, op, arg)}
    if isinstance(node, list):
        index = _position(node, head)
        if not rest and op == "-":
            return [*node[:index], *node[index + 1 :]]
        row = _as_stored(arg) if not rest and op == "=" else _at(node[index], rest, op, arg)
        return [*node[:index], row, *node[index + 1 :]]
    raise ValueError("path")


def _position(rows: list[Any], rid: str) -> int:
    found = [i for i, row in enumerate(rows) if isinstance(row, dict) and row.get("id") == rid]
    if len(found) != 1:
        raise ValueError("row")
    return found[0]


#: Python writes a whole float as `7.0` or `1e+16`. Text that only looks like one (inside a string)
#: costs the slower way below, nothing else.
_MAYBE_WHOLE_FLOAT = re.compile(r"\d\.0(?!\d)|\de\+")


def _as_browser_numbers(value: Any) -> Any:
    """`value` with every number as a browser has it: a whole one has no fraction. JSONB keeps the
    scale of a number (`7.0`); a browser that read it saves `7`. From 1e21 up both write `1e+21`."""
    if isinstance(value, dict):
        return {key: _as_browser_numbers(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_as_browser_numbers(item) for item in value]
    return int(value) if isinstance(value, float) and value.is_integer() and abs(value) < 1e21 else value


def text_of(value: Any) -> str:
    """The blob as text: keys in the order the value has them (a stored blob: JSONB's), numbers as
    a browser writes them (`storedText`)."""
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if _MAYBE_WHOLE_FLOAT.search(text):
        text = json.dumps(_as_browser_numbers(value), ensure_ascii=False, separators=(",", ":"))
    return text


def check_of(text: str) -> str:
    """What both sides compare: CRC-32 and length of the whole blob's text (`text_of`). Not a
    guard against an attacker – who may write the blob anyway – but against two different states."""
    raw = text.encode("utf-8", "surrogatepass")
    return f"{zlib.crc32(raw):08x}-{len(raw)}"


def rebuild(stored: Any, steps: list[Step], check: str) -> dict[str, Any] | None:
    """The blob a device saved as steps on the `stored` one, or None when the steps do not lead to
    the blob whose `check` it sent. A value of its own: it shares nothing with `stored`."""
    try:
        text = text_of(apply(stored, steps))
        blob = json.loads(text) if check_of(text) == check else None
    except (ValueError, RecursionError):
        return None
    return blob if isinstance(blob, dict) else None


# --- What the last revisions changed ------------------------------------------------------------
#
# In-process, like live_wait's record of who wrote a revision, and for the same reason harmless
# when it is not there: after a restart, on another worker, or for a revision made by a path that
# does not record (the admin import, the demo reset) the follower gets the whole blob.

#: The newest revisions kept per Einsatz, and how much text of changes one answer may hold. A
#: device further behind than that is better served by the blob.
_REVS_KEPT = 32
_MAX_CHARS = 64_000
_INCIDENTS_KEPT = 8
_changes: OrderedDict[uuid.UUID, dict[int, str]] = OrderedDict()


def _record(incident_id: uuid.UUID, rev: int, steps: str) -> None:
    revs = _changes.setdefault(incident_id, {})
    _changes.move_to_end(incident_id)
    revs[rev] = steps
    while len(revs) > _REVS_KEPT:
        del revs[min(revs)]
    while len(_changes) > _INCIDENTS_KEPT:
        _changes.popitem(last=False)


def record_after_commit(db: AsyncSession, incident_id: uuid.UUID, rev: int, before: Any, after: Any) -> None:
    """Note what revision `rev` changed, once this session commits. Queue it BEFORE the wake
    (`live_wait.notify_after_commit`), so a woken follower finds it."""
    try:
        steps = text_of(diff(before, after))
    except (RecursionError, ValueError):  # an absurdly deep blob: the followers get it whole
        logger.warning("no changes recorded for revision %s of %s", rev, incident_id)
        return
    if len(steps) <= _MAX_CHARS:
        after_commit(db, lambda: _record(incident_id, rev, steps))


def changes_between(incident_id: uuid.UUID, have: int, rev: int) -> list[list[Step]] | None:
    """What the revisions after `have` up to `rev` changed, one list of steps each – `[]` when `have`
    IS `rev`. None when one of them is not on record, or together they are not small."""
    if have < 0 or have > rev or rev - have > _REVS_KEPT:
        return None
    revs = _changes.get(incident_id, {})
    steps = [revs.get(r) for r in range(have + 1, rev + 1)]
    known = [s for s in steps if s is not None]
    if len(known) < len(steps) or sum(map(len, known)) > _MAX_CHARS:
        return None
    return [json.loads(s) for s in known]
