"""Web Push: due-ness engine (the safety math), sender pruning, the Divera new-alarm
push, and the subscription endpoints.

The due computations mirror the client (src/lib/atemschutz.ts / reminders.ts) — Trupps
überfällig after interval+grace since last contact, reminders folded from the journal
lifecycle with closure expiry — so the killed-app push fires exactly when the in-app
alarm would have.
"""

import asyncio
import base64
import json
import threading
from datetime import datetime
from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.push import _atemschutz_message, _should_send, due_reminders, due_trupps


def ms(iso: str) -> float:
    return datetime.fromisoformat(iso).timestamp() * 1000


NOW = ms("2026-07-02T14:10:00+00:00")


def trupp(id_: str, contact: str | None, status: str = "aktiv", **over) -> dict:
    return {
        "id": id_,
        "name": f"Trupp {id_}",
        "entryTime": "2026-07-02T14:00:00Z",
        "lastContactTime": contact,
        "status": status,
        **over,
    }


class TestDueTrupps:
    def test_ueberfaellig_after_interval_plus_grace(self):
        ws = {"trupps": [trupp("a", "2026-07-02T14:03:00Z")]}  # 7 min since contact
        assert [t["id"] for t in due_trupps(ws, {}, NOW)] == ["a"]  # 5+1 min default

    def test_a_contact_in_the_future_does_not_silence_the_push(self):
        # a device that never reached the server, its clock an hour ahead (src/lib/atemschutz · contactStamp)
        ahead = "2026-07-02T15:08:00Z"
        reached = [{"t": "2026-07-02T14:06:00Z", "kind": "contact"}, {"t": ahead, "kind": "contact"}]
        ws = {
            "trupps": [
                trupp(
                    "entry", ahead, readings=[{"t": "2026-07-02T14:09:00Z", "kind": ["contact"]}]
                ),  # malformed: skipped
                trupp("reached", ahead, readings=reached),
                trupp("nothing", ahead, entryTime="2026-07-02T15:00:00Z"),
                trupp("near", "2026-07-02T14:11:30Z"),
            ]
        }
        assert [(t["id"], t["since"]) for t in due_trupps(ws, {}, NOW)] == [
            ("entry", ms("2026-07-02T14:00:00Z")),
            ("nothing", ms(ahead)),
        ]

    def test_not_due_within_grace(self):
        ws = {"trupps": [trupp("a", "2026-07-02T14:04:30Z")]}  # 5:30 — fällig, not überfällig
        assert due_trupps(ws, {}, NOW) == []

    def test_out_of_field_never_fires(self):
        ws = {
            "trupps": [
                trupp("raus", "2026-07-02T13:00:00Z", status="raus"),
                trupp("exited", "2026-07-02T13:00:00Z", exitTime="2026-07-02T13:30:00Z"),
                trupp("angemeldet", None, status="angemeldet") | {"entryTime": None},
            ]
        }
        assert due_trupps(ws, {}, NOW) == []

    def test_a_trupp_without_atemschutz_never_fires(self):
        """``kind: "einfach"`` (src/types.ts · TruppKind) is a plain work squad: no cylinder,
        no Funkkontakt-Intervall. Both reasons must skip it — and the pressure one is the
        dangerous half, because its ``entryPressureBar`` of 0 sits at or below every configured
        Alarmdruck, so without the gate the sweep would push «Alarmdruck erreicht» for the
        Verkehrstrupp every 30 s. An ABSENT kind still means Atemschutz."""
        plain = trupp("plain", "2026-07-02T13:00:00Z", kind="einfach", entryPressureBar=0)
        pa = trupp("pa", "2026-07-02T13:00:00Z")  # no kind at all — a record from before 03.09.
        assert due_trupps({"trupps": [plain]}, {"alarmBar": 60}, NOW) == []
        assert [t["id"] for t in due_trupps({"trupps": [plain, pa]}, {}, NOW)] == ["pa"]

    def test_an_unknown_kind_stays_monitored(self):
        """Only an explicit ``einfach`` is exempt — a typo must not switch the alarm off (F01)."""
        typo = trupp("typo", "2026-07-02T13:00:00Z", kind="atemschut")
        assert [t["id"] for t in due_trupps({"trupps": [typo]}, {}, NOW)] == ["typo"]

    def test_an_out_of_range_interval_falls_back_like_the_board(self):
        """0 alarmed at once here while the board fell back to the doctrine; 1e308 never alarmed (F02)."""
        ws = {"trupps": [trupp("a", "2026-07-02T14:06:00Z")]}  # 4 min since contact
        for bad in (0, 1e308, 31):
            ws["settings"] = {"contactIntervalMin": bad}
            assert due_trupps(ws, {"contactIntervalMin": 2}, NOW) != []  # doctrine 2 min applies
            assert due_trupps(ws, {"contactIntervalMin": bad}, NOW) == []  # shipped 5+1 min applies

    def test_doctrine_and_incident_settings_override(self):
        ws = {"trupps": [trupp("a", "2026-07-02T14:03:00Z")]}  # 7 min
        # deployment doctrine stretches the window past 7 min → not due
        assert due_trupps(ws, {"contactIntervalMin": 10}, NOW) == []
        # per-incident settings beat doctrine (tightest binding, like the client)
        ws["settings"] = {"contactIntervalMin": 5, "contactGraceSec": 60}
        assert [t["id"] for t in due_trupps(ws, {"contactIntervalMin": 10}, NOW)] == ["a"]

    def test_a_notfall_outranks_every_clock_and_is_keyed_on_its_trigger(self):
        """The Atemschutznotfall (F1, 08.10.2026): ``notfallAt`` set ⇒ due with reason
        ``notfall``, whatever the contact clock and the gauge say — and even for a crew already
        reported out (it ends only by «Notfall beendet», src/types.ts · Trupp.notfallAt). The
        crossing is the trigger, so a renotify round never treats it as a new Notfall."""
        fresh = trupp(
            "a", "2026-07-02T14:09:50Z", entryPressureBar=300, lastPressureBar=90, notfallAt="2026-07-02T14:08:00Z"
        )
        out = trupp("b", "2026-07-02T13:00:00Z", status="raus", notfallAt="2026-07-02T14:05:00Z")
        alerts = due_trupps({"trupps": [fresh, out]}, {}, NOW)
        assert alerts == [
            {"id": "a", "name": "Trupp a", "since": ms("2026-07-02T14:08:00Z"), "reason": "notfall"},
            {"id": "b", "name": "Trupp b", "since": ms("2026-07-02T14:05:00Z"), "reason": "notfall"},
        ]
        assert _atemschutz_message(alerts[0]) == (
            "Atemschutz-Notfall – Trupp a",
            "Notfall ausgelöst – Sicherungstrupp einsetzen.",
        )

    def test_a_removed_card_raises_no_notfall(self):
        removed = trupp("r", "2026-07-02T14:09:50Z", notfallAt="2026-07-02T14:08:00Z", removedAt="2026-07-02T14:09:00Z")
        assert due_trupps({"trupps": [removed]}, {}, NOW) == []

    def test_a_notfall_is_due_whatever_the_kind_says(self):
        """Only a crew under Atemschutz can be put into a Notfall, so an ``einfach`` one that has one
        was switched by another device meanwhile. The app rings for it (truppAlarm), so the push must
        too (state-machine survey, 22.12.2026) – and for nothing else of that Trupp."""
        plain = trupp("p", "2026-07-02T13:00:00Z", kind="einfach", entryPressureBar=0, notfallAt="2026-07-02T14:08:00Z")
        assert due_trupps({"trupps": [plain]}, {}, NOW) == [
            {"id": "p", "name": "Trupp p", "since": ms("2026-07-02T14:08:00Z"), "reason": "notfall"}
        ]

    def test_contact_falls_back_to_entry(self):
        ws = {"trupps": [trupp("a", None)]}  # entered 14:00, never a contact → due at 14:06
        assert [t["id"] for t in due_trupps(ws, {}, NOW)] == ["a"]

    def test_alarmdruck_is_tier_two_even_with_a_fresh_contact(self):
        ws = {
            "trupps": [
                trupp("a", "2026-07-02T14:09:30Z", entryPressureBar=300, lastPressureBar=90),
            ]
        }
        alert = due_trupps(ws, {}, NOW)
        assert alert == [
            {
                "id": "a",
                "name": "Trupp a",
                "since": ms("2026-07-02T14:09:30Z"),
                "reason": "pressure",
                "bar": 90,
                "line": 100,
                "pressureAt": ms("2026-07-02T14:00:00Z"),
            }
        ]
        assert _atemschutz_message(alert[0]) == (
            "Alarmdruck erreicht – Trupp a",
            "90 bar, Grenze 100 bar – Rückzug anordnen.",
        )

    def test_pressure_wins_over_an_overdue_contact(self):
        ws = {"trupps": [trupp("a", "2026-07-02T14:00:00Z", lastPressureBar=80, entryPressureBar=300)]}
        assert due_trupps(ws, {}, NOW)[0]["reason"] == "pressure"

    def test_rueckzug_uses_its_lower_alarm_line(self):
        ws = {
            "trupps": [
                trupp("safe", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=60, entryPressureBar=300),
                trupp("due", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=50, entryPressureBar=300),
            ]
        }
        alert = due_trupps(ws, {}, NOW)
        assert [(t["id"], t["line"]) for t in alert] == [("due", 50)]

    def test_deployment_keeps_separate_working_and_rueckzug_lines(self):
        doctrine = {"alarmBar": 140, "alarmBarRueckzug": 70}
        ws = {
            "trupps": [
                trupp("working", "2026-07-02T14:09:30Z", lastPressureBar=140, entryPressureBar=300),
                trupp(
                    "withdraw-safe", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=71, entryPressureBar=300
                ),
                trupp(
                    "withdraw-due", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=70, entryPressureBar=300
                ),
            ]
        }
        alert = due_trupps(ws, doctrine, NOW)
        assert [(t["id"], t["line"]) for t in alert] == [("working", 140), ("withdraw-due", 70)]

    def test_zero_alarmdruck_disables_pressure_alarm(self):
        ws = {
            "trupps": [
                trupp(
                    "working",
                    "2026-07-02T14:09:30Z",
                    lastPressureBar=0,
                    entryPressureBar=300,
                ),
                trupp(
                    "retreating",
                    "2026-07-02T14:09:30Z",
                    status="rueckzug",
                    lastPressureBar=0,
                    entryPressureBar=300,
                ),
            ]
        }
        assert due_trupps(ws, {"alarmBar": 0, "alarmBarRueckzug": 50}, NOW) == []

    def test_default_rueckzug_line_never_exceeds_a_lower_active_line(self):
        doctrine = {"alarmBar": 40}
        ws = {
            "trupps": [
                trupp("safe", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=41),
                trupp("due", "2026-07-02T14:09:30Z", status="rueckzug", lastPressureBar=40),
            ]
        }
        alert = due_trupps(ws, doctrine, NOW)
        assert [(t["id"], t["line"]) for t in alert] == [("due", 40)]

    def test_contact_notification_matches_foreground_action_copy(self):
        alert = due_trupps({"trupps": [trupp("a", "2026-07-02T14:00:00Z", name="Angriff 1")]}, {}, NOW)[0]
        assert _atemschutz_message(alert) == (
            "Atemschutz überfällig",
            "Trupp Angriff 1 überfällig – Kontakt herstellen.",
        )


