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

from .schema import _ALARM_MAX, HandoverSignatureIn, SignatureIn, SignatureStrokesIn, _nfc

_RULES = json.loads((Path(__file__).parents[1] / "data" / "report_signed_part.json").read_text("utf-8"))
_NOT_SIGNED = frozenset(_RULES["notSigned"])
_META_NOT_SIGNED = frozenset(_RULES["metaNotSigned"])
_HANDOVER_SIGNED = tuple(_RULES["handoverSigned"])

_TZ = ZoneInfo("Europe/Zurich")
_LONE_SURROGATE = re.compile("[\ud800-\udfff]")
_LINE_BREAK = re.compile(r"\r\n|\r|\n")
_BLANK = re.compile("[\\s\ufeff]")
#: what JavaScript's `trim` takes away – Python's `strip` has another list
_JS_BLANK = "\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff" + "".join(map(chr, range(0x2000, 0x200B)))
_URL = re.compile(f"https?://[^{_JS_BLANK}]+")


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
    return part_hash(parse_signed_part(payload))


def parse_signed_part(payload: str) -> dict[str, Any]:
    """The JSON of a request with its numbers as they were spelled – what `part_hash` needs."""
    data = json.loads(payload, parse_int=_Number, parse_float=_Number)
    if not isinstance(data, dict):
        raise ValueError("not a Rapport")
    return data


def part_hash(data: dict[str, Any]) -> str:
    """`signed_part_hash` of an already parsed payload (`parse_signed_part`)."""
    signed = {k: v for k, v in data.items() if k not in _NOT_SIGNED}
    if isinstance(signed.get("meta"), dict):
        signed["meta"] = {k: v for k, v in signed["meta"].items() if k not in _META_NOT_SIGNED}
    return hashlib.sha256(_canonical(signed).encode("utf-8")).hexdigest()


def _message(alarm_text: str) -> str:
    """What a person wrote in the alarm text, without the lines the gateway adds: the same steps as
    the app's (`alarmText.ts · parseAlarmText`). Change the two together."""
    written: list[str] = []
    order = link = ""
    in_plan = link_label = False
    for line in _LINE_BREAK.split(alarm_text):
        t = line.strip(_JS_BLANK)
        if t.startswith("Lage & Pläne:"):
            link, link_label, in_plan = t.removeprefix("Lage & Pläne:").strip(_JS_BLANK), True, False
        elif link_label and not link and _URL.fullmatch(t):
            link = t
        elif in_plan or (not link and t.startswith("Einsatzplan ")):
            in_plan = True
        elif not order and t.startswith("Ausrückeordnung:"):
            order = t.removeprefix("Ausrückeordnung:").strip(_JS_BLANK)
        else:
            written.append(line)
    return "\n".join(written)


def alarm_is_signed(meta: dict[str, Any]) -> bool:
    """Is the printed Alarmmeldung the one of the signed alarm text, nothing changed and nothing left
    out? It is not hashed itself (see `metaNotSigned`). Blanks do not count, the app folds them; a
    long one is cut with «…» (`reportPdfDirect.ts · printedAlarm`). An older app sends none."""
    sent = meta.get("alarmMessage") or ""
    printed, written = _BLANK.sub("", sent), _BLANK.sub("", _message(meta.get("alarmText") or ""))
    cut = len(sent) > _ALARM_MAX - 10 and printed.endswith("…") and written.startswith(printed[:-1])
    return not printed or printed == written or cut


def live_signatures(records: Any) -> dict[str, dict]:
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


def _printed_fields(record: dict) -> dict[str, Any] | None:
    """What the paper shows of a stored signature, the Rapport's or the handover receiver's:
    the name, «Ort, Datum», the moment, the checksum and the strokes."""
    try:
        at = datetime.fromisoformat(str(record.get("at")).replace("Z", "+00:00"))
        at = (at if at.tzinfo else at.replace(tzinfo=UTC)).astimezone(_TZ)
        strokes = SignatureStrokesIn.model_validate(record.get("strokes"))
    except (ValueError, ValidationError):
        return None
    scope = str(record["scope"])
    return {
        "name": str(_nfc(record.get("name") or "")),
        "placeDate": ", ".join(filter(None, [str(_nfc(record.get("place") or "")), f"{at:%d.%m.%Y}"])),
        "at": f"{at:%d.%m.%Y %H:%M}",
        "checksum": " ".join(scope[i : i + 4] for i in range(0, 12, 4)),
        "strokes": strokes,
    }


def _printed(record: dict) -> SignatureIn | None:
    """A stored signature as the paper shows it (`useReportSignatures.ts · printedSignatures`)."""
    fields = _printed_fields(record)
    return SignatureIn(role=record["role"], **fields) if fields else None


def held_signatures(payload: str, sent: list[SignatureIn], stored: Any) -> list[SignatureIn]:
    """The signatures of `sent` this Rapport may carry, read from the Einsatz's own record
    (`stored` = the workspace's `reportSignatures`): the role's live signature, made for exactly this
    signed part. Any other line prints empty."""
    if not sent or not alarm_is_signed(json.loads(payload).get("meta") or {}):
        return []
    now = signed_part_hash(payload)
    live = live_signatures(stored)
    held = [
        live[role] for role in dict.fromkeys(s.role for s in sent) if role in live and live[role].get("scope") == now
    ]
    return [p for r in held if (p := _printed(r))]


# ── the receiver's signature under «Übergabe Einsatzort» (24.12.2026) ────────────────────────
# A record of its own (the workspace's `handoverSignatures`, src/lib/handover.ts): an outsider signs
# it, and it covers the handover alone – the receiver, the phone, the time, the text – not the
# Rapport. The question is the same: was the STORED signature made for exactly this handover?


def handover_hash(payload: str) -> str:
    """The SHA-256 the app gives the handover of this request (`handover.ts · handoverScope`): the
    four values of `meta` as they arrived, from the raw JSON."""
    meta = json.loads(payload, parse_int=_Number, parse_float=_Number).get("meta")
    signed = {k: meta[k] for k in _HANDOVER_SIGNED if k in meta} if isinstance(meta, dict) else {}
    return hashlib.sha256(_canonical(signed).encode("utf-8")).hexdigest()


def held_handover_signature(payload: str, sent: HandoverSignatureIn | None, stored: Any) -> HandoverSignatureIn | None:
    """The receiver's signature this paper may carry, read from the Einsatz's own record (`stored` =
    the workspace's `handoverSignatures`): the newest one that was not voided, made for exactly
    this handover. Else the line prints empty, for a pen."""
    if sent is None:
        return None
    records = [r for r in stored if isinstance(r, dict) and not r.get("voidedAt")] if isinstance(stored, list) else []
    live = max(records, key=_age, default=None)
    if live is None or live.get("scope") != handover_hash(payload):
        return None
    fields = _printed_fields(live)
    return HandoverSignatureIn(**fields) if fields else None
