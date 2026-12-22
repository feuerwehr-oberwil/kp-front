"""Reset the DEMO deployment's mutable state.

Wipes all incident data (deleting ``incidents`` cascades to people/notes/media/events/
snapshots/vehicle_samples) and the roster, upserts the two fixed demo accounts with known
PINs, and re-seeds the prepared demo scene: one **pre-filled running incident** (a Zimmerbrand
at Schloss Musterdorf, already worked — tactical symbols + hose lines on the map, three
Atemschutz Trupps and a Verkehrsdienst, logged Mittel, crew marked present, a part-worked
checklist and a planned Brandwache) plus one closed Einsatz, so the demo shows both a live
command picture and a finished record. No pending alarm (decision 2026-07-20, see ``reset``).
Reference config/geodata/objects are reloaded separately by the CLIs — see
``scripts/demo-reset.sh``.

    DATABASE_URL=<demo db> uv run python -m app.demo_reset

DEMO ONLY. ``reset()`` itself refuses to run unless KP_DEMO_RESET=1 is set, so it can never be
pointed at a real station's database by accident — including from the in-process scheduler,
which imports and awaits it directly and therefore used to bypass the check entirely.
"""

import asyncio
import json
import logging
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select

from . import storage
from .auth.router import revoke_sessions
from .auth.security import hash_pin
from .database import async_session_maker
from .deployment_config import config_row
from .models import (
    DiveraEmergency,
    Incident,
    JournalEntry,
    Media,
    ObjectSite,
    ObjectVisit,
    ObjectVisitAttachment,
    Personnel,
    PlanAlignment,
    PlanAlignmentEvent,
    PlanPageFloor,
    PlanRevision,
    ReferenceDataset,
    User,
    VisitList,
    VisitProgramme,
    WorkspaceSnapshot,
)
from .personnel import format_name
from .plans import lock_object_plans, lock_plan_maintenance

logger = logging.getLogger(__name__)

# The static map/plan scene (tactical symbols, hose lines, building floor stack).
# backend/app/demo_reset.py → parents[2] is the repo root; the file is checked in and also the
# source for local `just demo-load`, so both paths render the same command picture.
SCENE_PATH = Path(__file__).resolve().parents[2] / "examples" / "demo-data" / "incident.workspace.json"
ZURICH = ZoneInfo("Europe/Zurich")

# The STATION plan calibration (deployment_config.plan_scales_json, see api/plan_scales.py), so
# Messen works on the demo's plans without anyone calibrating first. It is station-level rather
# than a `planScale` in the scene file on purpose: a per-incident calibration overrides the
# station one, so seeding it there would leave every OTHER incident uncalibrated — and this is
# exactly the "a plan measures out of the box" case the station layer exists for.
# Not written by `admin_config load`, which only touches config_json, so the reset script's
# step 2 cannot wipe what step 1 writes here.
#: Schloss Musterdorf's id in examples/demo-data/objects.manifest.json – the reset re-pushes the
#: objects with their manifest ids, so a station document keyed by it survives every reset.
DEMO_SCHLOSS_OBJECT_ID = "d0000000-0000-5000-8000-00000000b077"

DEMO_PLAN_SCALES = {
    "default": None,
    "byPlan": {
        # Modul 1 (Übersicht), calibrated against a 100 m reference on the sheet.
        "modul1": {"mPerU": 743.9113870340418, "refM": 100, "ar": 0.7070980398566116},
        # No entry for the Gebäude floor-stack: its scale derives from the building's `geo`
        # in the workspace fixture (same 14.97 m/u this entry used to pin by hand). A seeded
        # calibration here would sit as a decoy under the derived one — that decoy is exactly
        # how the demo once showed «Ref. 10 m» instead of «Ref. auto».
    },
    # The Schloss's Modul 1 sheet, georeferenced: the Karte's symbols stand on the plan too, and
    # what is drawn on the plan shows on the Karte – «ein Objekt, auf beiden Flächen». Keyed by
    # the object's sheet (useObjectPlans · objectPlanGeorefKey); the demo Einsatz's plan binding
    # takes it over when it first opens the sheet (incidentPlanBindings · inheritPlanBinding).
    # The four pairs are the moat's corners, read off the rendered sheet and off the demo map
    # (19.11.2026): north-up within 0.2°, corners within 1 m, scale within 2 % of the printed
    # 1:2500. They are landmarks an operator could have tapped, hence `gesetzt`.
    "georefByPlan": {
        f"object:{DEMO_SCHLOSS_OBJECT_ID}:plan:modul1": {
            "pairs": [
                {
                    "plan": {"x": 0.482675, "y": 0.406838},
                    "lngLat": {"lng": 7.56997472, "lat": 47.52416195},
                    "kind": "gesetzt",
                },
                {
                    "plan": {"x": 0.614827, "y": 0.45641},
                    "lngLat": {"lng": 7.57091571, "lat": 47.52382174},
                    "kind": "gesetzt",
                },
                {
                    "plan": {"x": 0.565673, "y": 0.538462},
                    "lngLat": {"lng": 7.57056184, "lat": 47.52326357},
                    "kind": "gesetzt",
                },
                {
                    "plan": {"x": 0.434327, "y": 0.499715},
                    "lngLat": {"lng": 7.56962618, "lat": 47.52352999},
                    "kind": "gesetzt",
                },
            ],
        },
    },
}

# The fixed demo accounts. Both PINs are shown on the demo login screen (identity.demoNote).
DEMO_USERS = [
    {"username": "fu", "display_name": "Führungsunterstützung", "role": "editor", "color": "#c0392b", "pin": "000000"},
    {"username": "demo-viewer", "display_name": "Betrachter", "role": "viewer", "color": "#2c7a5b", "pin": "000000"},
]

# The pre-filled running incident: a Zimmerbrand at Schloss Musterdorf. Its coordinates match
# the Schloss Einsatzobjekt, so the object's Module plans attach automatically at view time.
DEMO_INCIDENT = {
    "title": "Zimmerbrand",
    "type": "Brand",
    "text": "Gemeldeter Zimmerbrand im 2. OG, Rauch sichtbar. Menschenrettung läuft.",
    "address": "Schlossgasse 9, 9999 Musterdorf",
    "lat": 47.52371857249871,
    "lng": 7.570345444795164,
    "divera_id": 990000,
    "divera_number": "2026-DEMO-000",
}