def rem_row(rid: str, op: str, due: str | None = None, text: str = "Prüfen") -> dict:
    return {"id": f"row-{rid}-{op}", "text": text, "reminder": {"op": op, "id": rid, **({"dueAt": due} if due else {})}}


class TestDueReminders:
    def test_due_open_reminder_fires(self):
        rows = [rem_row("r1", "created", "2026-07-02T14:00:00Z")]
        assert [r["id"] for r in due_reminders(rows, NOW, None)] == ["r1"]

    def test_done_and_future_do_not_fire(self):
        rows = [
            rem_row("done", "created", "2026-07-02T14:00:00Z"),
            rem_row("done", "done"),
            rem_row("future", "created", "2026-07-02T15:00:00Z"),
        ]
        assert due_reminders(rows, NOW, None) == []

    def test_snooze_moves_the_due(self):
        rows = [rem_row("r1", "created", "2026-07-02T13:00:00Z"), rem_row("r1", "snoozed", "2026-07-02T15:00:00Z")]
        assert due_reminders(rows, NOW, None) == []

    def test_expired_by_closure(self):
        rows = [rem_row("stale", "created", "2026-07-02T12:00:00Z")]
        assert due_reminders(rows, NOW, "2026-07-02T13:00:00+00:00") == []


def test_should_send_dedupes_and_renotifies_on_cadence():
    from app.config import settings

    key = "az:test:crossing"
    t0 = NOW
    assert _should_send(key, t0) is True
    assert _should_send(key, t0 + 10_000) is False  # within the renotify window
    assert _should_send(key, t0 + settings.push_renotify_seconds * 1000 + 1) is True


async def test_killed_app_sweep_pushes_confirmed_pressure_with_station_threshold(db_session, monkeypatch):
    import app.push as push_mod
    from app.models import DeploymentConfig, Incident

    push_mod._notified.clear()
    db_session.add(DeploymentConfig(id=1, config_json={"doctrine": {"alarmBar": 140, "alarmBarRueckzug": 70}}))
    inc = Incident(
        title="Zimmerbrand",
        source="manual",
        status="offen",
        is_archived=False,
        map_workspace_json={
            "trupps": [
                trupp(
                    "a",
                    "2026-07-02T14:09:30Z",
                    name="Angriff 1",
                    entryPressureBar=300,
                    lastPressureBar=130,
                    lastPressureTime="2026-07-02T14:09:30Z",
                )
            ]
        },
    )
    db_session.add(inc)
    await db_session.commit()
    calls: list[dict] = []

    async def fake_broadcast(_db, **kw):
        calls.append(kw)
        return 1

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 1
    # the dedup_key ties the send to this crossing (incident id + trupp + crossing ts + reason);
    # the per-recipient ledger and renotify re-arm hang off it. Its incident id is dynamic.
    assert len(calls) == 1
    dedup_key = calls[0].pop("dedup_key")
    assert dedup_key.startswith("az:") and dedup_key.endswith(":a:1783001370000.0:pressure")
    assert calls == [
        {
            "title": "Alarmdruck erreicht – Angriff 1",
            "body": "130 bar, Grenze 140 bar – Rückzug anordnen.",
            "tag": "atemschutz-a",
            # the target carries the Trupp id so the tapped notification lands on the card
            "target": "atemschutz:a",
            # …and the Einsatz it is in, which the tap opens first
            "incident_id": inc.id,
        }
    ]
    # Same confirmed reading is one crossing, not a new push on every 30 s sweep.
    assert await push_mod.check_and_push(db_session, NOW + 30_000) == 0


async def test_sweep_keeps_alarming_on_a_config_row_todays_rules_would_refuse(db_session, monkeypatch):
    """⚠️ The one config reader whose failure is INVISIBLE.

    A raise here reaches `scheduler._push_sweep`, which rolls back and logs — and the station
    then gets no «Trupp überfällig» and no low-pressure push at all, with nothing on screen to
    say so. The sweep therefore reads through `deployment_config.read_config`, which degrades a stored
    row instead of refusing it. The row below holds an Alarmdruck from before the bounds existed.
    """
    import app.push as push_mod
    from app.models import DeploymentConfig, Incident

    push_mod._notified.clear()
    db_session.add(DeploymentConfig(id=1, config_json={"doctrine": {"alarmBar": 320}}))
    db_session.add(
        Incident(
            title="Zimmerbrand",
            source="manual",
            status="offen",
            is_archived=False,
            map_workspace_json={"trupps": [trupp("a", "2026-07-02T14:03:00Z")]},
        )
    )
    await db_session.commit()
    calls: list[dict] = []

    async def fake_broadcast(_db, **kw):
        calls.append(kw)
        return 1

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    # the shipped doctrine applies, so the überfällig alert still goes out
    assert await push_mod.check_and_push(db_session, NOW) == 1
    assert [c["tag"] for c in calls] == ["atemschutz-a"]


async def test_sweep_stays_silent_for_an_uebung(db_session, monkeypatch):
    """A drill's Atemschutz clocks are real rows in a real workspace — without the gate every
    local test run pushed «Trupp überfällig» to every subscribed phone in the Wehr."""
    import app.push as push_mod
    from app.models import DeploymentConfig, Incident

    push_mod._notified.clear()
    db_session.add(DeploymentConfig(id=1, config_json={"doctrine": {"alarmBar": 140}}))
    db_session.add(
        Incident(
            title="Übung Zimmerbrand",
            source="manual",
            status="offen",
            is_archived=False,
            is_exercise=True,
            map_workspace_json={
                "trupps": [
                    trupp(
                        "a",
                        "2026-07-02T14:09:30Z",
                        name="Angriff 1",
                        entryPressureBar=300,
                        lastPressureBar=130,
                        lastPressureTime="2026-07-02T14:09:30Z",
                    )
                ]
            },
        )
    )
    await db_session.commit()

    async def fake_broadcast(_db, **kw):  # pragma: no cover — the gate must keep this unreached
        raise AssertionError("an Übung must not broadcast")

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 0


