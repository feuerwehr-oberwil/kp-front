"""``station.yaml`` – a station's settings as ONE file that explains itself.

``render`` writes the deployment config as YAML in the chapters of the Verwaltung, with the
schema's descriptions as comments. A setting that stands on its default is a comment line, so the
file shows everything that CAN be set and only what IS set counts. ``parse`` reads it back into a
config document. ``merge`` compares three documents: what the last pull fetched (``base``), what
the file says (``ours``) and what the station holds now (``live``).

The setting names are the schema's own (app/schemas · DeploymentConfigIn). Used by app/station;
nothing here touches the network or the database.
"""

import hashlib
import json
import re
import textwrap
from types import UnionType
from typing import Any, Union, get_args, get_origin
from urllib.parse import urlsplit

import yaml
from pydantic import BaseModel, ValidationError
from pydantic.fields import FieldInfo

from .config_guard import format_validation_errors
from .schemas import DeploymentConfigIn

#: The file's chapters: the names of the pages in the Verwaltung. Every section stands in exactly
#: one (tests/test_station_file), except the ones in ``HIDDEN``.
CHAPTERS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "Station",
        (
            "identity",
            "map",
            "doctrine",
            "alarms",
            "alarmKeywords",
            "fleet",
            "report",
            "journal",
            "access",
            "monitor",
        ),
    ),
    ("Leute", ("roster",)),
    ("Verbindungen", ("sharepoint", "incidentArchive")),
    ("Objekte & Vorlagen", ("referenceLayers", "modules", "mittel", "objectVisits")),
    ("Mannschaft", ("crew",)),
)
#: Written by the app itself, so no line of the file: the hand ticks of the setup list.
HIDDEN = ("setup",)

_LAYER_URL = re.compile(r"^/api/reference/geo:([^/?#]+)$")
_LAYER_FILE = re.compile(r"^layers/(.+)\.geojson$")
_WIDTH = 110


class StationFileError(ValueError):
    """``station.yaml`` cannot be used; the message names every line that is wrong."""


# --- reading ----------------------------------------------------------------------------


class _Loader(yaml.SafeLoader):
    """YAML without the two readings that surprise people: a key written twice is an error (YAML
    keeps the last one in silence), and a date stays the text it was typed as."""

    def construct_mapping(self, node: yaml.MappingNode, deep: bool = False) -> dict[Any, Any]:
        seen: set[Any] = set()
        for key_node, _ in node.value:
            key = self.construct_object(key_node, deep=True)
            if key in seen:
                raise StationFileError(f"line {key_node.start_mark.line + 1}: {key!r} is there twice")
            seen.add(key)
        return super().construct_mapping(node, deep=deep)