# A SECOND, already-closed Einsatz. The demo had exactly one incident, so three surfaces had
# nothing to show: the Verlauf across incidents, the archive, and «Einsatz wechseln». A closed one
# also demonstrates the state the running one cannot — a rapport that is done.
#
# Deliberately SMALL and archived: archived Einsätze do not surface on the landing card (they live
# one tap below, in the Verlauf), so it exercises those surfaces without competing with the
# Zimmerbrand for the visitor's first glance. A BMA-Fehlalarm is the right shape for it — the most
# common turnout there is, over in twenty minutes, and the one every Wehr recognises.
DEMO_CLOSED_INCIDENT = {
    "title": "Brandmeldeanlage",
    "type": "BMA",
    "text": "Auslösung Brandmeldeanlage Gewerbestrasse 4, Melder 12 (Technikraum).",
    "address": "Gewerbestrasse 4, 9999 Musterdorf",
    # A real building on the demo's own map, so the Umrisse sheet and the Gebäude stack have
    # something to show for this Einsatz too — not an empty patch of ground.
    "lat": 47.5165459755087,
    "lng": 7.56193049830498,
    "divera_id": 990002,
    "divera_number": "2026-DEMO-001",
}

#: How long ago the closed Einsatz ran, and how long it lasted. Yesterday, so it is unambiguously
#: a different day from the running one — that is what makes the Verlauf's day separators and the
#: Rapport's date columns show what they are for.
DEMO_CLOSED_AGO_H = 26
DEMO_CLOSED_DURATION_MIN = 22

# How long the incident has been running when the demo is viewed (drives the Einsatz clock).
# Its own constant rather than a DEMO_INCIDENT key: it is the only numeric field consumed as a
# number, and inside the mixed-value dict its type is just `object`.
#
# ⚠️ It has to be OLDER than every stamp seeded below, or the demo contradicts itself: at 14 the
# first Trupp entered the building in the same minute the pager went off, and the Rapport's own
# plausibility check flags exactly that. 34 leaves an honest run-up — alarm, turnout, arrival,
# then the entries at −14 and −8. The Anwesenheit starts exactly HERE (see build_demo_workspace):
# «ab Einsatzbeginn» is the button the operator presses, so nobody's clock may start before it.
DEMO_ELAPSED_MIN = 34

# Dummy roster so Anwesenheit / Atemschutz person-assignment have people to work with. Sized like
# a real village Feuerwehr (not a dozen): the Anwesenheit list, the person pickers and the
# Personalblatt only look like the real thing when picking a name means scrolling past the ones
# who stayed home. Order is the roster order; who is actually on scene is DEMO_PRESENT below.
#
# ⚠️ Each entry carries a DIENSTGRAD (the third field), keyed to `roster.ranks` in
# examples/demo-data/config.json. Without it every demo person was rankless, which quietly
# switched off three things a visitor would otherwise see working: the Grad badge on every picker
# row, the seniority sort those pickers use, and the «nur Offiziere» filter — which hides itself
# when no option would match, so on the demo it simply never appeared. The shape is a militia
# village Wehr's: a handful of Offiziere, a couple of Wachtmeister, a Gruppenführer per Gruppe,
# and AdF as the large remainder.
DEMO_PEOPLE = [
    ("Hans", "Müller", "gruppenfuehrer"),
    ("Anna", "Meier", "feuerwehrmann"),
    ("Peter", "Schmid", "gruppenfuehrer"),
    ("Laura", "Keller", "feuerwehrmann"),
    ("Marco", "Weber", "gruppenfuehrer"),
    ("Sarah", "Huber", "feuerwehrmann"),
    ("Thomas", "Brunner", "offizier"),
    ("Nina", "Frei", "feuerwehrmann"),
    ("Michael", "Baumann", "feuerwehrmann"),
    ("Céline", "Widmer", "offizier"),
    ("Stefan", "Graf", "wachtmeister"),
    ("Petra", "Roth", "feuerwehrmann"),
    ("Daniel", "Wyss", "gruppenfuehrer"),
    ("Sandra", "Lüthi", "feuerwehrmann"),
    ("Reto", "Bachmann", "wachtmeister"),
    ("Fabienne", "Steiner", "feuerwehrmann"),
    ("Martin", "Zbinden", "feuerwehrmann"),
    ("Simon", "Hofer", "offizier"),
    ("Andrea", "Kunz", "feuerwehrmann"),
    ("Lukas", "Bieri", "feuerwehrmann"),
    ("Jonas", "Rüegg", "gruppenfuehrer"),
    ("Melanie", "Schneider", "feuerwehrmann"),
    ("Patrick", "Amrein", "feuerwehrmann"),
    ("Corinne", "Studer", "wachtmeister"),
    ("Beat", "Lehmann", "offizier"),
    ("Tobias", "Vogel", "feuerwehrmann"),
    ("Silvia", "Marti", "feuerwehrmann"),
    ("Roger", "Egger", "gruppenfuehrer"),
]


def demo_display_name(first: str, last: str) -> str:
    """The seeded display name for one ``DEMO_PEOPLE`` entry — the shipped default order.

    Every demo name goes through here (roster rows, Trupp members, the Anwesenheit snapshots),
    because those three are read next to each other on one screen: a demo that seeded «Müller
    Hans» into the roster and «Hans Müller» onto the Trupp card looks like a sync bug."""
    return format_name("", first, last) or f"{last} {first}"


#: Who the demo's own entries are by — the `fu` account's display name (DEMO_USERS), as the app
#: stamps it on a Mittel line or a checklist tick.
DEMO_FU_NAME = "Führungsunterstützung"

#: The demo «Aufgaben FU» checklist and which of its items are ticked, item id → minutes before
#: now. The ids and the milestone texts below are pinned to the template file by a test
#: (tests/test_demo_reset.py), since the two live in different places.
DEMO_CHECKLIST_ID = "musterdorf-fu"
DEMO_CHECKLIST_TICKS = {
    "anfahrt-1": 31,
    "anfahrt-2": 30,
    "anfahrt-3": 30,
    "vor-ort-1": 22,
    "vor-ort-2": 21,
    "vor-ort-4": 16,
}