async def test_sweep_stays_silent_about_atemschutz_on_a_closed_einsatz(db_session, monkeypatch):
    """Closed but not yet archived (review of #300): the Tafel is frozen, nobody can enter the
    Kontakt or hold «Notfall beendet» — so neither an overdue crew nor a Notfall is pushed, every
    120 s, about an Einsatz that is over."""
    import app.push as push_mod
    from app.models import DeploymentConfig, Incident

    push_mod._notified.clear()
    db_session.add(DeploymentConfig(id=1, config_json={}))
    db_session.add(
        Incident(
            title="Zimmerbrand",
            source="manual",
            status="abgeschlossen",
            is_archived=False,
            is_exercise=False,
            map_workspace_json={
                "trupps": [
                    trupp("a", "2026-07-02T13:00:00Z"),
                    trupp("b", "2026-07-02T14:09:30Z", notfallAt="2026-07-02T14:08:00Z"),
                ]
            },
        )
    )
    await db_session.commit()

    async def fake_broadcast(_db, **kw):  # pragma: no cover — the gate must keep this unreached
        raise AssertionError("a closed Einsatz must not broadcast an Atemschutz alarm")

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 0


async def test_sweep_stays_silent_on_the_public_demo(db_session, monkeypatch):
    """Persisted demo clocks are seed time; browsers rebase them to each visitor's arrival."""
    import app.push as push_mod

    monkeypatch.setattr(push_mod.settings, "demo_reset_seconds", 7200)

    async def fake_broadcast(_db, **kw):  # pragma: no cover - demo gate must keep this unreached
        raise AssertionError(f"the public demo must not broadcast: {kw}")

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 0


async def test_sweep_stays_silent_for_an_identity_only_demo(db_session, monkeypatch):
    """A local demo config gets the same guard even without an automatic reset schedule."""
    import app.push as push_mod
    from app.models import DeploymentConfig

    monkeypatch.setattr(push_mod.settings, "demo_reset_seconds", 0)
    monkeypatch.setattr(push_mod.settings, "demo_reset_cron", "")
    db_session.add(DeploymentConfig(id=1, config_json={"identity": {"demoMode": True}}))
    await db_session.commit()

    async def fake_broadcast(_db, **kw):  # pragma: no cover - demo gate must keep this unreached
        raise AssertionError(f"an identity-only demo must not broadcast: {kw}")

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 0


def _sweep_fixture(rnd, n: int) -> tuple[dict, list]:
    """One random Einsatz for the selection proof below: Trupps in every phase, Wiedervorlagen with
    their snoozes and Erledigt, malformed and non-object Verlauf rows, and pre-migration blob rows
    that the Verlauf partly holds too."""
    at = lambda m: f"2026-07-02T{13 + m // 60:02d}:{m % 60:02d}:00Z"  # noqa: E731
    trupps = [
        trupp(
            f"t{i}",
            rnd.choice([None, at(rnd.randrange(60, 70))]),
            status=rnd.choice(["aktiv", "rueckzug", "raus", "angemeldet"]),
            **rnd.choice(
                [
                    {},
                    {"kind": "einfach"},
                    {"lastPressureBar": rnd.choice([40, 90, 200]), "lastPressureTime": at(rnd.randrange(60, 70))},
                    {"notfallAt": at(65), "removedAt": rnd.choice([None, at(66)])},
                    {"exitTime": at(66)},
                ]
            ),
        )
        for i in range(rnd.randrange(4))
    ]
    rows: list = []
    for i in range(rnd.randrange(12)):
        rid = f"r{rnd.randrange(4)}"
        rows.append(
            rnd.choice(
                [
                    {"id": f"j{n}-{i}", "text": "Lage"},
                    {
                        "id": f"j{n}-{i}",
                        "text": "WV",
                        "reminder": {"op": "created", "id": rid, "dueAt": at(rnd.randrange(50, 80))},
                    },
                    {"id": f"j{n}-{i}", "reminder": {"op": "snoozed", "id": rid, "dueAt": at(rnd.randrange(50, 80))}},
                    {"id": f"j{n}-{i}", "reminder": {"op": rnd.choice(["snoozed", "done"]), "id": rid}},
                    {"id": f"j{n}-{i}", "reminder": rnd.choice([None, {}, "x", {"op": "created"}])},
                    rnd.choice(["reminder", ["reminder"], 7]),
                ]
            )
        )
    # the pre-migration blob, newest first: some ids the Verlauf holds too (a plain row there hides it)
    timeline = [
        {
            **rnd.choice([r for r in rows if isinstance(r, dict)] or [{}]),
            "id": rnd.choice([f"j{n}-0", f"j{n}-1", f"b{n}-{i}"]),
        }
        | rnd.choice(
            [{}, {"reminder": {}}, {"reminder": {"op": "created", "id": f"b{i}", "dueAt": at(rnd.randrange(50, 80))}}]
        )
        for i in range(rnd.choice([0, 0, 3]))
    ]
    workspace = rnd.choice(
        [
            {
                "trupps": trupps,
                "settings": rnd.choice([{}, {"contactIntervalMin": 2}]),
                "timeline": timeline,
                "objects": [1] * 50,
            },
            {"trupps": trupps},
            {"trupps": None, "timeline": "x"},
            ["trupps"],
        ]
    )
    incident = {
        "status": rnd.choice(["offen", "in_arbeit", "abgeschlossen"]),
        "is_archived": rnd.random() < 0.15,
        "is_exercise": rnd.random() < 0.15,
        "closed_at": rnd.choice([None, datetime.fromisoformat(at(rnd.randrange(50, 80)))]),
        "map_workspace_json": workspace,
    }
    return incident, rows


async def test_the_sweep_selects_what_it_did_from_whole_rows(db_session, caplog):
    """⚠️ The sweep reads slices, not the blob and the whole Verlauf (sweep 03.12.2026). It must find
    the SAME due Trupps and Wiedervorlagen, with the same skipped-row warnings, as the whole-row read
    it replaced – which the reference below keeps verbatim – over many random Einsätze and clocks."""
    import random

    from app.models import Incident, JournalEntry
    from app.push import _reminder_rows, _sweep_incidents

    rnd = random.Random(20261204)
    for n in range(60):
        fields, rows = _sweep_fixture(rnd, n)
        inc = Incident(title=f"E{n}", source="manual", **fields)
        db_session.add(inc)
        await db_session.flush()
        for seq, row in enumerate(rows, 1):
            client_id = row["id"] if isinstance(row, dict) else f"x{n}-{seq}"
            db_session.add(JournalEntry(incident_id=inc.id, client_id=client_id, seq=seq, row_json=row))
    await db_session.commit()

    async def whole_rows() -> dict:
        """The sweep's read before the slices, verbatim: the whole Incident and every Verlauf row."""
        out = {}
        found = await db_session.execute(
            select(Incident).where(Incident.is_archived.is_(False), Incident.is_exercise.is_(False))
        )
        for inc in found.scalars():
            ws = inc.map_workspace_json
            ws = ws if isinstance(ws, dict) else {}
            rows = [
                r.row_json
                for r in (
                    await db_session.execute(
                        select(JournalEntry).where(JournalEntry.incident_id == inc.id).order_by(JournalEntry.seq.asc())
                    )
                ).scalars()
            ]
            legacy = ws.get("timeline")
            legacy = list(reversed(legacy)) if isinstance(legacy, list) else []
            rows = [r for r in rows if isinstance(r, dict)]
            seen = {r.get("id") for r in rows if isinstance(r.get("id"), str)}
            rows.extend(
                r for r in legacy if isinstance(r, dict) and isinstance(r.get("id"), str) and r["id"] not in seen
            )
            out[inc.id] = (inc.is_open, inc.closed_at.isoformat() if inc.closed_at else None, ws, rows)
        return out

    def due(found: dict, now: float) -> dict:
        return {
            inc_id: (due_trupps(ws, {}, now) if is_open else [], due_reminders(rows, now, closed_at))
            for inc_id, (is_open, closed_at, ws, rows) in found.items()
        }

    old = await whole_rows()
    new = {
        i.id: (
            i.is_open,
            i.closed_at.isoformat() if i.closed_at else None,
            i.workspace,
            await _reminder_rows(db_session, i),
        )
        for i in await _sweep_incidents(db_session)
    }
    assert new.keys() == old.keys() and len(new) > 20
    for now in (ms(f"2026-07-02T{h}:00+00:00") for h in ("13:55", "14:05", "14:10", "14:30", "15:00")):
        caplog.clear()
        expected = due(old, now)
        old_warnings = caplog.messages[:]
        caplog.clear()
        assert due(new, now) == expected
        assert sorted(caplog.messages) == sorted(old_warnings)
    # the fixtures reach every branch the comparison is about
    assert any(t for t, _ in expected.values()) and any(r for _, r in expected.values()) and old_warnings
    assert any(len(rows) > len(i[3]) for rows, i in ((o[3], new[k]) for k, o in old.items()))


