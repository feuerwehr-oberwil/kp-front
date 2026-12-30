"""Which people a reader of a Rapport view link gets: the ones with a record at the Einsatz.

The view link goes outside the station, and the whole crew list is not part of a Rapport. Two
places hold it: ``GET /api/personnel``, and the roster each signature froze inside the workspace
(``reportSignatures[].roster``). Both are cut here, for every answer a view link reads.

A person has a record when the workspace names them by id anywhere – Anwesenheit, a Trupp, a
function in the Rapport, a signature. Read from the whole blob rather than from a list of keys: a
new surface that names somebody then shows the name instead of an unknown id. The Zeitplan is the
exception: it says who was PLANNED, and somebody who never came is not named. The shift itself
stays; the app shows it without a name.

⚠️ What was cut is part of what was SIGNED: the Personal sheet lists the crew with the absent ones,
and the signature is a SHA-256 over it (report/signed_part). The stored signature is never touched.
A reader's app cannot hash rows it does not have, so it asks (``reader_scope``) and the server puts
the absent rows back.
"""

from collections.abc import Iterator
from typing import Any, cast

from .report.signed_part import live_signatures, parse_signed_part, part_hash


def _strings(value: Any) -> Iterator[str]:
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, inner in value.items():
            yield key
            yield from _strings(inner)
    elif isinstance(value, list):
        for inner in value:
            yield from _strings(inner)


def _with_rosters(workspace: dict[str, Any], keep: set[str] | None) -> dict[str, Any]:
    """The workspace with each signature's frozen roster cut to ``keep``, or left out (None)."""
    signatures = workspace.get("reportSignatures")
    if not isinstance(signatures, list):
        return workspace
    cut = []
    for s in signatures:
        if isinstance(s, dict) and "roster" in s:
            rows = s["roster"] if isinstance(s["roster"], list) else []
            rest = {k: v for k, v in s.items() if k != "roster"}
            if keep is not None:
                rest["roster"] = [r for r in rows if isinstance(r, dict) and r.get("id") in keep]
            s = rest
        cut.append(s)
    return {**workspace, "reportSignatures": cut}


def recorded_ids(workspace: dict[str, Any] | None) -> set[str]:
    """Every id the Einsatz's own record names (and every other string in it: compare, don't list).
    A shift alone is no record (module docstring)."""
    if not isinstance(workspace, dict):
        return set()
    return set(_strings({k: v for k, v in _with_rosters(workspace, None).items() if k != "shifts"}))


def for_reader(workspace: dict[str, Any] | None) -> dict[str, Any] | None:
    """The workspace as a view link reads it: whole, but no signature's roster names somebody
    without a record at the Einsatz."""
    if not isinstance(workspace, dict) or not workspace.get("reportSignatures"):
        return workspace
    return _with_rosters(workspace, recorded_ids(workspace))


class ReaderIsBehindError(Exception):
    """The reader's Personal rows are not the ones this record gives: it holds an older copy."""


def signed_roster(workspace: dict[str, Any], is_open: bool, active: list[dict[str, str]]) -> list[dict[str, str]]:
    """The roster the Personal sheet lists (`reportSignature.ts · signedRoster`): on a closed
    Einsatz the one its newest live signature froze, else the active crew."""
    if is_open:
        return active
    live = live_signatures(workspace.get("reportSignatures"))
    # `el` first, as the app reads them: of two signed at the same moment the first one counts
    newest = max((live[r] for r in ("el", "kdt") if r in live), key=lambda s: str(s.get("at") or ""), default={})
    rows = newest.get("roster")
    valid = isinstance(rows, list) and all(
        isinstance(r, dict) and isinstance(r.get("id"), str) and isinstance(r.get("name"), str) for r in rows
    )
    return cast("list[dict[str, str]]", rows) if valid else active


def reader_scope(
    signed_part: str, workspace: dict[str, Any], is_open: bool, active: list[dict[str, str]]
) -> str | None:
    """The SHA-256 of the Rapport a reader shows, with the people it does not have put back –
    but only when a live signature was made for exactly that; else None.

    ``signed_part`` is `reportPdfDirect.ts · signedPartOf` as the reader's app builds it, from the
    cut roster. Only a hash the reader already holds (the signature's own ``scope``) goes back, so
    the answer cannot be used to try out names.
    """
    data = parse_signed_part(signed_part)
    rows = data.get("personal")
    if not isinstance(rows, list):
        raise ReaderIsBehindError
    known = recorded_ids(workspace)
    roster = signed_roster(workspace, is_open, active)
    theirs = [r for r in roster if r["id"] in known]
    mine = rows[: len(theirs)]
    if [r.get("name") if isinstance(r, dict) else None for r in mine] != [r["name"] for r in theirs]:
        raise ReaderIsBehindError
    recorded = iter(mine)
    data["personal"] = [
        *(next(recorded) if r["id"] in known else _absent(r["name"]) for r in roster),
        *rows[len(theirs) :],
    ]
    now = part_hash(data)
    live = live_signatures(workspace.get("reportSignatures"))
    return now if any(s.get("scope") == now for s in live.values()) else None


def _absent(name: str) -> dict[str, Any]:
    """The row the app prints for somebody who was not there (`report.ts · personalForPdf`)."""
    return {"name": name, "erfasst": False, "times": [{"vonDerived": False, "bisDerived": False}]}