# A pre-filled Verlauf (journal) so the demo lands with a worked incident's log instead of the
# empty "Noch keine Ereignisse erfasst" state. Each is (minutes-before-now, text, extras); seeded
# as human TimelineEvents oldest-first by ``demo_journal_rows``.
#
# ⚠️ It tells the SAME story as the rest of the seed, minute for minute: the alarm at
# DEMO_ELAPSED_MIN, the TLF vor Ort at −25 (reportMeta.fahrzeuge), Trupp 1 (Müller, `loeschen`)
# in at −14, Trupp 2 (Schmid, `retten`) at −8 and the Verkehrsdienst (Bachmann, a Trupp ohne
# Atemschutz) at −7. It was written for a 14-minute window and kept when the window grew to 34,
# so for two months the Verlauf had the TLF arriving eleven minutes before the Zeiten grid did,
# and each Trupp doing the other one's job.
#
# The extras give the Verlauf the variety a worked Einsatz has, so its Art discs and the filter
# have more than one word to show (src/types.ts · TimelineEvent, lib/report · journalArea):
#   - "type": the entry's Art (`auftrag` / `sofort`; plain rows are `info` and carry no tag).
#     Written into the text as well, the way the composer does (lib/journalEntry ·
#     composeJournalText) — the text is the record.
#   - "pendenz": the row IS an open item (`reminder.op: created`, no due time).
#   - "done": a later row ticking that item off, worded like lib/useReminders · completeReminder.
#   - "milestone": the ☑ row a ticked checklist milestone writes (lib/useChecklistActions).
DEMO_JOURNAL: list[tuple[int, str, dict[str, str]]] = [
    (DEMO_ELAPSED_MIN, "Alarmierung Zimmerbrand Schlossgasse 9, Ausrücken TLF und ADF.", {}),
    (25, "Eintreffen TLF. Rauch aus Fenster 2. OG, eine Person vermisst.", {}),
    (24, "Treppenhaus geräumt, Bewohner EG und 1. OG ins Freie geführt.", {"type": "sofort"}),
    (23, "Sanität über ELZ aufbieten, 1 Person vermisst.", {"pendenz": "demo-pnd-1"}),
    (22, "Absprache mit Einsatzleitung", {"milestone": "vor-ort-1"}),
    (21, "Standort Führungsunterstützung bestimmen", {"milestone": "vor-ort-2"}),
    (18, "Wasserversorgung ab Hydrant Schlossgasse sichergestellt.", {}),
    (14, "Trupp 1 (Müller) zur Brandbekämpfung 2. OG eingesetzt.", {"type": "auftrag"}),
    (8, "Trupp 2 (Schmid) zur Personenrettung 2. OG Nord eingesetzt.", {"type": "auftrag"}),
    (7, "Verkehrsdienst (Bachmann): Schlossgasse sperren, Zufahrt für Sanität freihalten.", {"type": "auftrag"}),
    (6, "Sanität über ELZ aufbieten, 1 Person vermisst.", {"done": "demo-pnd-1"}),
    (5, "1 Person gerettet und an Sanität übergeben.", {}),
    (3, "Eigentümer und Gebäudeversicherung informieren.", {"type": "auftrag", "pendenz": "demo-pnd-2"}),
    (2, "Brand unter Kontrolle, Nachlöscharbeiten laufen.", {}),
]

# The app's own words for what DEMO_JOURNAL's extras write (src/config/copy/de/journal.ts ·
# entryTypes, pendenzDoneLog), repeated rather than shared for the reason `_scene_roles` gives:
# the demo dataset is German-only.
_ENTRY_TYPE_TAG = {"auftrag": "Auftrag", "sofort": "Sofortmassnahme"}
_PENDENZ_DONE = "Pendenz erledigt: {text}"


def demo_journal_rows(now: datetime) -> list[dict]:
    """The running Einsatz's Verlauf rows (``row_json``), oldest first, from DEMO_JOURNAL. Pure."""
    rows: list[dict] = []
    for i, (mins_ago, text, extra) in enumerate(DEMO_JOURNAL, start=1):
        row: dict = {"id": f"demo-journal-{i}", "t": "", "at": _iso(now - timedelta(minutes=mins_ago))}
        if "milestone" in extra:
            row |= {"icon": "check", "text": f"☑ {text}", "kind": "journal"}
        elif "done" in extra:
            row |= {
                "icon": "check",
                "text": _PENDENZ_DONE.format(text=text),
                "kind": "reminder",
                "reminder": {"op": "done", "id": extra["done"]},
            }
        else:
            kind = extra.get("type")
            row |= {"icon": "type", "text": f"{_ENTRY_TYPE_TAG[kind]} · {text}" if kind else text, "kind": "journal"}
            if kind:
                row["entryType"] = kind
            if "pendenz" in extra:
                # the BARE text rides along (types · reminder.text): the Pendenzen list and the
                # erledigt row print their own context and would otherwise stutter the tag
                row["reminder"] = {"op": "created", "id": extra["pendenz"], "text": text}
        rows.append(row | {"surface": "map"})
    return rows


#: The closed Einsatz's Verlauf — (minutes AFTER its own start, text). Short on purpose: what it
#: demonstrates is a finished record, not a second worked incident.
DEMO_CLOSED_JOURNAL = [
    (0, "Alarmierung Brandmeldeanlage Gewerbestrasse 4, Melder 12."),
    (6, "Eintreffen. Keine Rauchentwicklung sichtbar, Kontakt mit Hauswart."),
    (11, "Technikraum kontrolliert: Wasserdampf aus defektem Ventil, kein Brand."),
    (18, "Anlage zurückgestellt, Melder 12 überbrückt. Übergabe an Liegenschaftsverwaltung."),
    (22, "Rückzug, Einsatz beendet."),
]

#: The closed Einsatz's «Lehren» (reportMeta.lehren) — what the debrief took away from it.
DEMO_CLOSED_LEHREN = (
    "Melder 12 im Technikraum spricht auf Wasserdampf an: Betreiber soll einen Wärmemelder prüfen "
    "lassen. Schlüsseldepot und Laufkarte waren aktuell, Zugang ohne Verzögerung."
)

# Who is physically present (Anwesenheit) — the nine Trupp members, the Einsatzleiter, and the
# crew around them (Maschinist, Wasserversorgung, Verkehrsdienst, Reserve). Deliberately a SUBSET
# of the roster: the demo has to show the "who came?" question, not a fire brigade at 100 %.
#: Who leads this demo incident — named on the Rapport and on the Anwesenheit list, so the
#: «Einsatzleiter» symbol on the Lage belongs to somebody.
DEMO_EINSATZLEITER = demo_display_name("Céline", "Widmer")

#: Kept as (Vorname, Nachname) pairs and joined through ``demo_display_name`` — these have to
#: match the seeded roster's display names exactly to resolve to a Person row, so they must not
#: be spelled out independently of the name order.
DEMO_PRESENT = {
    demo_display_name(first, last)
    for first, last in [
        ("Hans", "Müller"),
        ("Anna", "Meier"),
        ("Thomas", "Brunner"),  # Trupp 1
        ("Peter", "Schmid"),
        ("Laura", "Keller"),
        ("Nina", "Frei"),  # Trupp 2
        ("Marco", "Weber"),
        ("Sarah", "Huber"),
        ("Michael", "Baumann"),  # Trupp 3
        ("Céline", "Widmer"),  # Einsatzleiterin
        ("Stefan", "Graf"),  # Maschinist TLF
        ("Petra", "Roth"),
        ("Daniel", "Wyss"),  # Wasserversorgung
        ("Sandra", "Lüthi"),
        ("Reto", "Bachmann"),  # Verkehrsdienst
        ("Fabienne", "Steiner"),
        ("Martin", "Zbinden"),  # Reserve / Bereitstellung
        # A real Zimmerbrand pulls more of the Wehr than the people with a job on the board: the
        # Bereitstellung, the second Ablösung, the ones who came and are waiting. Without them the
        # Anwesenheit read as a half-empty list beside a fully worked incident.
        ("Simon", "Hofer"),
        ("Andrea", "Kunz"),
        ("Lukas", "Bieri"),
        ("Jonas", "Rüegg"),
        ("Melanie", "Schneider"),
        ("Patrick", "Amrein"),
    ]
}