async def test_a_snooze_saved_during_the_atemschutz_push_counts(db_session, monkeypatch):
    """The Verlauf is read after the Einsatz's Atemschutz pushes, which can take up to their
    deadline: a Wiedervorlage snoozed meanwhile is not pushed as due."""
    import app.push as push_mod
    from app.models import Incident, JournalEntry

    push_mod._notified.clear()
    inc = Incident(
        title="Zimmerbrand",
        source="manual",
        status="offen",
        is_archived=False,
        map_workspace_json={"trupps": [trupp("a", "2026-07-02T14:03:00Z")]},
    )
    db_session.add(inc)
    await db_session.flush()
    created = {"op": "created", "id": "r1", "dueAt": "2026-07-02T14:05:00Z"}
    db_session.add(
        JournalEntry(
            incident_id=inc.id, client_id="j1", seq=1, row_json={"id": "j1", "text": "WV", "reminder": created}
        )
    )
    await db_session.commit()
    tags: list[str] = []

    async def fake_broadcast(db, **kw):
        tags.append(kw["tag"])
        if kw["tag"] == "atemschutz-a":
            snoozed = {"op": "snoozed", "id": "r1", "dueAt": "2026-07-02T15:00:00Z"}
            db.add(JournalEntry(incident_id=inc.id, client_id="j2", seq=2, row_json={"id": "j2", "reminder": snoozed}))
            await db.flush()
        return 1

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    assert await push_mod.check_and_push(db_session, NOW) == 1
    assert tags == ["atemschutz-a"]


async def test_subscription_endpoints(client, editor, viewer, monkeypatch):
    # Registration resolves the endpoint host (app/api/push.py · resolve=True); answer for the
    # resolver so nothing leaves the machine. The host itself must be a known push service now
    # (SEC-09), so use a real fcm endpoint rather than an arbitrary placeholder.
    from app import egress

    monkeypatch.setattr(egress, "_resolved_addresses", lambda host: ["93.184.216.34"])
    login = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert login.status_code == 200

    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/abc", "keys": {"p256dh": "k1", "auth": "a1"}}
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201
    # re-subscribing the same endpoint upserts (no duplicate-key error)
    sub["keys"]["p256dh"] = "k2"
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201

    r = await client.get("/api/push/vapid-key")
    assert r.status_code == 200
    assert r.json()["enabled"] is False  # no VAPID keys in the test env
    assert r.json()["native"] is False  # and no Firebase account

    assert (await client.request("DELETE", "/api/push/subscriptions", json=sub)).status_code == 204


async def test_signing_out_drops_this_devices_registration_only(client, editor, db_session, monkeypatch):
    # «Abmelden» (src/lib/push · forgetPushRegistration) removes the row of THIS browser's
    # endpoint before the logout; the same account's other devices keep ringing.
    from app import egress
    from app.models import PushSubscription

    monkeypatch.setattr(egress, "_resolved_addresses", lambda host: ["93.184.216.34"])
    login = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert login.status_code == 200
    tablet = {"endpoint": "https://fcm.googleapis.com/fcm/send/tablet", "keys": {"p256dh": "k1", "auth": "a1"}}
    phone = {"endpoint": "https://fcm.googleapis.com/fcm/send/phone", "keys": {"p256dh": "k2", "auth": "a2"}}
    for sub in (tablet, phone):
        assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201

    assert (await client.request("DELETE", "/api/push/subscriptions", json=tablet)).status_code == 204
    assert (await client.post("/api/auth/logout")).status_code == 200

    left = (await db_session.execute(select(PushSubscription.endpoint))).scalars().all()
    assert left == [phone["endpoint"]]


async def test_push_endpoints_require_auth(client):
    assert (await client.get("/api/push/vapid-key")).status_code == 401
    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/x", "keys": {"p256dh": "k", "auth": "a"}}
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 401


# ---------------------------------------------------------------------------------------
# sender: broadcast + dead-endpoint pruning (webpush mocked — no network)
# ---------------------------------------------------------------------------------------


def _add_sub(db, endpoint: str):
    from app.models import PushSubscription

    db.add(PushSubscription(endpoint=endpoint, p256dh="k", auth="a"))


async def _endpoints(db) -> list[str]:
    from app.models import PushSubscription

    rows = (await db.execute(select(PushSubscription))).scalars()
    return sorted(s.endpoint for s in rows)


class TestBroadcast:
    async def test_sends_to_all_and_prunes_gone_endpoints(self, db_session, monkeypatch):
        import pywebpush

        from app.push import broadcast

        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/ok")
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/gone")
        await db_session.commit()

        delivered: list[str] = []

        def fake_webpush(subscription_info, **_kw):
            if "gone" in subscription_info["endpoint"]:
                raise pywebpush.WebPushException("gone", response=SimpleNamespace(status_code=410))
            delivered.append(subscription_info["endpoint"])

        monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
        sent = await broadcast(db_session, title="T", body="B", tag="t", target="")
        assert sent == 1
        assert delivered == ["https://fcm.googleapis.com/fcm/send/ok"]
        # the 410 endpoint is deleted, the live one kept
        assert await _endpoints(db_session) == ["https://fcm.googleapis.com/fcm/send/ok"]

    async def test_a_hung_endpoint_gets_a_timeout_and_does_not_stall_the_others(self, db_session, monkeypatch):
        """
        The alarm path awaits this inline (api/alarms.py, api/divera.py), so a push service
        that accepts the connection and then never answers used to hang the ALARM — pywebpush
        passes timeout=None to requests by default, i.e. wait forever.
        """
        import pywebpush

        from app.push import PUSH_TIMEOUT_SECONDS, broadcast

        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/a")
        await db_session.commit()

        seen: list[float | None] = []

        def fake_webpush(subscription_info, **kw):
            seen.append(kw.get("timeout"))

        monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
        await broadcast(db_session, title="T", body="B", tag="t", target="")
        assert seen == [PUSH_TIMEOUT_SECONDS], "every send must carry a finite timeout"

    async def test_slow_endpoints_are_sent_concurrently(self, db_session, monkeypatch):
        """
        Sequentially, N unreachable endpoints cost N x the timeout — twenty devices and one
        dead push service meant minutes of hanging on the alarm-intake path. Fanned out, the
        sweep costs one timeout no matter how many are unreachable.
        """
        import time

        import pywebpush

        from app.push import broadcast

        for i in range(5):
            _add_sub(db_session, f"https://fcm.googleapis.com/fcm/send/slow{i}")
        await db_session.commit()

        def fake_webpush(subscription_info, **_kw):
            time.sleep(0.2)  # stands in for a push service that is slow to answer

        monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
        started = time.monotonic()
        await broadcast(db_session, title="T", body="B", tag="t", target="")
        elapsed = time.monotonic() - started

        # Sequential would be ~1.0s; concurrent is ~0.2s. The bound is deliberately loose —
        # this asserts "not serialised", not a performance number.
        assert elapsed < 0.7, f"sends look serialised ({elapsed:.2f}s for 5 x 0.2s)"
        assert await _endpoints(db_session) == [f"https://fcm.googleapis.com/fcm/send/slow{i}" for i in range(5)]

    async def test_transient_failure_keeps_the_subscription(self, db_session, monkeypatch):
        import pywebpush

        import app.push as push_mod

        push_mod._notified.clear()
        push_mod._delivered.clear()
        push_mod._broadcast_tasks.clear()
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/flaky")
        await db_session.commit()

        def fake_webpush(subscription_info, **_kw):
            raise pywebpush.WebPushException("busy", response=SimpleNamespace(status_code=503))

        monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
        push_mod._notified["az:x"] = NOW  # _should_send would have set this before broadcast
        sent = await push_mod.broadcast(db_session, title="T", body="B", tag="t", target="", dedup_key="az:x")

        # The row survives (a 503 is not a gone endpoint)…
        assert await _endpoints(db_session) == ["https://fcm.googleapis.com/fcm/send/flaky"]
        assert sent == 0  # a transient failure is NOT a delivery
        # …and, crucially, the flaky endpoint is NOT recorded delivered and the crossing is
        # re-armed, so the next sweep retries it instead of suppressing it for a whole window.
        assert "https://fcm.googleapis.com/fcm/send/flaky" not in push_mod._delivered.get("az:x", set())
        assert "az:x" not in push_mod._notified  # re-armed for the retry

    async def test_happy_path_returns_full_count_and_keeps_the_crossing_armed(self, db_session, monkeypatch):
        """Every send lands within the deadline: the full count comes back, all recipients are
        recorded delivered, and the renotify key is NOT re-armed — the crossing is done for the
        window."""
        import pywebpush

        import app.push as push_mod

        push_mod._notified.clear()
        push_mod._delivered.clear()
        push_mod._broadcast_tasks.clear()
        for i in range(3):
            _add_sub(db_session, f"https://fcm.googleapis.com/fcm/send/ok{i}")
        await db_session.commit()

        monkeypatch.setattr(pywebpush, "webpush", lambda subscription_info, **_kw: None)
        push_mod._notified["az:x"] = NOW  # _should_send would have set this before broadcast
        sent = await push_mod.broadcast(db_session, title="T", body="B", tag="t", target="", dedup_key="az:x")

        assert sent == 3
        assert push_mod._delivered["az:x"] == {f"https://fcm.googleapis.com/fcm/send/ok{i}" for i in range(3)}
        assert push_mod._notified.get("az:x") == NOW  # not re-armed: nobody was left outstanding

    async def test_deadline_returns_completed_count_and_rearms_the_outstanding_crossing(self, db_session, monkeypatch):
        """The SEC-09 fix. One send finishes; one is still running when the deadline hits. The
        broadcast returns the count that actually LANDED (not 0), leaves the outstanding recipient
        out of the delivered ledger, and re-arms the crossing so the next sweep retries it. The
        still-running send is not cancelled — it finishes and records itself, so a later sweep
        will not deliver it twice."""
        import asyncio
        import threading

        import pywebpush

        import app.push as push_mod

        push_mod._notified.clear()
        push_mod._delivered.clear()
        push_mod._broadcast_tasks.clear()
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/fast")
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/slow")
        await db_session.commit()

        release = threading.Event()
        delivered: list[str] = []

        def fake_webpush(subscription_info, **_kw):
            ep = subscription_info["endpoint"]
            if "slow" in ep:
                release.wait(5)  # still running when the deadline fires
            delivered.append(ep)

        monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
        monkeypatch.setattr(push_mod, "BROADCAST_DEADLINE_SECONDS", 0.3)
        push_mod._notified["az:x"] = NOW  # _should_send marked the crossing before broadcast

        sent = await push_mod.broadcast(db_session, title="T", body="B", tag="t", target="", dedup_key="az:x")

        # only the fast send landed before the deadline — reported, not swallowed as 0
        assert sent == 1
        assert delivered == ["https://fcm.googleapis.com/fcm/send/fast"]
        # the outstanding recipient is not recorded, and the crossing is re-armed for a retry
        assert push_mod._delivered["az:x"] == {"https://fcm.googleapis.com/fcm/send/fast"}
        assert "az:x" not in push_mod._notified

        # let the still-running send finish: it records itself even though the deadline passed
        outstanding = tuple(push_mod._broadcast_tasks)
        release.set()
        await asyncio.gather(*outstanding)
        assert push_mod._delivered["az:x"] == {
            "https://fcm.googleapis.com/fcm/send/fast",
            "https://fcm.googleapis.com/fcm/send/slow",
        }

    async def test_a_recorded_recipient_is_not_delivered_twice_on_the_next_round(self, db_session, monkeypatch):
        """Completion tracking prevents duplication: a browser already reached this renotify round
        is skipped on the next sweep, so the alarm is not pushed to it a second time."""
        import pywebpush

        import app.push as push_mod

        push_mod._notified.clear()
        push_mod._delivered.clear()
        push_mod._broadcast_tasks.clear()
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/a")
        _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/b")
        await db_session.commit()

        delivered: list[str] = []
        monkeypatch.setattr(
            pywebpush, "webpush", lambda subscription_info, **_kw: delivered.append(subscription_info["endpoint"])
        )

        push_mod._notified["az:x"] = NOW
        first = await push_mod.broadcast(db_session, title="T", body="B", tag="t", target="", dedup_key="az:x")
        assert first == 2
        assert sorted(delivered) == [
            "https://fcm.googleapis.com/fcm/send/a",
            "https://fcm.googleapis.com/fcm/send/b",
        ]

        # same crossing, same round (renotify window not elapsed): both already reached → no re-send
        second = await push_mod.broadcast(db_session, title="T", body="B", tag="t", target="", dedup_key="az:x")
        assert second == 0
        assert len(delivered) == 2  # nobody pushed a second time


