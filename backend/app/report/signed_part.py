"""Does a signature still hold for the Rapport that is about to print?

The app hashes the signed part of the paper – Haupt-Rapport, Personal, Material – and stores that
SHA-256 with the signature (src/lib/reportSignature.ts, docs/rapport.md · Unterschriften). It sends
only signatures that still match, but the server printed whatever came in: a changed Rapport with
the strokes of an older one. So the server asks the same question again, of the request as it
arrived and the signature as it is STORED: `held_signatures`, called by the one composer every
Rapport goes through (api/report · compose_report_from_payload).
"""

import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from .schema import SignatureIn, SignatureStrokesIn, _nfc

_RULES = json.loads((Path(__file__).parents[1] / "data" / "report_signed_part.json").read_text("utf-8"))
_NOT_SIGNED = frozenset(_RULES["notSigned"])
_META_NOT_SIGNED = frozenset(_RULES["metaNotSigned"])

_TZ = ZoneInfo("Europe/Zurich")
_LONE_SURROGATE = re.compile("[\ud800-\udfff]")
_LINE_BREAK = re.compile(r"\r\n|\r|\n")
_BLANK = re.compile("[\\s\ufeff]")


class _Number(str):
    """A number exactly as the request spelled it: `1.0` and `1` are one float here, two texts there."""


def _text(s: str) -> str:
    # as JSON.stringify writes it: umlauts as they are, half of a broken emoji as `\ud83d`
    return _LONE_SURROGATE.sub(lambda m: f"\\u{ord(m[0]):04x}", json.dumps(s, ensure_ascii=False))


def _canonical(v: Any) -> str:
    """`reportSignature.ts · canonicalJson`: keys sorted at every level, in JavaScript's order."""
    if isinstance(v, _Number):
        return str(v)
    if isinstance(v, str):
        return _text(v)
    if isinstance(v, list):
        return f"[{','.join(map(_canonical, v))}]"
    if isinstance(v, dict):
        keys = sorted(v, key=lambda k: k.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(f"{_text(k)}:{_canonical(v[k])}" for k in keys) + "}"
    return json.dumps(v)  # true, false, null


def signed_part_hash(payload: str) -> str:
    """The SHA-256 the app gives this Rapport (`signatureScope` + `sha256Hex`), from the raw JSON of
    the request – not from the validated model, which drops and rewrites what it does not print."""
    data = json.loads(payload, parse_int=_Number, parse_float=_Number)
    signed = {k: v for k, v in data.items() if k not in _NOT_SIGNED}
    if isinstance(signed.get("meta"), dict):
        signed["meta"] = {k: v for k, v in signed["meta"].items() if k not in _META_NOT_SIGNED}
    return hashlib.sha256(_canonical(signed).encode("utf-8")).hexdigest()


def alarm_is_signed(meta: dict[str, Any]) -> bool:
    """Is the printed Alarmmeldung taken from the signed alarm text? It is not hashed itself (see
    `metaNotSigned`), so somebody could change it alone. The app prints whole lines of that text and
    may cut the last one with «…» (`reportPdfDirect.ts · printedAlarm`). Blanks do not count: the app
    folds them, and JavaScript and Python do not call the same characters blank."""

    def lines(key: str) -> list[str]:
        return [bare for line in _LINE_BREAK.split(meta.get(key) or "") if (bare := _BLANK.sub("", line))]

    signed = lines("alarmText")
    *whole, last = lines("alarmMessage") or [""]
    cut = last.endswith("…") and any(line.startswith(last[:-1]) for line in signed)
    return set(whole) <= set(signed) and (not last or last in signed or cut)


def _live(records: Any) -> dict[str, dict]:
    """The newest signature per role that was not voided (`reportSignature.ts · activeSignatures`)."""
    out: dict[str, dict] = {}
    for r in records if isinstance(records, list) else []:
        if not isinstance(r, dict) or r.get("voidedAt") or not isinstance(r.get("role"), str):
            continue
        cur = out.get(r["role"])
        if cur is None or _age(r) > _age(cur):
            out[r["role"]] = r
    return out


def _age(record: dict) -> tuple[str, str]:
    return str(record.get("at") or ""), str(record.get("id") or "")


def _printed(record: dict) -> SignatureIn | None:
    """A stored signature as the paper shows it (`useReportSignatures.ts · printedSignatures`)."""
    try:
        at = datetime.fromisoformat(str(record.get("at")).replace("Z", "+00:00"))
        at = (at if at.tzinfo else at.replace(tzinfo=UTC)).astimezone(_TZ)
        strokes = SignatureStrokesIn.model_validate(record.get("strokes"))
    except (ValueError, ValidationError):
        return None
    scope = str(record["scope"])
    return SignatureIn(
        role=record["role"],
        name=str(_nfc(record.get("name") or "")),
        placeDate=", ".join(filter(None, [str(_nfc(record.get("place") or "")), f"{at:%d.%m.%Y}"])),
        at=f"{at:%d.%m.%Y %H:%M}",
        checksum=" ".join(scope[i : i + 4] for i in range(0, 12, 4)),
        strokes=strokes,
    )


def held_signatures(payload: str, sent: list[SignatureIn], stored: Any) -> list[SignatureIn]:
    """The signatures of `sent` this Rapport may carry, read from the Einsatz's own record
    (`stored` = the workspace's `reportSignatures`): the role's live signature, made for exactly this
    signed part. Any other line prints empty."""
    if not sent or not alarm_is_signed(json.loads(payload).get("meta") or {}):
        return []
    now = signed_part_hash(payload)
    live = _live(stored)
    held = [
        live[role] for role in dict.fromkeys(s.role for s in sent) if role in live and live[role].get("scope") == now
    ]
    return [p for r in held if (p := _printed(r))]