def _iso(dt: datetime) -> str:
    return dt.astimezone(UTC).isoformat().replace("+00:00", "Z")


#: The symbol that names who is leading, and the field on it that carries the name — mirrors
#: `appConfig.symbols.einsatzleiterName` / `rosterFields` on the frontend.
_EL_SYMBOL = "VKF Einsatzleiter"


def _scene_roles(scene: dict, present: list[tuple[str, str]]) -> dict[str, str]:
    """person_id → Anwesenheits-Bemerkung, read off the symbols placed in the scene.

    The German wording is the app's (`src/config/copy/de/anwesenheit.ts` · anwesenheit.role*), repeated here
    rather than shared: the demo dataset is German-only, and a seed that quietly diverges from
    what the app writes would teach the wrong thing. Only people who are actually present get a
    remark — a symbol naming somebody who is not on the list is a contradiction the demo should
    not seed, and one nobody would spot in a JSON file.
    """
    by_name = {name: pid for pid, name in present}
    roles: dict[str, str] = {}
    for e in scene.get("entities") or []:
        fields = e.get("fields") or {}
        for key, value in fields.items():
            pid = by_name.get((value or "").strip())
            if not pid:
                continue
            if key == "Fahrer":
                roles[pid] = f"Fahrer {e.get('label') or ''}".strip()
            elif e.get("symbol") == _EL_SYMBOL and key == "Name":
                roles[pid] = "Einsatzleiter"
            elif e.get("symbol") == _EL_SYMBOL and key == "Stv.":
                roles[pid] = "Stv. Einsatzleiter"
    return roles


#: The Tafel's pages in the scene file (board['tafel']: the FKS «Erste Führung» and a «Rapport»)
#: carry CLOCK TIMES — when each page was added, and every «Wann» an EL writes beside a
#: Massnahme, a Mittel or a Verbindung. The scene stores them frozen (at 17:49, like the floor
#: chip's 17:35), and `_retime_tafel` re-stamps them on every reset: page / row id → minutes
#: before now. They follow the same story as DEMO_JOURNAL and the Zeiten grid — TLF vor Ort −25,
#: Wasserversorgung −18, Trupp Müller −14, Trupp Schmid −8, Patient übergeben −5, Nachlöschen −2.
#: A row with a Wann that is missing here keeps its frozen time; test_demo_tafel guards that.
DEMO_TAFEL_MINUTES: dict[str, int] = {
    "fm-demo-ef": 24,
    "fm-demo-rapport": 3,
    # Massnahmen
    "fr-demo-massn-1": 18,
    "fr-demo-massn-2": 14,
    "fr-demo-massn-3": 12,
    "fr-demo-massn-4": 12,
    "fr-demo-massn-5": 11,
    "fr-demo-massn-6": 8,
    "fr-demo-massn-7": 5,
    "fr-demo-massn-8": 4,
    "fr-demo-massn-9": 2,
    # Mittel (the MTF row has no Wann: it has not reported vor Ort, as in the Zeiten grid)
    "fr-demo-mittel-1": 25,
    "fr-demo-mittel-2": 24,
    "fr-demo-mittel-4": 13,
    "fr-demo-mittel-5": 6,
    # Verbindungen
    "fr-demo-verb-1": 25,
    "fr-demo-verb-2": 25,
    "fr-demo-verb-3": 14,
    "fr-demo-verb-4": 13,
    "fr-demo-verb-5": 11,
    "fr-demo-verb-6": 6,
}
#: The next Rapport on the «Rapport» page: this far ahead, rounded up to the quarter hour.
DEMO_NEXT_RAPPORT_MIN = 10


def _retime_tafel(ws: dict, now: datetime) -> None:
    """Re-stamp the Tafel pages' clock times relative to ``now`` (see DEMO_TAFEL_MINUTES)."""

    def clock(dt: datetime) -> str:
        return dt.astimezone(ZURICH).strftime("%H:%M")

    nxt = now + timedelta(minutes=DEMO_NEXT_RAPPORT_MIN)
    nxt += timedelta(minutes=-nxt.minute % 15, seconds=-nxt.second, microseconds=-nxt.microsecond)
    for anno in ws.get("board", {}).get("tafel", []):
        form = anno.get("form") or {}
        if anno.get("id") in DEMO_TAFEL_MINUTES:
            form["at"] = _iso(now - timedelta(minutes=DEMO_TAFEL_MINUTES[anno["id"]]))
        for sec in (form.get("page") or {}).get("sections", []):
            value = (form.get("values") or {}).get(sec.get("id")) or {}
            # every «Wann» column the page's own snapshot declares (type `time`)
            times = [c["id"] for c in sec.get("columns", []) if c.get("type") == "time"]
            for row in value.get("rows", []):
                mins = DEMO_TAFEL_MINUTES.get(row.get("id"))
                for col in times:
                    if mins is not None and col in row.get("cells", {}):
                        row["cells"][col] = clock(now - timedelta(minutes=mins))
            if sec.get("id") == "naechster-rapport" and "fields" in value:
                value["fields"]["datum"] = nxt.astimezone(ZURICH).strftime("%d.%m.%Y")
                value["fields"]["zeit"] = clock(nxt)