async def test_sweep_re_arms_a_partly_delivered_crossing_then_does_not_duplicate(db_session, monkeypatch):
    """End to end over check_and_push: a sweep whose broadcast times out with one recipient still
    in flight leaves the crossing eligible (not marked notified). Once the slow send finishes it is
    recorded, so the next sweep does not deliver to it again — the alarm reaches everyone exactly
    once."""
    import asyncio
    import threading

    import pywebpush

    import app.push as push_mod
    from app.models import DeploymentConfig, Incident

    push_mod._notified.clear()
    push_mod._delivered.clear()
    push_mod._broadcast_tasks.clear()
    monkeypatch.setattr(push_mod, "BROADCAST_DEADLINE_SECONDS", 0.3)

    db_session.add(DeploymentConfig(id=1, config_json={"doctrine": {"alarmBar": 140}}))
    db_session.add(
        Incident(
            title="Zimmerbrand",
            source="manual",
            status="offen",
            is_archived=False,
            map_workspace_json={"trupps": [trupp("a", "2026-07-02T14:03:00Z", name="Angriff 1")]},
        )
    )
    _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/fast")
    _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/slow")
    await db_session.commit()

    release = threading.Event()
    delivered: list[str] = []

    def fake_webpush(subscription_info, **_kw):
        ep = subscription_info["endpoint"]
        if "slow" in ep:
            release.wait(5)
        delivered.append(ep)

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)

    # sweep 1: the slow endpoint is still in flight at the deadline
    assert await push_mod.check_and_push(db_session, NOW) == 1
    assert delivered == ["https://fcm.googleapis.com/fcm/send/fast"]
    assert push_mod._notified == {}  # crossing re-armed — NOT left in a skip state

    # the slow send finishes in the gap before the next sweep and records itself
    outstanding = tuple(push_mod._broadcast_tasks)
    release.set()
    await asyncio.gather(*outstanding)

    # sweep 2: the crossing is eligible again, but both recipients are now delivered → no re-push
    assert await push_mod.check_and_push(db_session, NOW + 30_000) == 0
    assert sorted(delivered) == [
        "https://fcm.googleapis.com/fcm/send/fast",
        "https://fcm.googleapis.com/fcm/send/slow",
    ]  # slow delivered exactly once, fast not re-sent
    assert push_mod._notified != {}  # now that everyone is reached, the crossing is marked


# ---------------------------------------------------------------------------------------
# Divera new-alarm push (fail-closed without keys; fires once per NEW alarm)
# ---------------------------------------------------------------------------------------


async def test_notify_new_alarm_noop_without_vapid_keys(db_session, monkeypatch):
    import app.push as push_mod

    async def boom(*_a, **_kw):  # broadcast must never be reached while push is disabled
        raise AssertionError("broadcast called with push disabled")

    monkeypatch.setattr(push_mod, "broadcast", boom)
    assert await push_mod.notify_new_alarm(db_session, tag="divera-1") == 0


async def test_notify_new_alarm_broadcasts_after_the_commit_without_the_alarms_text(db_session, monkeypatch):
    import asyncio

    import app.push as push_mod
    from app.config import settings

    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")
    calls: list[dict] = []

    async def fake_broadcast(_db, **kw):
        calls.append(kw)
        return 2

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    await db_session.execute(select(1))  # the real intake has an open write transaction here
    n = await push_mod.notify_new_alarm(db_session, tag="divera-99")
    assert n == 1  # queued, but never sent before the alarm transaction commits
    assert calls == []
    await db_session.commit()
    await asyncio.gather(*tuple(push_mod._inflight))
    assert calls == [
        {
            "title": "Neuer Einsatz",
            "new_alarm": True,
            "body": "",
            "tag": "divera-99",
            "target": "divera",
            "user_ids": [],  # no editor account in this DB: nobody (see test_who_hears_which_push)
            # the dispatch waits ~2 h for a phone in Doze, marked urgent (3am sweep §1.2)
            "ttl": push_mod.NEW_ALARM_TTL_SECONDS,
            "urgency": "high",
        }
    ]