_Loader.yaml_implicit_resolvers = {
    first: [(tag, regexp) for tag, regexp in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def parse(text: str) -> dict[str, Any]:
    """The config document a ``station.yaml`` states, normalized. Raises ``StationFileError``.

    A key the schema does not know is an error here, not a warning: the file is written for this
    schema, so it is a typo."""
    try:
        raw = yaml.load(text, Loader=_Loader)  # noqa: S506 – a SafeLoader subclass
    except yaml.YAMLError as e:
        raise StationFileError(f"not valid YAML: {e}") from e
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise StationFileError("the file must hold settings, one `name: value` per line")
    # `alarms:` above nothing but comments reads as null – the section is simply not set
    raw = _without_nulls(raw)
    problems = [f"{path}: unknown setting" for path in _unknown(raw, DeploymentConfigIn)]
    problems += [f"{key}: the app keeps this itself, it is not a setting" for key in HIDDEN if key in raw]
    if isinstance(raw.get("identity"), dict) and raw["identity"].pop("assets", None):
        problems.append("identity.assets: logos are files in branding/, not settings")
    if problems:
        raise StationFileError("\n".join(problems))
    for layer in raw.get("referenceLayers") or []:
        if isinstance(layer, dict) and isinstance(layer.get("geojson"), str):
            layer["geojson"] = _LAYER_FILE.sub(r"/api/reference/geo:\1", layer["geojson"])
    try:
        return comparable(DeploymentConfigIn.model_validate(raw).model_dump(mode="json"))
    except ValidationError as e:
        raise StationFileError("\n".join(format_validation_errors(e))) from e


def layer_files(document: dict[str, Any]) -> set[str]:
    """The ``layers/*.geojson`` files a document's map layers point at."""
    found = (_LAYER_URL.match(layer.get("geojson") or "") for layer in document.get("referenceLayers") or [])
    return {f"layers/{m[1]}.geojson" for m in found if m}


def comparable(document: dict[str, Any]) -> dict[str, Any]:
    """A config document without the parts that are not in the file: response-only fields, the
    hand ticks, the logo addresses. What ``merge`` and ``render`` work on."""
    out = {k: v for k, v in document.items() if k in DeploymentConfigIn.model_fields and k not in HIDDEN}
    if isinstance(out.get("identity"), dict):
        out["identity"] = {k: v for k, v in out["identity"].items() if k != "assets"}
    return out


_MASKED = re.compile(r"^https?://[^/]+/…#[0-9a-f]{8}$")


def mask_webhook(address: str) -> str:
    """``https://host/…#<fingerprint>``: which webhook it is, without the secret most of them carry."""
    if _MASKED.match(address):
        return address
    try:
        parts = urlsplit(address)
        place = f"{parts.scheme or 'https'}://{parts.hostname or 'unreadable'}"
    except ValueError:
        place = "https://unreadable"
    return f"{place}/…#{hashlib.sha256(address.encode()).hexdigest()[:8]}"


def masked(document: dict[str, Any], known: list[str] | None = None) -> dict[str, Any]:
    """The document as a file may hold it. ⚠️ ``station.yaml`` and ``.station/`` are committed.
    With ``known``, an address outside it stays in full: the file is its only copy."""
    hooks = (document.get("alarms") or {}).get("webhooks")
    if not hooks:
        return document
    return {
        **document,
        "alarms": {
            **document["alarms"],
            "webhooks": [h if known is not None and h not in known else mask_webhook(h) for h in hooks],
        },
    }


def same_webhooks(ours: dict[str, Any], *sides: dict[str, Any]) -> dict[str, Any]:
    """``ours`` masked where its webhooks are those of one of the (masked) ``sides``. A folder pulled
    before addresses were masked holds them in full: that is no change."""
    hidden = masked(ours)
    hooks = (hidden.get("alarms") or {}).get("webhooks")
    return hidden if any((side.get("alarms") or {}).get("webhooks") == hooks for side in sides) else ours


def unmasked(document: dict[str, Any], known: list[str]) -> dict[str, Any]:
    """``document`` with the real webhook addresses back, out of ``known``; one written in full stays.
    Raises when a fingerprint belongs to none of them – a folder pushed to another station."""
    hooks = (document.get("alarms") or {}).get("webhooks")
    if not hooks:
        return document
    real = {mask_webhook(address): address for address in known}
    if lost := [h for h in hooks if _MASKED.match(h) and h not in real]:
        raise StationFileError(f"alarms.webhooks: write the whole address of {', '.join(lost)}, this station lacks it")
    return {**document, "alarms": {**document["alarms"], "webhooks": [real.get(h, h) for h in hooks]}}


def _without_nulls(value: Any) -> Any:
    if isinstance(value, dict):
        return {k: _without_nulls(v) for k, v in value.items() if v is not None}
    if isinstance(value, list):
        return [_without_nulls(v) for v in value]
    return value


def _model(annotation: Any) -> type[BaseModel] | None:
    """The config model behind ``X``, ``X | None`` or ``list[X]``, else None."""
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return annotation
    if get_origin(annotation) in (Union, UnionType, list):
        return next((m for m in map(_model, get_args(annotation)) if m), None)
    return None


def _is_list(annotation: Any) -> bool:
    if get_origin(annotation) in (Union, UnionType):
        return any(_is_list(a) for a in get_args(annotation))
    return get_origin(annotation) is list


def _unknown(value: Any, model: type[BaseModel], path: str = "") -> list[str]:
    if isinstance(value, list):
        return [p for i, item in enumerate(value) for p in _unknown(item, model, f"{path}[{i + 1}]")]
    if not isinstance(value, dict):
        return []  # a wrong type is the validation's message
    out: list[str] = []
    for key, sub in value.items():
        here = f"{path}.{key}" if path else str(key)
        field = model.model_fields.get(str(key))
        # the alarm vocabulary is a copy of a shipped file and keeps that file's remarks
        if field is None:
            if not path.startswith("alarmKeywords"):
                out.append(here)
        elif (inner := _model(field.annotation)) is not None:
            out += _unknown(sub, inner, here)
    return out


# --- writing ----------------------------------------------------------------------------


def _yaml(value: Any, *, flow: bool) -> str:
    text = yaml.safe_dump(value, allow_unicode=True, sort_keys=False, default_flow_style=flow, width=100_000)
    return text.removesuffix("\n...\n").rstrip("\n")


def _comment(text: str, indent: str) -> list[str]:
    return [f"{indent}# {line}" for line in textwrap.wrap(text, _WIDTH - len(indent) - 2)]


def _with_comment(line: str, text: str) -> str:
    return f"{line.ljust(38)}  # {text}" if text else line


def _default(field: FieldInfo) -> Any:
    extra = field.json_schema_extra
    if isinstance(extra, dict) and "x-shipped" in extra:
        return extra["x-shipped"]
    value = field.get_default(call_default_factory=True)
    return value.model_dump(mode="json") if isinstance(value, BaseModel) else value


def _render_value(name: str, value: Any, field: FieldInfo, indent: str) -> list[str]:
    """One SET setting: on its own line with the description behind it, or a list below it."""
    about = field.description or ""
    item = _model(field.annotation)
    if isinstance(value, list) and item is not None:
        lines = _comment(about, indent)
        lines += [
            f"{indent}#   {key}: {sub.description}"
            for key, sub in item.model_fields.items()
            if not (sub.description or "").startswith("Retired")
        ]
        lines.append(f"{indent}{name}:")
        for entry in value:
            flow = _yaml(entry, flow=True)
            if len(flow) + len(indent) <= _WIDTH - 4:
                lines.append(f"{indent}  - {flow}")
            else:
                block = _yaml(entry, flow=False).split("\n")
                lines += [f"{indent}  - {block[0]}", *(f"{indent}    {line}" for line in block[1:])]
        return lines
    flow = _yaml(value, flow=True)
    default = _default(field)
    if isinstance(value, bool | int | float | str) and default not in (None, "", []):
        about = f"{about} Default: {_yaml(default, flow=True)}."
    if "\n" not in flow and len(flow) + len(name) + len(indent) <= _WIDTH - 4:
        return [_with_comment(f"{indent}{name}: {flow}", about)]
    block = _yaml(value, flow=False).split("\n")
    return [*_comment(about, indent), f"{indent}{name}:", *(f"{indent}  {line}" for line in block)]


def _render_model(model: type[BaseModel], set_values: dict[str, Any], indent: str) -> list[str]:
    lines: list[str] = []
    for name, field in model.model_fields.items():
        about = field.description or ""
        inner = _model(field.annotation)
        nested = inner is not None and not _is_list(field.annotation)
        if name in set_values and (not nested or name == "alarmKeywords"):
            lines += _render_value(name, set_values[name], field, indent)
        elif about.startswith("Retired") or name == "assets":
            continue
        elif nested and inner is not None and name != "alarmKeywords":
            lines.append(_with_comment(f"{indent}{name}:", about))
            lines += _render_model(inner, set_values.get(name) or {}, indent + "  ")
        else:
            default = _default(field)
            shown = "" if default is None else f" {_yaml(default, flow=True)}"
            lines.append(_with_comment(f"{indent}# {name}:{shown}", about))
    return lines


def render(
    document: dict[str, Any], *, notes: dict[str, list[str]] | None = None, webhooks: list[str] | None = None
) -> str:
    """The ``station.yaml`` of a config document. ``notes`` adds comment lines under a chapter's
    heading (app/station puts the state of the connections there). ``webhooks`` are the addresses the
    station holds: a new one that was not pushed yet is then written in full."""
    stated = DeploymentConfigIn.model_validate(document, context={"stored": True})
    values = masked(comparable(stated.model_dump(mode="json", exclude_defaults=True)), webhooks)
    for layer in values.get("referenceLayers") or []:
        if layer.get("geojson"):
            layer["geojson"] = _LAYER_URL.sub(r"layers/\1.geojson", layer["geojson"])
    lines = [
        "# yaml-language-server: $schema=.station/schema.json",
        "#",
        "# All settings of this station, in the chapters of the Verwaltung.",
        "# A line that starts with # stands on its default. Remove the # to change it.",
        "# `station diff` shows what a push would change, `station push` sends it.",
        "# `station pull` writes this file again: keep your own notes in a README.",
    ]
    for chapter, sections in CHAPTERS:
        lines += ["", "", f"# ── {chapter} ".ljust(80, "─")]
        lines += [f"# {note}".rstrip() for note in (notes or {}).get(chapter, [])]
        for section in sections:
            field = DeploymentConfigIn.model_fields[section]
            inner = _model(field.annotation)
            lines.append("")
            if section == "alarmKeywords" or _is_list(field.annotation) or inner is None:
                if section in values:
                    lines += _render_value(section, values[section], field, "")
                else:
                    empty = " []" if _is_list(field.annotation) else ""
                    lines.append(_with_comment(f"# {section}:{empty}", field.description or ""))
            else:
                lines += _comment(field.description or "", "")
                lines.append(f"{section}:")
                lines += _render_model(inner, values.get(section) or {}, "  ")
    return "\n".join(lines) + "\n"


# --- comparing --------------------------------------------------------------------------


def merge(
    base: dict[str, Any], ours: dict[str, Any], live: dict[str, Any], path: str = ""
) -> tuple[dict[str, Any], list[str]]:
    """``live`` with the changes of the file on top, and the settings BOTH sides changed.

    A list counts as one setting: two people who each added a vehicle are a conflict, because
    nobody can say which order or which twin is meant."""
    out = dict(live)
    conflicts: list[str] = []
    for key in {**live, **ours}:
        was, mine, now = base.get(key), ours.get(key), live.get(key)
        here = f"{path}.{key}" if path else key
        if mine in (was, now):
            continue
        if now == was:
            out[key] = mine
        elif isinstance(mine, dict) and isinstance(now, dict):
            out[key], more = merge(was if isinstance(was, dict) else {}, mine, now, here)
            conflicts += more
        else:
            conflicts.append(here)
    return out, conflicts


def change_list(old: dict[str, Any], new: dict[str, Any], path: str = "") -> list[dict[str, Any]]:
    """What turns ``old`` into ``new``, one entry per setting: ``path`` with ``was``/``now``, or for a
    list the names of what was ``added``, ``removed`` and ``edited`` (all empty = a new order)."""
    out: list[dict[str, Any]] = []
    for key in {**old, **new}:
        a, b = old.get(key), new.get(key)
        here = f"{path}.{key}" if path else key
        if a == b:
            continue
        if isinstance(a, dict) and isinstance(b, dict):
            out += change_list(a, b, here)
        elif isinstance(a, list) and isinstance(b, list):
            out.append({"path": here, **_list_change(a, b)})
        else:
            out.append({"path": here, "was": a, "now": b})
    return out


def changes(old: dict[str, Any], new: dict[str, Any]) -> list[str]:
    """``change_list`` as one readable line per change."""
    out: list[str] = []
    for c in change_list(old, new):
        if "added" not in c:
            out.append(f"{c['path']}: {_short(c['was'])} → {_short(c['now'])}")
            continue
        lines = (
            [f"+ {n}" for n in c["added"]] + [f"− {n}" for n in c["removed"]] + [f"{n} changed" for n in c["edited"]]
        )
        out += [f"{c['path']}: {line}" for line in lines or ["new order"]]
    return out


def _short(value: Any) -> str:
    if value is None:
        return "not set"
    text = json.dumps(value, ensure_ascii=False)
    return text if len(text) <= 70 else text[:67] + "…"


def _entry(item: Any) -> str:
    if isinstance(item, dict):
        name = item.get("label") or item.get("title") or item.get("id") or item.get("key") or item.get("symbol")
        if isinstance(name, dict):  # one name per language
            name = name.get("de") or next(iter(name.values()), None)
        if name:
            return f"«{name}»"
    return f"«{item}»" if isinstance(item, str) else _short(item)


def _list_change(old: list[Any], new: list[Any]) -> dict[str, list[str]]:
    def key(item: Any) -> str:
        own = (item.get("id") or item.get("key")) if isinstance(item, dict) else None
        return str(own) if own else json.dumps(item, sort_keys=True, ensure_ascii=False)

    a, b = {key(i): i for i in old}, {key(i): i for i in new}
    return {
        "added": [_entry(b[k]) for k in b if k not in a],
        "removed": [_entry(a[k]) for k in a if k not in b],
        "edited": [_entry(b[k]) for k in b if k in a and a[k] != b[k]],
    }