def build_demo_workspace(scene: dict, present: list[tuple[str, str]], now: datetime) -> dict:
    """Return the full incident workspace: the static map/plan ``scene`` plus the live
    operational collections (Atemschutz Trupps on the clock, logged Mittel, Anwesenheit) with
    fresh, reset-relative timestamps so the clocks always read as current. ``present`` is a list
    of ``(person_id, display_name)`` for the crew to mark present. Pure — no DB/file access."""
    ws = dict(scene)  # shallow copy; we only add top-level collections + retime the board chip
    hhmm = (now - timedelta(minutes=14)).astimezone(ZURICH).strftime("%H:%M")

    # ⚠️ The Trupps carry ROSTER IDS, not just names (Trupp.leaderPersonId / memberPersonIds).
    # Seeded with names alone, every demo Trupp member was an unlinked, hand-typed name: the
    # form tagged all nine of them «Gast», and the person picker went on offering people who
    # were already in a Trupp, because the only thing tying the two together was a string that
    # had to match the served display name character for character. Which it did not the moment
    # the roster's name order differed from the seed's. Ids are what everything else in the app
    # joins on, so the demo joins on them too.
    by_name = {name: pid for pid, name in present}

    def _pid(first: str, last: str) -> str | None:
        """The roster id of a seeded demo person, or None if they were not marked present."""
        return by_name.get(demo_display_name(first, last))

    # Three Atemschutz Trupps: two in the field with a fresh Funkkontakt, one Sicherheitstrupp
    # angemeldet — each with the Ausrüstung it carries (`equipment`, ids from the shipped default
    # list, appConfig · atemschutz.equipment) — plus one Trupp ohne Atemschutz.
    # The first links to the floor-stack chip already placed in board.gebaeude (annoId/planId).
    ws["trupps"] = [
        {
            "id": "trupp1",
            "name": demo_display_name("Hans", "Müller"),
            "members": [demo_display_name("Anna", "Meier"), demo_display_name("Thomas", "Brunner")],
            "leaderPersonId": _pid("Hans", "Müller"),
            "memberPersonIds": [_pid("Anna", "Meier"), _pid("Thomas", "Brunner")],
            "auftrag": "loeschen",
            "ziel": "2. OG",
            "lineNo": 1,
            "lineId": "d1791745870180-50ir8",  # the Angriffsleitung drawn on the Lage (scene file)
            "funkkanal": 11,
            "entryPressureBar": 300,
            "entryTime": _iso(now - timedelta(minutes=14)),
            "lastContactTime": _iso(now - timedelta(minutes=2)),
            "lastPressureBar": 210,
            "lastPressureTime": _iso(now - timedelta(minutes=2)),
            "lowestBar": 210,
            "status": "aktiv",
            "equipment": ["wbk"],
            "annoId": "r1782915890769",
            "planId": "gebaeude",
            # Contact/pressure Verlauf shown (collapsed) on the card — the frontend rebases these
            # timestamps to page-load along with the clocks, so they always read as fresh.
            "readings": [
                {"t": _iso(now - timedelta(minutes=14)), "bar": 300, "kind": "entry"},
                {"t": _iso(now - timedelta(minutes=11)), "bar": 280, "kind": "contact"},
                {"t": _iso(now - timedelta(minutes=8)), "bar": 250, "kind": "pressure"},
                {"t": _iso(now - timedelta(minutes=5)), "bar": 230, "kind": "contact"},
                {"t": _iso(now - timedelta(minutes=2)), "bar": 210, "kind": "pressure"},
            ],
        },
        {
            "id": "trupp2",
            "name": demo_display_name("Peter", "Schmid"),
            "members": [demo_display_name("Laura", "Keller"), demo_display_name("Nina", "Frei")],
            "leaderPersonId": _pid("Peter", "Schmid"),
            "memberPersonIds": [_pid("Laura", "Keller"), _pid("Nina", "Frei")],
            "auftrag": "retten",
            "ziel": "Rettung 2OG",
            # deliberately NO lineNo: the second Trupp is working without a numbered Leitung, so
            # the demo shows both states of the hose↔Trupp link side by side (Trupp 1 carries one).
            "funkkanal": 11,
            "entryPressureBar": 300,
            "entryTime": _iso(now - timedelta(minutes=8)),
            "lastContactTime": _iso(now - timedelta(seconds=150)),
            "lastPressureBar": 250,
            "lastPressureTime": _iso(now - timedelta(seconds=150)),
            "lowestBar": 250,
            "status": "aktiv",
            "equipment": ["retthaube", "multiwarn"],
            "readings": [
                {"t": _iso(now - timedelta(minutes=8)), "bar": 300, "kind": "entry"},
                {"t": _iso(now - timedelta(minutes=6)), "bar": 285, "kind": "contact"},
                {"t": _iso(now - timedelta(minutes=4)), "bar": 270, "kind": "pressure"},
                {"t": _iso(now - timedelta(seconds=150)), "bar": 250, "kind": "contact"},
            ],
        },
        {
            "id": "trupp3",
            "name": demo_display_name("Marco", "Weber"),
            "members": [demo_display_name("Sarah", "Huber"), demo_display_name("Michael", "Baumann")],
            "leaderPersonId": _pid("Marco", "Weber"),
            "memberPersonIds": [_pid("Sarah", "Huber"), _pid("Michael", "Baumann")],
            "auftrag": "sichern",
            "ziel": "Sicherheitstrupp bereit",
            "funkkanal": 11,
            "entryPressureBar": 300,
            "entryTime": "",
            "lastContactTime": "",
            "status": "angemeldet",
            "equipment": ["retthaube"],
        },
        # A Trupp OHNE Atemschutz (`kind: "einfach"`, types · TruppKind): the Verkehrsdienst that
        # closes the Schlossgasse for the Sanität (DEMO_JOURNAL at −7). Without one the board's
        # second section never showed on the demo. No cylinder, so no Eingangsdruck and no
        # `registered` reading — the shape createTrupp writes for this kind: the crew row, then
        # the entry.
        {
            "id": "trupp4",
            "kind": "einfach",
            "name": demo_display_name("Reto", "Bachmann"),
            "members": [demo_display_name("Fabienne", "Steiner")],
            "leaderPersonId": _pid("Reto", "Bachmann"),
            "memberPersonIds": [_pid("Fabienne", "Steiner")],
            "auftrag": "verkehr",
            "ziel": "Schlossgasse sperren, Zufahrt Sanität",
            "funkkanal": 11,
            "entryPressureBar": 0,
            "entryTime": _iso(now - timedelta(minutes=7)),
            "lastContactTime": _iso(now - timedelta(minutes=7)),
            "lowestBar": 0,
            "status": "aktiv",
            "readings": [
                {
                    "t": _iso(now - timedelta(minutes=7)),
                    "bar": 0,
                    "kind": "crew",
                    "crew": {
                        "name": demo_display_name("Reto", "Bachmann"),
                        "members": [demo_display_name("Fabienne", "Steiner")],
                    },
                },
                {"t": _iso(now - timedelta(minutes=7)), "bar": 0, "kind": "entry"},
            ],
        },
    ]
    # ⚠️ The Trupp NUMBERS are seeded, not left to the load normaliser (lib/workspace ·
    # numberTrupps), which numbers by first reading: the angemeldet Sicherheitstrupp has none, so
    # it sorted first and became «Trupp 1» — while the Verlauf says «Trupp 1 (Müller)» and
    # «Trupp 2 (Schmid)», and the Verlauf links those words to the Trupp carrying that number.
    for no, t in enumerate(ws["trupps"], start=1):
        t["no"] = no

    # A few logged Mittel, keyed to the demo catalogue ids so each lands in the right group and
    # shows a stock ring ("noch N"). All of them belong to THIS incident — a Zimmerbrand: lines,
    # a fan, cones. No Ölbindemittel; the Umwelt group is a spill's material, and a demo that logs
    # it on a fire teaches the wrong reflex.
    ws["mittel"] = [
        {
            "id": "md-1",
            "materialId": "schaummittel",
            "label": "Schaummittel",
            "unit": "l",
            "sourceId": "tlf",
            "sourceLabel": "TLF",
            "menge": 40,
            "at": _iso(now - timedelta(minutes=9)),
            "by": "Führungsunterstützung",
        },
        {
            "id": "md-2",
            "materialId": "schlauch-c",
            "label": "Schlauch 40er",
            "unit": "Stk.",
            "sourceId": "tlf",
            "sourceLabel": "TLF",
            "menge": 6,
            "at": _iso(now - timedelta(minutes=7)),
            "by": "Führungsunterstützung",
        },
        {
            "id": "md-3",
            "materialId": "schlauch-b",
            "label": "Schlauch 75er",
            "unit": "Stk.",
            "sourceId": "tlf",
            "sourceLabel": "TLF",
            "menge": 4,
            "at": _iso(now - timedelta(minutes=5)),
            "by": "Führungsunterstützung",
        },
        {
            "id": "md-4",
            "materialId": "luefter",
            "label": "Drucklüfter",
            "unit": "Stk.",
            "sourceId": "tlf",
            "sourceLabel": "TLF",
            "menge": 1,
            "at": _iso(now - timedelta(minutes=4)),
            "by": "Führungsunterstützung",
            "status": "vorOrt",
        },
        {
            "id": "md-5",
            "materialId": "leitkegel",
            "label": "Verkehrsleitkegel",
            "unit": "Stk.",
            "sourceId": "mtf",
            "sourceLabel": "MTF",
            "menge": 6,
            "at": _iso(now - timedelta(minutes=3)),
            "by": "Führungsunterstützung",
        },
    ]

    # Checklisten: the demo «Aufgaben FU» (examples/demo-data/checklists/musterdorf-fu.json) part
    # worked — the Anfahrt done, the first two milestones ticked, «Dokumentation» and the
    # Nach-Einsatz step still open. Each milestone here has its ☑ row in DEMO_JOURNAL at the
    # same minute, the row the app writes on a tick (lib/useChecklistActions · milestoneRow).
    ws["checklists"] = {
        DEMO_CHECKLIST_ID: {
            "ticks": {
                item: {"t": _iso(now - timedelta(minutes=mins)), "by": DEMO_FU_NAME}
                for item, mins in DEMO_CHECKLIST_TICKS.items()
            },
            "activeBranch": {},
        }
    }

    # Zeitplan (Schichtenplanung): the Brandwache after the Einsatz, planned from the crew already
    # on site. Two Schichten as columns (bands, inert), people entered into them — confirmed ones
    # drawn solid, an open offer hollow — and one availability drawn freihändig, so the grid, the
    # lanes and the coverage strip all have something to show. In the FUTURE only: a plan is about
    # time that has not happened yet, and the past of this Einsatz is the Anwesenheit's.
    watch = (now + timedelta(hours=1)).replace(minute=0, second=0, microsecond=0)
    ws["bands"] = [
        {"id": "bd-demo-1", "label": "Brandwache 1", "from": _iso(watch), "to": _iso(watch + timedelta(hours=4))},
        {
            "id": "bd-demo-2",
            "label": "Brandwache 2",
            "from": _iso(watch + timedelta(hours=4)),
            "to": _iso(watch + timedelta(hours=8)),
        },
    ]
    shifts = [
        ("Martin", "Zbinden", "bd-demo-1", 0, 4, True),
        ("Simon", "Hofer", "bd-demo-1", 0, 4, True),
        ("Jonas", "Rüegg", "bd-demo-2", 4, 8, True),
        ("Patrick", "Amrein", "bd-demo-2", 4, 8, False),
        ("Melanie", "Schneider", None, 2, 6, False),
    ]
    ws["shifts"] = [
        {
            "id": f"sh-demo-{i}",
            "personId": pid,
            "from": _iso(watch + timedelta(hours=start)),
            "to": _iso(watch + timedelta(hours=end)),
            "confirmed": confirmed,
            **({"bandId": band} if band else {}),
        }
        for i, (first, last, band, start, end, confirmed) in enumerate(shifts, start=1)
        if (pid := _pid(first, last))
    ]

    # Anwesenheit: the present crew, on the clock from the ALARM — «ab Einsatzbeginn», the button
    # the operator actually presses. A fixed 20-minute offset put everybody's start 14 minutes
    # after the incident began, which is not a state anybody produces: a Wehr that turns out to a
    # Zimmerbrand is counted from the alarm, and the demo was quietly showing 14 minutes of
    # unaccounted time on every single person.
    started = now - timedelta(minutes=DEMO_ELAPSED_MIN)
    ws["attendance"] = {
        pid: {"status": "present", "checkedInAt": _iso(started), "displayNameSnapshot": name} for pid, name in present
    }
    # …and the JOB each of them is on the list for. In the app a name typed into a symbol's
    # roster field writes that Bemerkung itself (lib/roleAssignment · rosterFieldRole); seeded
    # data never passes through that path, so the demo showed «Widmer Céline» on the Anwesenheit
    # and an «Einsatzleiter» symbol carrying her name with nothing connecting the two — the one
    # place a visitor looks to understand what the field is for.
    for pid, note in _scene_roles(scene, present).items():
        ws["attendance"][pid]["note"] = note

    # Name the Einsatzleiter. The scene file leaves it empty, so the Rapport's most-asked field
    # read «nicht erfasst» on a fully worked demo incident — and nothing tied the «Einsatzleiter»
    # symbol on the map to a person on the Anwesenheit list.
    # Alarmierungs- / Ausrückzeiten: the Rapport's Zeiten grid is built from the station's
    # configured Gruppen + Fahrzeuge, and an empty grid on a fully worked demo Einsatz reads as
    # a missing feature rather than as an unfilled form. Times sit in the honest run-up the
    # incident already has — alarm, then a minute or two to the vehicles rolling — and stay
    # BEFORE the first Trupp entry at −14 (see DEMO_ELAPSED_MIN).
    #
    # No `manual` flag: these are exactly what the milestone webhook would have prefilled, and
    # marking them as human edits would tell the app to stop updating them.
    ws["reportMeta"] = {
        **(ws.get("reportMeta") or {}),
        "einsatzleiter": DEMO_EINSATZLEITER,
        "gruppen": [
            {"id": "g1", "alarmedAt": _iso(started)},
            # the second Gruppe is alarmed a minute later — a Nachalarmierung, which is what
            # the two-row grid exists to show
            {"id": "g2", "alarmedAt": _iso(started + timedelta(minutes=1))},
        ],
        "fahrzeuge": [
            {
                "id": "tlf",
                "ausgerueckt": _iso(started + timedelta(minutes=4)),
                "vorOrt": _iso(started + timedelta(minutes=9)),
            },
            {
                "id": "adf",
                "ausgerueckt": _iso(started + timedelta(minutes=5)),
                "vorOrt": _iso(started + timedelta(minutes=10)),
            },
            # the MTF rolled but has not reported vor Ort — a half-filled row is the normal
            # state of this grid mid-Einsatz, and the demo should show that too
            {"id": "mtf", "ausgerueckt": _iso(started + timedelta(minutes=6))},
        ],
    }

    # Refresh the Trupp chip's time label — on the storey (a `resource` on board.gebaeude) and its
    # twin on the Karte (a `team` entity) — so it reads as fresh instead of the scene file's frozen
    # clock. The scene carries NO trail (11.10.2026, owner: «drop the last tracked places of the
    # trupp»): a trail is where somebody walked, and a seeded one is a walk nobody made.
    for res in ws.get("board", {}).get("gebaeude", []):
        if res.get("kind") == "resource":
            res["t"] = hhmm
    for ent in ws.get("entities", []):
        if ent.get("kind") == "team":
            ent["t"] = hhmm
    # …and the Tafel's pages, whose «Wann» cells would otherwise read the scene file's frozen clock
    _retime_tafel(ws, now)
    return ws