@pytest.mark.parametrize(
    ("path", "alarm", "tag"),
    [
        (
            "/api/divera/webhook",
            {"id": 4712, "title": "Zimmerbrand", "text": "Rauch im 3. OG", "address": "Teststrasse 1"},
            "divera-4712",
        ),
        (
            "/api/alarms",
            {"source": "leitstelle", "source_id": "815", "title": "Zimmerbrand", "address": "Teststrasse 1"},
            "alarm-leitstelle-815",
        ),
        (
            "/api/firehub/webhook",
            {
                "operation": {"opsID": 42, "title": "Zimmerbrand", "street": "Teststrasse 1"},
                "trigger": {"action": "start"},
            },
            "firehub-42",
        ),
    ],
    ids=["divera", "generic", "firehub"],
)
async def test_a_dispatch_push_says_neuer_einsatz_and_nothing_else(
    client, editor, db_session, monkeypatch, path, alarm, tag
):
    """Owner, 21.12.2026: the lock screen shows a notification to whoever holds the phone, so the
    Stichwort and the address stay inside the app. Every intake sends the same payload, and it
    still travels as a dispatch (~2 h, `Urgency: high`)."""
    import asyncio

    import pywebpush

    import app.alarms as alarms_mod
    import app.push as push_mod
    from app.config import settings
    from app.models import PushSubscription

    for secret in ("divera_webhook_secret", "alarm_webhook_secret"):
        monkeypatch.setattr(settings, secret, "hook-secret-123")
    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")

    async def no_geocode(_address):
        return None

    monkeypatch.setattr(alarms_mod, "geocode", no_geocode)
    db_session.add(
        PushSubscription(user_id=editor.id, endpoint="https://fcm.googleapis.com/fcm/send/editor", p256dh="k", auth="a")
    )
    await db_session.commit()
    sent: list[dict] = []

    def fake_webpush(subscription_info, data, **kw):
        sent.append({"payload": json.loads(data), "ttl": kw["ttl"], "headers": kw["headers"]})

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
    r = await client.post(f"{path}?secret=hook-secret-123", json=alarm)
    assert r.status_code in (200, 201), r.text
    await asyncio.gather(*tuple(push_mod._inflight))  # the push leaves after the commit
    assert sent == [
        {
            # the whole payload: one more field would be one more place for text
            "payload": {"title": "Neuer Einsatz", "body": "", "tag": tag, "target": None, "newAlarm": True},
            "ttl": push_mod.NEW_ALARM_TTL_SECONDS,
            "headers": {"Urgency": "high"},
        }
    ]


async def test_the_sender_drops_text_a_caller_puts_on_a_dispatch(db_session, monkeypatch):
    """The last gate: whatever a caller passes with ``new_alarm``, the alarm leaves without it."""
    import pywebpush

    import app.push as push_mod
    from app.config import settings

    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")
    _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/gate")
    await db_session.flush()
    payloads: list[dict] = []

    def fake_webpush(subscription_info, data, **_kw):
        payloads.append(json.loads(data))

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
    sent = await push_mod.broadcast(
        db_session, title="Zimmerbrand", body="Teststrasse 1", tag="divera-1", target="divera", new_alarm=True
    )
    assert sent == 1
    assert payloads == [{"title": "Neuer Einsatz", "body": "", "tag": "divera-1", "target": "divera", "newAlarm": True}]


async def test_who_hears_which_push(db_session, monkeypatch):
    """Owner's pick (22.10.2026): «Neuer Einsatz» wakes the editors, «Erinnerung fällig» the
    editors and the el; a viewer tablet and a kiosk row hear only the Atemschutz alarm."""
    import asyncio

    import pywebpush

    import app.push as push_mod
    from app.config import settings
    from app.models import Incident, JournalEntry, PushSubscription
    from tests.conftest import _make_user

    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")
    push_mod._notified.clear()
    push_mod._delivered.clear()
    base = "https://fcm.googleapis.com/fcm/send/"
    for role in ("editor", "el", "viewer"):
        user = await _make_user(db_session, username=f"push-{role}", role=role)
        db_session.add(PushSubscription(user_id=user.id, endpoint=base + role, p256dh="k", auth="a"))
    off = await _make_user(db_session, username="push-off", role="editor")
    off.is_active = False
    db_session.add(PushSubscription(user_id=off.id, endpoint=base + "inactive", p256dh="k", auth="a"))
    _add_sub(db_session, base + "kiosk")
    inc = Incident(
        title="Zimmerbrand",
        source="manual",
        status="offen",
        is_archived=False,
        map_workspace_json={"trupps": [trupp("a", "2026-07-02T14:03:00Z")]},
    )
    db_session.add(inc)
    await db_session.flush()
    row = rem_row("r1", "created", "2026-07-02T14:00:00Z")
    db_session.add(JournalEntry(incident_id=inc.id, client_id=row["id"], seq=1, row_json=row))
    await db_session.commit()

    heard: dict[str, list[str]] = {}

    def fake_webpush(subscription_info, data, **_kw):
        heard.setdefault(json.loads(data)["title"], []).append(subscription_info["endpoint"].removeprefix(base))

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
    await db_session.execute(select(1))
    await push_mod.notify_new_alarm(db_session, tag="divera-1")
    await db_session.commit()
    await asyncio.gather(*tuple(push_mod._inflight))
    await push_mod.check_and_push(db_session, NOW)

    assert {title: sorted(eps) for title, eps in heard.items()} == {
        "Neuer Einsatz": ["editor"],
        "Erinnerung fällig": ["editor", "el"],
        "Atemschutz überfällig": ["editor", "el", "kiosk", "viewer"],
    }


async def test_webhook_pushes_only_for_new_alarms(client, monkeypatch):
    import asyncio

    import app.push as push_mod
    from app.config import settings

    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")
    calls: list[dict] = []

    async def fake_broadcast(_db, **kw):
        calls.append(kw)
        return 1

    monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
    payload = {"id": 4712, "title": "Ölspur", "address": "Dorfplatz 2"}
    r = await client.post("/api/divera/webhook?secret=hook-secret-123", json=payload)
    assert r.status_code == 200 and r.json()["new"] is True
    await asyncio.gather(*tuple(push_mod._inflight))  # the push leaves after the commit
    assert [c["tag"] for c in calls] == ["divera-4712"]
    # duplicate delivery: still 200, but no second push
    r = await client.post("/api/divera/webhook?secret=hook-secret-123", json=payload)
    assert r.status_code == 200 and r.json()["new"] is False
    await asyncio.gather(*tuple(push_mod._inflight))
    assert len(calls) == 1


# ---------------------------------------------------------------------------------------
# VAPID key generation helper (uv run python -m app.gen_vapid)
# ---------------------------------------------------------------------------------------


def test_gen_vapid_emits_a_matching_urlsafe_pair():
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    from app.gen_vapid import generate

    pub, priv = generate()

    def dec(s: str) -> bytes:
        return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

    raw_pub, raw_priv = dec(pub), dec(priv)
    assert len(raw_pub) == 65 and raw_pub[0] == 0x04  # uncompressed P-256 point
    assert len(raw_priv) == 32  # raw scalar
    # the public point actually belongs to the private scalar
    key = ec.derive_private_key(int.from_bytes(raw_priv, "big"), ec.SECP256R1())
    derived = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    assert derived == raw_pub