class NotADemoDatabaseError(RuntimeError):
    """Raised when the demo reset is aimed at a database that has not confirmed it is a demo."""


def assert_demo_database() -> None:
    """Refuse to wipe unless KP_DEMO_RESET=1 says this is a demo database.

    This check used to live in the ``__main__`` block below, which meant it only covered the
    CLI. ``scheduler.py`` imports ``reset`` and awaits it directly, so the in-process job —
    the one that runs unattended, on a timer — walked straight past it, and its victim was
    whatever DATABASE_URL named. The module docstring claimed the opposite.

    Checked HERE, in the function that does the deleting, so every caller is covered by
    construction rather than by remembering.
    """
    if os.getenv("KP_DEMO_RESET") != "1":
        raise NotADemoDatabaseError(
            "Refusing to wipe: set KP_DEMO_RESET=1 to confirm this is a DEMO database. "
            "This deletes every incident, its journal and the roster."
        )


async def reset(wipe_objects: bool = True) -> None:
    """Wipe + reseed the demo's mutable state. ``wipe_objects`` controls whether the reference
    Einsatzobjekte (+ their Module PDFs) are cleared too:
      - ``True`` (the CLI / ``scripts/demo-reset.sh`` path): clear them so the re-pushed manifest is
        authoritative — the script reloads objects in the very next step, so they're gone only for a
        blink.
      - ``False`` (the in-process scheduler): KEEP them. The in-process job only reseeds the
        incident/roster and never reloads objects, so wiping them here would strip the Schloss's
        Modul 1 / 2-3 plans until the next GitHub reload — the demo's plan rail would sit empty
        (Umrisse + Tafel only) for most of each cycle."""
    assert_demo_database()

    async with async_session_maker() as db:
        # lock 1 of `plans` › the lock order: this wipes plan rows and writes the config row
        await lock_plan_maintenance(db)
        # ⚠️ The cascade deletes the ROWS; the photos, voice memos and workspace snapshots they
        # point at are files, and used to stay on the volume forever — a demo that resets nightly
        # and invites strangers to upload grew without bound (23.09.2026). Collect the keys first
        # and let them go once the wipe COMMITS, the way the incident delete does
        # (api/incidents · delete_incident); the derived thumbnail, Tafel page rendition and
        # waveform go with them.
        keys = list((await db.execute(select(Media.storage_key))).scalars()) + list(
            (await db.execute(select(WorkspaceSnapshot.storage_key))).scalars()
        )
        for key in keys:
            for derived in ("", ".thumb.jpg", ".page.jpg", ".peaks.json"):
                storage.delete_after_commit(db, key + derived)
        # Objektbesuche are station records, not incident-scoped — the demo wipes them too, with
        # their photo originals (+ derived thumbnail and Foto-sheet view); revisions, photos and the
        # delivery outbox cascade from the visit row. Organizer work lists go with them.
        for key in (await db.execute(select(ObjectVisitAttachment.storage_key))).scalars():
            for derived in ("", ".thumb.jpg", ".page.jpg"):
                storage.delete_after_commit(db, key + derived)
        await db.execute(delete(ObjectVisit))
        await db.execute(delete(VisitList))
        # …and the organizer's routes: a published round is a programme + its lists, and a
        # programme left behind would hold the lists' refs while its rounds are gone.
        await db.execute(delete(VisitProgramme))
        # Deleting incidents cascades to all incident-scoped tables (ON DELETE CASCADE).
        await db.execute(delete(Incident))
        # Roster is standalone (no incident FK) — clear manual/demo additions, then re-seed
        # the fixed dummy roster so Anwesenheit / person-assignment always have people. Keep the
        # generated ids so the pre-filled Anwesenheit can reference real Person rows.
        await db.execute(delete(Personnel))
        people_rows: list[tuple[str, Personnel]] = []
        for first, last, rank in DEMO_PEOPLE:
            name = demo_display_name(first, last)
            # `rank` keys into roster.ranks (examples/demo-data/config.json). On a real station it
            # arrives from Divera's Qualifikationen; the demo has no Divera, so it is seeded.
            p = Personnel(display_name=name, first_name=first, last_name=last, rank=rank, is_active=True)
            db.add(p)
            people_rows.append((name, p))
        # The uuid4 primary key is a COLUMN default — SQLAlchemy assigns it at flush (INSERT), not
        # at construction. Flush first, THEN read p.id, or every id is None ⇒ Anwesenheit keyed
        # "None" (a single ghost entry that matches no one).
        await db.flush()
        person_id: dict[str, str] = {name: str(p.id) for name, p in people_rows}
        # S101 suppressed: a seed-time invariant, and the demo reset is never run under `python -O`.
        assert "None" not in person_id.values(), "Personnel ids not flushed — Anwesenheit would break"  # noqa: S101
        # Clear objects so the manifest is authoritative ("these two, nothing else"). Deleting
        # an ObjectSite cascades to its plan datasets; the geo: reference layers (object_id NULL)
        # are untouched and get re-pushed by the reset script. Skipped in-process (wipe_objects=
        # False), where nothing reloads them — see the reset() docstring.
        # ⚠️ `plan_revisions.dataset_id` is ON DELETE RESTRICT: the cascade from an object to its
        # plan datasets aborts the whole reset while one sheet still has a revision – and since
        # 0.11.0 every stored sheet has one. Children first (20.09.2026: the nightly reset had
        # failed on exactly this for a week, and the demo kept a week of visitors' edits).
        if wipe_objects:
            # lock 3 before the plan rows go: a Geschoss save holds it, then its alignment
            await lock_object_plans(db, *(await db.execute(select(ObjectSite.id))).scalars())
            plan_rows = select(ReferenceDataset.id).where(ReferenceDataset.object_id.is_not(None))
            alignments = select(PlanAlignment.id).where(PlanAlignment.dataset_id.in_(plan_rows))
            await db.execute(
                delete(PlanAlignmentEvent)
                .where(PlanAlignmentEvent.alignment_id.in_(alignments))
                .execution_options(synchronize_session=False)
            )
            for model in (PlanAlignment, PlanPageFloor, PlanRevision):
                await db.execute(
                    delete(model).where(model.dataset_id.in_(plan_rows)).execution_options(synchronize_session=False)
                )
            await db.execute(delete(ObjectSite))
        # Clear any prior/taken alarms so the demo lands with NO incoming-alarm waiting — just
        # the one running incident below (decision 2026-07-20: the take-flow banner cluttered the
        # landing; the default running Einsatz is the demo). Re-add a DEMO_ALARM here to restore it.
        await db.execute(delete(DiveraEmergency))

        # Station plan calibration — see DEMO_PLAN_SCALES. Written on the config singleton, which
        # may not exist yet on a fresh instance (demo-reset.sh's admin_config load creates it first).
        # A plain replace, not a read-modify-write, so `config_row` needs no lock here.
        (await config_row(db)).plan_scales_json = DEMO_PLAN_SCALES

        # The pre-filled running incident: static scene from the data file + live collections.
        now = datetime.now(UTC)
        scene = json.loads(SCENE_PATH.read_text(encoding="utf-8"))
        present = [(pid, name) for name, pid in person_id.items() if name in DEMO_PRESENT]
        workspace = build_demo_workspace(scene, present, now)
        started = now - timedelta(minutes=DEMO_ELAPSED_MIN)
        incident = Incident(
            title=DEMO_INCIDENT["title"],
            type=DEMO_INCIDENT["type"],
            priority="HIGH",
            text=DEMO_INCIDENT["text"],
            address=DEMO_INCIDENT["address"],
            lat=DEMO_INCIDENT["lat"],
            lng=DEMO_INCIDENT["lng"],
            status="offen",
            source="divera",
            source_ref=DEMO_INCIDENT["divera_number"],
            divera_id=DEMO_INCIDENT["divera_id"],
            auto_opened=False,
            started_at=started,
            started_at_source="alarm",
            editor_opened_at=started,
            is_archived=False,
            map_workspace_json=workspace,
            workspace_rev=1,
        )
        db.add(incident)
        # Flush so the incident's uuid4 PK (a column default assigned at INSERT) is available for
        # the Verlauf rows' incident_id FK — same flush-then-read pattern as the Personnel ids above.
        await db.flush()
        # Seed the pre-filled Verlauf: each row is a human TimelineEvent stored verbatim in
        # row_json (that's the shape the append API and the frontend Verlauf renderer expect),
        # with a monotonic per-incident `seq` giving the display order (oldest first).
        for i, row in enumerate(demo_journal_rows(now), start=1):
            db.add(JournalEntry(incident_id=incident.id, client_id=row["id"], seq=i, row_json=row))

        # …and the closed BMA one day earlier (see DEMO_CLOSED_INCIDENT). It carries a finished
        # `reportMeta` rather than a worked map: what it exists to show is an Einsatz whose rapport
        # is DONE, and a second entry for «Einsatz wechseln» and the archive.
        closed_start = now - timedelta(hours=DEMO_CLOSED_AGO_H)
        closed_end = closed_start + timedelta(minutes=DEMO_CLOSED_DURATION_MIN)
        closed = Incident(
            title=DEMO_CLOSED_INCIDENT["title"],
            type=DEMO_CLOSED_INCIDENT["type"],
            priority="NORMAL",
            text=DEMO_CLOSED_INCIDENT["text"],
            address=DEMO_CLOSED_INCIDENT["address"],
            lat=DEMO_CLOSED_INCIDENT["lat"],
            lng=DEMO_CLOSED_INCIDENT["lng"],
            status="abgeschlossen",
            source="divera",
            source_ref=DEMO_CLOSED_INCIDENT["divera_number"],
            divera_id=DEMO_CLOSED_INCIDENT["divera_id"],
            auto_opened=False,
            started_at=closed_start,
            started_at_source="alarm",
            editor_opened_at=closed_start,
            closed_at=closed_end,
            is_archived=True,
            map_workspace_json={
                "reportMeta": {
                    "einsatzleiter": DEMO_EINSATZLEITER,
                    "alarmiertAt": _iso(closed_start),
                    "ausgeruecktAt": _iso(closed_start + timedelta(minutes=4)),
                    "endedAt": _iso(closed_end),
                    "summary": (
                        "Auslösung durch Wasserdampf im Technikraum. Kein Brand, keine Verletzten. "
                        "Anlage vor Ort zurückgestellt und der Liegenschaftsverwaltung übergeben."
                    ),
                    "mittelConfirmedNone": True,
                    # «Lehren» — the debrief line a Fehlalarm exists to produce (the Rapport and
                    # the Auswertung print it); a finished record without one showed an empty field.
                    "lehren": DEMO_CLOSED_LEHREN,
                },
            },
            workspace_rev=1,
        )
        db.add(closed)
        await db.flush()
        for i, (mins, text) in enumerate(DEMO_CLOSED_JOURNAL, start=1):
            db.add(
                JournalEntry(
                    incident_id=closed.id,
                    client_id=f"demo-bma-{i}",
                    seq=i,
                    row_json={
                        "id": f"demo-bma-{i}",
                        "t": "",
                        "at": _iso(closed_start + timedelta(minutes=mins)),
                        "icon": "type",
                        "text": text,
                        "kind": "journal",
                        "surface": "map",
                    },
                )
            )

        for u in DEMO_USERS:
            user = (await db.execute(select(User).where(User.username == u["username"]))).scalar_one_or_none()
            existed = user is not None
            if user is None:
                user = User(username=u["username"])
                db.add(user)
            # Re-assert display/role/PIN/active every time so a demo visitor can't lock anyone out.
            user.display_name = u["display_name"]
            user.role = u["role"]
            user.color = u["color"]
            user.pin_hash = hash_pin(u["pin"])
            user.is_active = True
            # The PIN is re-asserted on every reset — end whatever sessions the previous one
            # opened, same as the admin API (SEC-05). Only for a pre-existing row: a freshly
            # added user has no id yet and no session to drop.
            if existed:
                await revoke_sessions(db, user)

        # The demo's Objektbesuche (one round, one finished visit at the Schloss). LAST, after the
        # flush that gives the `fu` account its id — the visit is recorded under it.
        # ⚠️ With wipe_objects=True the Schloss is gone from this very transaction, so this SKIPS
        # and scripts/demo-reset.sh seeds them after its object push (step 4b): the visit must
        # hang off the object the push recreates. The module doc of demo_object_visits says why.
        from .demo_object_visits import seed_object_visits  # local: that module imports this one

        await db.flush()
        await seed_object_visits(db, now=now)
        await db.commit()
    logger.info(
        "Demo reset: seeded 1 running incident (%d Trupps, %d Mittel, %d present, %d Verlauf) "
        "+ 1 closed one (%d Verlauf), no pending alarm, ensured %d user(s), %d people.",
        len(workspace["trupps"]),
        len(workspace["mittel"]),
        len(present),
        len(DEMO_JOURNAL),
        len(DEMO_CLOSED_JOURNAL),
        len(DEMO_USERS),
        len(DEMO_PEOPLE),
    )


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    # The guard lives in reset() itself now, so this path and the scheduler's are covered by
    # the same check. Translated to a clean exit message rather than a traceback.
    try:
        assert_demo_database()
    except NotADemoDatabaseError as exc:
        raise SystemExit(str(exc)) from None
    asyncio.run(reset())