class TestNotfallOnSave:
    """The Atemschutznotfall is pushed the moment its save commits (F1, 08.10.2026) — the 30 s
    sweep stays the fallback and shares its crossing key, so a device never gets it twice."""

    def test_changes_name_what_a_save_raised_and_ended(self):
        from app.push import notfall_changes

        n = "2026-07-02T14:08:00Z"
        before = [trupp("a", None), trupp("b", None, notfallAt=n), trupp("c", None, notfallAt=n)]
        after = [
            trupp("a", None, notfallAt=n),  # raised
            trupp("b", None),  # ended
            trupp("c", None, notfallAt=n),  # running — a re-save raises nothing
            trupp("d", None, notfallAt=n, kind="einfach"),  # raised, whatever the kind says
            trupp("e", None, notfallAt=n, removedAt=n),  # never for a card off the board
            trupp("f", None, notfallAt=n, kind="atemschut"),  # an unknown kind stays monitored (F01)
        ]
        raised, ended = notfall_changes(before, after)
        assert [a["id"] for a in raised] == ["a", "d", "f"]
        assert raised[0] == {
            "id": "a",
            "name": "Trupp a",
            "since": ms("2026-07-02T14:08:00+00:00"),
            "reason": "notfall",
        }
        assert [a["id"] for a in ended] == ["b"]
        assert notfall_changes(None, "garbage") == ([], [])

    def test_a_later_trigger_is_a_new_notfall_and_an_earlier_one_the_same_moved(self):
        # an offline device's one save carries «Notfall beendet» and a new hold; the merge of two
        # simultaneous holds only ever moves the trigger back (Astra hunt kp-front-2, 12.12.2026)
        from app.push import notfall_changes

        before = [trupp("a", None, notfallAt="2026-07-02T14:08:00Z")]
        raised, _ = notfall_changes(before, [trupp("a", None, notfallAt="2026-07-02T14:30:00Z")])
        assert "moved" not in raised[0]
        raised, _ = notfall_changes(before, [trupp("a", None, notfallAt="2026-07-02T14:07:00Z")])
        assert raised[0]["moved"] is True
        # …and the same moment spelled differently is a re-save, not a raise
        assert notfall_changes(before, [trupp("a", None, notfallAt="2026-07-02T14:08:00.000Z")]) == ([], [])

    def test_raus_ends_the_notfall_like_a_held_end(self):
        # «Raus» on a crew in a Notfall clears ``notfallAt`` in the same save (owner, 10.10.2026):
        # the server reads it exactly as a held «Notfall beendet» — one end push, and the sweep
        # no longer lists the Trupp
        from app.push import due_trupps, notfall_changes

        n = "2026-07-02T14:08:00Z"
        before = [trupp("a", "2026-07-02T14:07:00Z", notfallAt=n)]
        after = [trupp("a", "2026-07-02T14:07:00Z", status="raus", exitTime="2026-07-02T14:20:00Z")]
        raised, ended = notfall_changes(before, after)
        assert raised == []
        assert [a["id"] for a in ended] == ["a"]
        assert ended[0]["since"] == ms("2026-07-02T14:08:00+00:00")
        assert due_trupps({"trupps": after}, {}, ms("2026-07-02T14:30:00+00:00")) == []

    async def test_a_saved_notfall_is_pushed_at_once_and_the_sweep_does_not_repeat_it(
        self, client, editor, db_session, monkeypatch
    ):
        import asyncio

        import app.push as push_mod

        push_mod._notified.clear()
        monkeypatch.setattr(push_mod, "push_enabled", lambda: True)
        sent: list[dict] = []

        async def fake_committed(_factory, **kw):
            sent.append(kw)

        monkeypatch.setattr(push_mod, "_broadcast_committed", fake_committed)

        async def settle():
            await asyncio.gather(*list(push_mod._inflight))

        r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
        assert r.status_code == 200
        inc = (await client.post("/api/incidents", json={"title": "Notfall"})).json()["id"]
        base = {"id": "tr1", "name": "Keller Anna", "status": "aktiv", "entryTime": "2026-07-02T14:00:00Z"}

        async def save(t: dict) -> None:
            rev = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace_rev"]
            r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [t], "base_rev": rev})
            assert r.status_code == 200, r.text
            await settle()

        await save(base)
        assert sent == []  # no Notfall, no push
        await save({**base, "notfallAt": "2026-07-02T14:08:00Z"})
        assert len(sent) == 1
        assert sent[0]["title"] == "Atemschutz-Notfall – Keller Anna"
        assert sent[0]["target"] == "atemschutz:tr1"
        assert str(sent[0]["incident_id"]) == inc
        assert sent[0]["dedup_key"] == f"az:{inc}:tr1:{ms('2026-07-02T14:08:00+00:00')}:notfall"
        # a re-save of the running Notfall (a Kontakt) pushes nothing more…
        await save({**base, "notfallAt": "2026-07-02T14:08:00Z", "lastContactTime": "2026-07-02T14:09:00Z"})
        assert len(sent) == 1

        # …and the sweep finds it already announced
        swept: list[dict] = []

        async def fake_broadcast(_db, **kw):
            swept.append(kw)
            return 1

        monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
        await push_mod.check_and_push(db_session)
        assert swept == []

        # two devices held at once: the merge moves the trigger to the EARLIER hold — the same
        # Notfall, never announced twice, and its new key is claimed against the sweep too
        await save({**base, "notfallAt": "2026-07-02T14:07:58Z"})
        assert len(sent) == 1
        await push_mod.check_and_push(db_session)
        assert swept == []

        # «Notfall beendet» once, replacing the tray entry, with no sweep ledger behind it
        await save(base)
        assert len(sent) == 2
        assert sent[1]["title"] == "Notfall beendet – Keller Anna"
        assert sent[1]["tag"] == "atemschutz-tr1"
        assert sent[1]["dedup_key"] is None
        await save(base)
        assert len(sent) == 2

    async def test_undo_of_the_end_pushes_the_notfall_again_at_once(self, client, editor, db_session, monkeypatch):
        # ↶ on «Notfall beendet» (or on the «Raus» that ended it) restores the ORIGINAL notfallAt:
        # the re-raise must push at once and take the tray entry back from «beendet» — and a second
        # end after it says «beendet» again (review of #300)
        import asyncio

        import app.push as push_mod

        push_mod._notified.clear()
        monkeypatch.setattr(push_mod, "push_enabled", lambda: True)
        sent: list[dict] = []

        async def fake_committed(_factory, **kw):
            sent.append(kw)

        monkeypatch.setattr(push_mod, "_broadcast_committed", fake_committed)
        r = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
        assert r.status_code == 200
        inc = (await client.post("/api/incidents", json={"title": "Notfall"})).json()["id"]
        base = {"id": "tr1", "name": "Keller Anna", "status": "aktiv", "entryTime": "2026-07-02T14:00:00Z"}
        raised = {**base, "notfallAt": "2026-07-02T14:08:00Z"}

        async def save(t: dict) -> None:
            rev = (await client.get(f"/api/incidents/{inc}/workspace")).json()["workspace_rev"]
            r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [t], "base_rev": rev})
            assert r.status_code == 200, r.text
            await asyncio.gather(*list(push_mod._inflight))

        await save(raised)
        out = {**base, "status": "raus", "exitTime": "2026-07-02T14:20:00Z"}
        await save(out)  # «Raus» ended it
        await save(raised)  # ↶: back inside, the same Notfall with its original clock
        await save(out)  # …and out again
        assert [m["title"] for m in sent] == [
            "Atemschutz-Notfall – Keller Anna",
            "Notfall beendet – Keller Anna",
            "Atemschutz-Notfall – Keller Anna",
            "Notfall beendet – Keller Anna",
        ]
        assert {m["tag"] for m in sent} == {"atemschutz-tr1"}

        # the sweep, meanwhile, never announces a Notfall twice: re-raised and left running, the
        # immediate push has claimed the key again
        await save(raised)
        swept: list[dict] = []

        async def fake_broadcast(_db, **kw):
            swept.append(kw)
            return 1

        monkeypatch.setattr(push_mod, "broadcast", fake_broadcast)
        await push_mod.check_and_push(db_session)
        assert swept == []

    async def test_a_closed_einsatz_is_not_pushed_on_save(self, db_session, monkeypatch):
        import app.push as push_mod

        monkeypatch.setattr(push_mod, "push_enabled", lambda: True)
        closed = SimpleNamespace(id="i1", is_exercise=False, is_open=False)
        after = [trupp("a", None, notfallAt="2026-07-02T14:08:00Z")]
        assert await push_mod.notify_notfall_changes(db_session, closed, [trupp("a", None)], after) == 0

    async def test_an_uebung_is_not_pushed_on_save_either(self, client, editor, monkeypatch):
        import app.push as push_mod

        push_mod._notified.clear()
        monkeypatch.setattr(push_mod, "push_enabled", lambda: True)
        sent: list[dict] = []

        async def fake_committed(_factory, **kw):
            sent.append(kw)

        monkeypatch.setattr(push_mod, "_broadcast_committed", fake_committed)
        await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
        inc = (await client.post("/api/incidents", json={"title": "Übung", "is_exercise": True})).json()["id"]
        t = {"id": "tr1", "name": "Keller Anna", "status": "aktiv", "notfallAt": "2026-07-02T14:08:00Z"}
        r = await client.put(f"/api/incidents/{inc}/workspace/trupps", json={"trupps": [t], "base_rev": 0})
        assert r.status_code == 200, r.text
        assert sent == []


# ---------------------------------------------------------------------------------------
# delivery hints, session-less renewal, «Testalarm senden» (3am sweep §1, 23.10.2026)
# ---------------------------------------------------------------------------------------


async def test_delivery_hints_reach_the_push_service(db_session, monkeypatch):
    """«Neuer Einsatz» asks the push service for ~2 h and `Urgency: high`; a sweep's re-notify keeps
    the short default and no urgency header — a phone briefly out of coverage still hears the
    dispatch, while a stale «überfällig» is not stacked up by the hour."""
    import pywebpush

    import app.push as push_mod
    from app.config import settings

    monkeypatch.setattr(settings, "vapid_private_key", "priv")
    monkeypatch.setattr(settings, "vapid_public_key", "pub")
    _add_sub(db_session, "https://fcm.googleapis.com/fcm/send/hints")
    await db_session.flush()
    seen: list[dict] = []

    def fake_webpush(subscription_info, **kw):
        seen.append(kw)

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
    await push_mod.broadcast(
        db_session,
        title="Neuer Einsatz",
        body="b",
        tag="divera-1",
        target="divera",
        new_alarm=True,
        ttl=push_mod.NEW_ALARM_TTL_SECONDS,
        urgency=push_mod.NEW_ALARM_URGENCY,
    )
    await push_mod.broadcast(db_session, title="Atemschutz", body="b", tag="atemschutz-1", target="atemschutz")
    assert [(k["ttl"], k["headers"]) for k in seen] == [(7200, {"Urgency": "high"}), (120, None)]
    assert [json.loads(k["data"]).get("newAlarm", False) for k in seen] == [True, False]


async def test_renew_without_a_session_takes_the_subscription_as_its_credential(
    client, editor, db_session, monkeypatch
):
    from datetime import UTC, datetime, timedelta

    from app import egress
    from app.models import PushSubscription

    monkeypatch.setattr(egress, "_resolved_addresses", lambda host: ["93.184.216.34"])
    login = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert login.status_code == 200
    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/renew", "keys": {"p256dh": "k1", "auth": "a1"}}
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201
    # age the row: five months old, still inside the TTL but about to fall out of it
    old = datetime.now(UTC) - timedelta(days=150)
    row = (
        await db_session.execute(select(PushSubscription).where(PushSubscription.endpoint == sub["endpoint"]))
    ).scalar_one()
    row.created_at = old
    await db_session.commit()

    client.cookies.clear()  # the session is gone — exactly the case the route exists for
    assert (await client.get("/api/auth/me")).status_code == 401
    wrong = {"endpoint": sub["endpoint"], "keys": {"p256dh": "k1", "auth": "nope"}}
    assert (await client.post("/api/push/subscriptions/renew", json=wrong)).status_code == 404
    unknown = {"endpoint": "https://fcm.googleapis.com/fcm/send/other", "keys": sub["keys"]}
    assert (await client.post("/api/push/subscriptions/renew", json=unknown)).status_code == 404
    r = await client.post("/api/push/subscriptions/renew", json=sub)
    assert r.status_code == 200, r.text
    await db_session.refresh(row)
    assert row.created_at > old + timedelta(days=100)
    assert row.user_id == editor.id  # the owner never changes


@pytest.mark.parametrize("field", ["p256dh", "auth"])
async def test_renew_rejects_unicode_credentials_without_an_error(client, db_session, field):
    from app.models import PushSubscription

    endpoint = "https://fcm.googleapis.com/fcm/send/unicode-renew"
    db_session.add(PushSubscription(endpoint=endpoint, p256dh="key", auth="auth"))
    await db_session.commit()
    keys = {"p256dh": "key", "auth": "auth"}
    keys[field] = "é"
    response = await client.post("/api/push/subscriptions/renew", json={"endpoint": endpoint, "keys": keys})
    assert response.status_code == 404


@pytest.fixture
def testalarm_due(monkeypatch) -> asyncio.Event:
    """Ends the ten seconds a Testalarm waits, when the test says so."""
    from app.api.push import TEST_PUSH_DELAY_SECONDS

    due, sleep = asyncio.Event(), asyncio.sleep
    monkeypatch.setattr(asyncio, "sleep", lambda s: due.wait() if s == TEST_PUSH_DELAY_SECONDS else sleep(s))
    return due


async def test_testalarm_goes_to_the_callers_own_registration_only(client, editor, viewer, monkeypatch, testalarm_due):
    import app.api.push as api_push
    from app import egress

    monkeypatch.setattr(egress, "_resolved_addresses", lambda host: ["93.184.216.34"])
    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/test1", "keys": {"p256dh": "k1", "auth": "a1"}}
    login = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert login.status_code == 200
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201

    # no VAPID pair in the test env → the button is told so, nothing is sent
    assert (await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})).status_code == 409

    monkeypatch.setattr(api_push, "push_enabled", lambda: True)
    sent: list[tuple[dict, dict]] = []

    def fake_send(row, payload, **kw):
        sent.append((row, kw))
        bodies.append(json.loads(payload)["body"])
        return "accepted"

    bodies: list[str] = []
    monkeypatch.setattr(api_push, "_send_one", fake_send)
    api_push._tests.clear()

    async def sent_out() -> None:
        testalarm_due.set()
        await asyncio.gather(*api_push._test_tasks)
        testalarm_due.clear()

    async def result(endpoint: str) -> str:
        return (await client.post("/api/push/test/result", json={"endpoint": endpoint})).json()["outcome"]

    assert await result(sub["endpoint"]) == "none"
    # the answer comes before the push: the person locks the phone in between (owner, 24.12.2026)
    r = await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})
    assert r.status_code == 200 and r.json() == {"ok": True, "outcome": "scheduled", "delay_seconds": 10}
    assert await result(sub["endpoint"]) == "scheduled" and sent == []
    await sent_out()
    assert await result(sub["endpoint"]) == "accepted"
    assert sent[0][0]["endpoint"] == sub["endpoint"] and sent[0][1] == {"urgency": "high"}
    assert bodies == ["Dieses Gerät bekommt Alarme von KP Front."]
    # a second tap inside the minute is refused, not sent
    assert (await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})).status_code == 429
    assert len(sent) == 1

    # another login cannot ring this phone, even knowing its endpoint
    client.cookies.clear()
    login = await client.post("/api/auth/login", json={"user_id": str(viewer.id), "pin": "135790"})
    assert login.status_code == 200
    assert (await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})).status_code == 404
    assert len(sent) == 1

    # …and a login «Neuer Einsatz» does not wake is not promised it (rare-user round M2)
    sub2 = {"endpoint": "https://fcm.googleapis.com/fcm/send/test2", "keys": {"p256dh": "k2", "auth": "a2"}}
    assert (await client.post("/api/push/subscriptions", json=sub2)).status_code == 201
    assert (await client.post("/api/push/test", json={"endpoint": sub2["endpoint"]})).status_code == 200
    await sent_out()
    assert bodies[-1] == "Dieses Gerät bekommt Atemschutz-Alarme von KP Front – keinen «Neuer Einsatz»."

    # signed out (or switched off) while it waited: nothing is sent to this device any more
    api_push._tests.clear()
    assert (await client.post("/api/push/test", json={"endpoint": sub2["endpoint"]})).status_code == 200
    assert (await client.request("DELETE", "/api/push/subscriptions", json=sub2)).status_code == 204
    await sent_out()
    assert await result(sub2["endpoint"]) == "none" and len(sent) == 2


async def test_testalarm_prunes_a_dead_registration(client, db_session, editor, monkeypatch, testalarm_due):
    import app.api.push as api_push
    from app import egress

    monkeypatch.setattr(egress, "_resolved_addresses", lambda host: ["93.184.216.34"])
    monkeypatch.setattr(api_push, "push_enabled", lambda: True)
    asked, answer = threading.Event(), threading.Event()  # the push service answers when the test lets it

    def gone(*_a, **_kw):
        asked.set()
        answer.wait(10)
        return "gone"

    monkeypatch.setattr(api_push, "_send_one", gone)
    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/dead", "keys": {"p256dh": "k", "auth": "a"}}
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert (await client.post("/api/push/subscriptions", json=sub)).status_code == 201

    testalarm_due.set()
    assert (await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})).status_code == 200
    # the browser registers anew under the same endpoint while the push service still looks at the old
    # keys: its «gone» is about those, the new registration stays
    await asyncio.to_thread(asked.wait, 10)
    anew = {**sub, "keys": {"p256dh": "k2", "auth": "a2"}}
    assert (await client.post("/api/push/subscriptions", json=anew)).status_code == 201
    answer.set()
    await asyncio.gather(*api_push._test_tasks)
    assert await _endpoints(db_session) == [sub["endpoint"]]

    api_push._tests.clear()
    assert (await client.post("/api/push/test", json={"endpoint": sub["endpoint"]})).status_code == 200
    await asyncio.gather(*api_push._test_tasks)

    # the app reads «gone» and registers the browser anew (src/lib/push.ts · sendTestPush)
    r = await client.post("/api/push/test/result", json={"endpoint": sub["endpoint"]})
    assert r.json() == {"outcome": "gone"}
    assert await _endpoints(db_session) == []


# ---------------------------------------------------------------------------------------
# _send_one: only a dead endpoint or unusable keys prune a subscription
# ---------------------------------------------------------------------------------------


def _real_keys() -> dict[str, str]:
    """A browser-shaped subscription key pair (P-256 point + 16-byte auth secret)."""
    import base64
    import os

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec

    point = (
        ec.generate_private_key(ec.SECP256R1())
        .public_key()
        .public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    )
    b64 = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b"=").decode()  # noqa: E731
    return {"p256dh": b64(point), "auth": b64(os.urandom(16))}


@pytest.mark.parametrize(
    "error",
    [
        pytest.param(lambda: __import__("requests").exceptions.ConnectTimeout("timed out"), id="timeout"),
        pytest.param(lambda: __import__("requests").exceptions.ConnectionError("DNS failure"), id="connection"),
        pytest.param(lambda: __import__("pywebpush").WebPushException("no response"), id="webpush-no-response"),
    ],
)
def test_a_network_failure_is_retried_not_pruned(monkeypatch, error):
    """A push service we could not reach says nothing about the subscription. Pruning on it
    silently unsubscribed a device after one bad network moment, and it never heard an alarm again."""
    import pywebpush

    from app.push import _send_one

    def fake_webpush(**_kw):
        raise error()

    monkeypatch.setattr(pywebpush, "webpush", fake_webpush)
    assert _send_one({"endpoint": "https://fcm.googleapis.com/fcm/send/x", **_real_keys()}, "{}") == "retry"


def test_unusable_subscription_keys_are_pruned():
    """Keys that are no P-256 point never decrypt anywhere: that subscription is dead."""
    from app.push import _send_one

    sub = {"endpoint": "https://fcm.googleapis.com/fcm/send/x", "p256dh": "not-a-key", "auth": "a"}
    assert _send_one(sub, "{}") == "gone"
