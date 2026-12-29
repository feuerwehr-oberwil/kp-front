"""Generic alarm intake (POST /api/alarms), Divera auto-open, auto-archive sweep.

The intake endpoint is the auto-open path for non-Divera alerting systems, so the
fail-closed contract mirrors the Divera webhook:
- no ALARM_WEBHOOK_SECRET configured → 403 (endpoint disabled);
- configured + wrong/missing secret → 401;
- configured + correct secret → an auto-opened incident, idempotent on (source, source_id).

Divera auto-open is no longer configurable (2026-08-02): a NEW pool alarm becomes an
incident with no human in the loop, always, and the pool row is marked taken. The one
remaining «no» is the split-dispatch guard. The sweep archives only auto-opened incidents
nobody ever touched.
"""

import asyncio
import json
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app import connector_state
from app import divera as divera_mod
from app.alarms import auto_archive_sweep
from app.config import settings
from app.geocode import _parse
from app.models import ConnectorState, DeploymentConfig, DiveraEmergency, Incident, JournalEntry
from app.schemas import AlarmIn, DiveraTakeBody

PAYLOAD = {
    "source": "leitstelle",
    "source_id": "E-2026-0815",
    "title": "BMA Alarm Industriestrasse",
    "address": "Industriestrasse 5",
}


INTAKE = "/api/alarms?secret=alarm-secret-123"


@pytest.fixture
def alarm_secret(monkeypatch):
    monkeypatch.setattr(settings, "alarm_webhook_secret", "alarm-secret-123")


async def _set_alarms_config(db, cfg: dict) -> None:
    row = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    if row is None:
        row = DeploymentConfig(id=1, config_json={"alarms": cfg})
        db.add(row)
    else:
        row.config_json = {**(row.config_json or {}), "alarms": cfg}
    await db.commit()


# --- generic intake -----------------------------------------------------------------


async def test_intake_fails_closed_without_configured_secret(client, monkeypatch):
    monkeypatch.setattr(settings, "alarm_webhook_secret", "")
    r = await client.post("/api/alarms", json=PAYLOAD)
    assert r.status_code == 403


async def test_intake_rejects_missing_or_wrong_secret(client, alarm_secret):
    r = await client.post("/api/alarms", json=PAYLOAD)
    assert r.status_code == 401
    r = await client.post("/api/alarms", json=PAYLOAD, headers={"X-Webhook-Secret": "nope"})
    assert r.status_code == 401


async def test_intake_creates_auto_opened_incident(client, alarm_secret, db_session):
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD)
    assert r.status_code == 201
    body = r.json()
    assert body["created"] is True

    inc = (
        await db_session.execute(
            select(Incident).where(Incident.source == "leitstelle", Incident.source_ref == "E-2026-0815")
        )
    ).scalar_one()
    assert str(inc.id) == body["incident_id"]
    assert inc.auto_opened is True
    assert inc.created_by is None
    # keyword inference kicked in (sender provided neither type nor priority)
    assert inc.type == "BMA / unechte Alarme"
    assert inc.priority == "HIGH"


async def test_intake_is_idempotent_on_source_id(client, alarm_secret, db_session):
    r1 = await client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD)
    assert r1.status_code == 201
    r2 = await client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD)
    assert r2.status_code == 200
    assert r2.json() == {"incident_id": r1.json()["incident_id"], "created": False}
    n = (await db_session.execute(select(Incident))).scalars().all()
    assert len(n) == 1


async def test_concurrent_generic_delivery_creates_one_incident(client, alarm_secret, db_session):
    """The unique-index loser gets an idempotent reply, not an IntegrityError/500."""
    first, second = await asyncio.gather(
        client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD),
        client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD),
    )

    assert sorted([first.status_code, second.status_code]) == [200, 201]
    assert first.json()["incident_id"] == second.json()["incident_id"]
    assert sorted([first.json()["created"], second.json()["created"]]) == [False, True]
    rows = (await db_session.execute(select(Incident))).scalars().all()
    assert len(rows) == 1


async def test_intake_accepts_kp_ruecks_payload(client, alarm_secret, db_session):
    """One payload has to work against both apps.

    `POST /api/alarms` exists in KP Front and KP Rück with the same path and purpose and
    took incompatible payloads: `source_id` was REQUIRED here and optional there, and
    `number` was accepted there and rejected here. A relay written against KP Rück got a
    422 from this endpoint, while the reserved-slug lists were carefully kept in sync — so
    it looked unified and was not.
    """
    payload = {"source": "leitstelle", "title": "BMA Alarm Industriestrasse", "number": "E-501"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=payload)
    assert r.status_code == 201, r.text

    incidents = (await db_session.execute(select(Incident))).scalars().all()
    assert len(incidents) == 1
    # `number` is the sender's Einsatz number: kept for search (Astra hunt kp-front-X5), never
    # an identity
    assert (incidents[0].source_ref, incidents[0].source_number) == (None, "E-501")


async def test_intake_files_a_known_einsatzart_in_our_spelling(client, alarm_secret, db_session):
    """Astra hunt kp-front-X4: KP Rück spells «BMA / Unechte Alarme»; «Alle Einsätze» split the two
    spellings into two Einsatzarten. A known one is stored as ours, an unknown one as sent."""
    for i, sent in enumerate(("BMA / Unechte Alarme", "bma_unechte_alarme", "Sturmschaden")):
        payload = {"source": "kp-rueck", "source_id": f"card-{i}", "title": "Alarm", "type": sent}
        assert (await client.post("/api/alarms?secret=alarm-secret-123", json=payload)).status_code == 201
    stored = (await db_session.execute(select(Incident.type).order_by(Incident.source_ref))).scalars().all()
    assert stored == ["BMA / unechte Alarme", "BMA / unechte Alarme", "Sturmschaden"]


# --- the hand-over of an alarm this app holds (hunt 11.12.2026, kp-front-X1) ---------------

HANDOVER = {
    "source": "kp-rueck",
    "source_id": "7d1f0c9e-0000-4000-8000-000000000142",
    "title": "Brand Dachstock",
    "number": "E-142",
    "upstream_source": "divera",
    "upstream_id": "36591264",
}


async def _handover_rows(db, incident_id) -> list[str]:
    rows = (await db.execute(select(JournalEntry).where(JournalEntry.incident_id == incident_id))).scalars().all()
    return [r.row_json["text"] for r in rows if r.row_json["text"].startswith("Von KP Rück")]


async def test_a_handover_of_a_held_divera_alarm_lands_on_its_einsatz(client, alarm_secret, db_session, monkeypatch):
    """KP Rück hands over a card that came from a Divera alarm this app opened already: no
    second Einsatz, no second «Neuer Einsatz» push, one Verlauf row – and a retry writes no second."""
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen", auto_opened=True)
    db_session.add(held)
    await db_session.commit()
    pushed: list[str] = []

    async def fake_push(db, *, tag, **_kw):
        pushed.append(tag)

    monkeypatch.setattr("app.api.alarms.notify_new_alarm", fake_push)

    for _ in range(2):
        r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
        assert r.status_code == 200, r.text
        assert r.json() == {"incident_id": str(held.id), "created": False}
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 1
    assert pushed == []
    assert await _handover_rows(db_session, held.id) == ["Von KP Rück übergeben (Einsatz E-142)"]
    # a server row: no client can retract or edit it, and the Rapport files it as one
    rows = (await db_session.execute(select(JournalEntry).where(JournalEntry.incident_id == held.id))).scalars()
    assert all(r.row_json["id"].startswith("sys") for r in rows if r.row_json["text"].startswith("Von KP Rück"))


async def test_list_keeps_each_handover_searchable_on_the_original_einsatz(
    client, alarm_secret, db_session, admin_login
):
    held = Incident(title="Brand", source="divera", source_ref=HANDOVER["upstream_id"], status="offen")
    other = Incident(title="Wasser", source="manual", status="offen")
    db_session.add_all([held, other])
    await db_session.flush()
    # Only an existing system handover can supply a legacy number. Ordinary text is private.
    for seq, (cid, text) in enumerate(
        [
            ("t123", "Von KP Rück übergeben (Einsatz 99)"),
            ("syshandover1", "Von KP Rück übergeben (Einsatz 141)"),
            ("syshandover2", "Von pager übergeben (Einsatz 44)"),
        ],
        start=1,
    ):
        db_session.add(JournalEntry(incident_id=held.id, client_id=cid, seq=seq, row_json={"text": text}))
    await db_session.commit()
    for card in (HANDOVER, HANDOVER, {**HANDOVER, "source_id": "second", "number": "143"}):
        response = await client.post("/api/alarms?secret=alarm-secret-123", json=card)
        assert response.status_code == 200

    await admin_login(client)
    for path in ("/api/incidents", "/api/incidents?archived=false"):
        rows = {row["id"]: row for row in (await client.get(path)).json()}
        original = rows[str(held.id)]
        assert original["source"] == "divera" and original["source_ref"] == HANDOVER["upstream_id"]
        assert original["source_number"] is None
        assert original["kp_rueck_numbers"] == ["141", "E-142", "143"]
        assert rows[str(other.id)]["kp_rueck_numbers"] == []


async def test_a_replayed_handover_that_opened_a_duplicate_before_lands_on_the_held_alarm(
    client, alarm_secret, db_session
):
    """Sol r1 S1: a hand-over sent before this fix opened its own Einsatz. Its replay names the
    upstream alarm now, and lands on the Einsatz that holds it, not on the duplicate."""
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    duplicate = Incident(title="Brand Dachstock", source="kp-rueck", source_ref=HANDOVER["source_id"], status="offen")
    db_session.add_all([held, duplicate])
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.json() == {"incident_id": str(held.id), "created": False}
    assert await _handover_rows(db_session, held.id) == ["Von KP Rück übergeben (Einsatz E-142)"]


async def test_a_retry_that_no_longer_names_the_upstream_alarm_lands_on_the_same_einsatz(
    client, alarm_secret, db_session
):
    """The answer to a hand-over got lost; before the retry a second alarm was merged into the
    card, so KP Rück sends no upstream pair. The retry still lands where the first one did
    (kp-rueck builder's Sol r2 S8)."""
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    db_session.add(held)
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.json() == {"incident_id": str(held.id), "created": False}
    bare = {k: v for k, v in HANDOVER.items() if not k.startswith("upstream_")}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=bare)
    assert r.status_code == 200, r.text
    assert r.json() == {"incident_id": str(held.id), "created": False}
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 1


async def test_a_retry_that_names_another_upstream_alarm_stays_on_the_first_einsatz(client, alarm_secret, db_session):
    """The answer got lost, and the card's alarm was swapped for another one this app also holds.
    The retry is the same hand-over: it stays where the first one landed (kp-rueck Sol r3 S8)."""
    first = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    other = Incident(title="Ölspur", source="divera", source_ref="36591265", status="offen")
    db_session.add_all([first, other])
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.json() == {"incident_id": str(first.id), "created": False}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "upstream_id": "36591265"})
    assert r.json() == {"incident_id": str(first.id), "created": False}
    assert await _handover_rows(db_session, other.id) == []


async def test_a_handover_without_its_own_id_still_writes_one_row(client, alarm_secret, db_session):
    """Sol r1 S6: the row id falls back to the upstream identity."""
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    db_session.add(held)
    await db_session.commit()
    payload = {k: v for k, v in HANDOVER.items() if k != "source_id"}
    for _ in range(2):
        r = await client.post("/api/alarms?secret=alarm-secret-123", json=payload)
        assert r.json() == {"incident_id": str(held.id), "created": False}
    assert await _handover_rows(db_session, held.id) == ["Von KP Rück übergeben (Einsatz E-142)"]


async def test_a_divera_id_past_the_column_range_matches_nothing(client, alarm_secret, db_session):
    """Sol r1 S5: no 500 for a numeric id the Integer column cannot hold, nor for non-ASCII digits."""
    for ref in ("99999999999999999999", "٣٦٥"):
        r = await client.post(
            "/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "source_id": ref, "upstream_id": ref}
        )
        assert r.status_code == 201, r.text


async def test_a_handover_follows_a_divera_alarm_attached_to_an_einsatz(client, alarm_secret, db_session):
    """The alarm was attached to an Einsatz opened by hand (an Übung, a split dispatch)."""
    by_hand = Incident(title="Übung", source="manual", status="offen", is_exercise=True)
    db_session.add(by_hand)
    await db_session.flush()
    db_session.add(
        DiveraEmergency(divera_id=36591264, title="Brand Dachstock", is_taken=True, taken_incident_id=by_hand.id)
    )
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.json() == {"incident_id": str(by_hand.id), "created": False}


async def test_a_handover_of_an_alarm_this_app_does_not_hold_opens_its_einsatz(client, alarm_secret, db_session):
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.status_code == 201, r.text
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert (inc.source, inc.source_ref) == ("kp-rueck", HANDOVER["source_id"])
    # the answer got lost, and meanwhile this app opened the alarm itself: the retry stays here
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    db_session.add(held)
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.json() == {"incident_id": str(inc.id), "created": False}
    assert await _handover_rows(db_session, held.id) == []


# Astra hunt wave 2 (12.12.2026), the owner: alarms are always joined – also when the hand-over
# comes FIRST and the Divera alarm reaches this app afterwards.
DIVERA_LATER = {
    "id": 36591264,
    "number": "E-2026-0142",
    "title": "Brand Dachstock",
    "address": "Dorfstrasse 3",
    "ts_create": 1_700_000_000,
    "ts_update": 1_700_000_000,
}


async def test_a_handover_before_the_divera_alarm_keeps_one_einsatz(client, alarm_secret, db_session, monkeypatch):
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    pushed: list[str] = []

    async def fake_push(db, *, tag, **_kw):
        pushed.append(tag)

    monkeypatch.setattr("app.api.alarms.notify_new_alarm", fake_push)
    monkeypatch.setattr("app.api.divera.notify_new_alarm", fake_push)
    attached: list[tuple[str, str]] = []

    async def fake_attached(db, inc, source, source_ref):
        attached.append((source, source_ref))

    monkeypatch.setattr("app.webhooks.notify_alarm_attached", fake_attached)
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.status_code == 201, r.text
    handed = r.json()["incident_id"]
    assert attached == [("divera", "36591264")]  # a milestone receiver learns the route at once
    r = await client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_LATER)
    assert r.status_code == 200, r.text
    assert [str(i.id) for i in (await db_session.execute(select(Incident))).scalars()] == [handed]
    em = (await db_session.execute(select(DiveraEmergency))).scalar_one()
    assert (em.is_taken, str(em.taken_incident_id)) == (True, handed)
    assert em.divera_number == "E-2026-0142"  # the Rapport's and the export's alarm reference
    assert pushed == [f"alarm-kp-rueck-{HANDOVER['source_id']}"]
    # the alarm's milestones follow it to the hand-over's Einsatz
    from app.alarms import incident_for_divera_alarm

    assert str((await incident_for_divera_alarm(db_session, 36591264)).id) == handed


async def test_a_handover_takes_its_alarm_out_of_the_pool(client, alarm_secret, db_session):
    """The alarm was held in the pool (another Einsatz ran). The hand-over opens its Einsatz and
    takes the pool row with it, so nobody opens the alarm a second time from the pool."""
    db_session.add(DiveraEmergency(divera_id=36591264, title="Brand Dachstock"))
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.status_code == 201, r.text
    em = (await db_session.execute(select(DiveraEmergency))).scalar_one()
    await db_session.refresh(em)
    assert (em.is_taken, str(em.taken_incident_id)) == (True, r.json()["incident_id"])


async def test_a_handover_of_a_hidden_pool_alarm_still_answers_its_link(client, alarm_secret, db_session):
    """Sol r3 S3: an editor hid the alarm from the pool, KP Rück handed it over – the Einsatz-Link
    naming that alarm leads to the hand-over's Einsatz, not to «nicht verfügbar»."""
    from app.alarms import open_pooled_alarm

    db_session.add(DiveraEmergency(divera_id=36591264, title="Brand Dachstock", is_archived=True))
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    assert r.status_code == 201, r.text
    found = await open_pooled_alarm(db_session, source="divera", ref="36591264")
    assert str(found.id) == r.json()["incident_id"]


async def test_a_divera_update_of_the_alarm_a_handover_opened_is_offered(client, alarm_secret, db_session, monkeypatch):
    """Sol r2 S1: the hand-over opened the Einsatz for the Divera alarm, so the Leitstelle's later
    correction is that Einsatz's «Alarm aktualisiert» – as for an Einsatz Divera opened."""
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 3"})
    handed = r.json()["incident_id"]
    for ts, address in ((1_700_000_000, "Dorfstrasse 3"), (1_700_000_600, "Dorfstrasse 5")):
        r = await client.post(
            "/api/divera/webhook?secret=hook-secret-123", json={**DIVERA_LATER, "ts_update": ts, "address": address}
        )
        assert r.status_code == 200, r.text
    db_session.expire_all()
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert str(inc.id) == handed
    assert [(f["field"], f["alarm"]) for f in inc.alarm_update["fields"]] == [("address", "Dorfstrasse 5")]


async def test_a_divera_id_with_leading_zeros_is_the_same_alarm(client, alarm_secret, db_session):
    held = Incident(title="Brand Dachstock", source="divera", source_ref="36591264", status="offen")
    db_session.add(held)
    await db_session.commit()
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "upstream_id": "00036591264"})
    assert r.json() == {"incident_id": str(held.id), "created": False}


async def test_half_an_upstream_identity_is_refused(client, alarm_secret):
    for half in ({"upstream_source": "divera"}, {"upstream_id": "36591264"}):
        r = await client.post("/api/alarms?secret=alarm-secret-123", json={"title": "Brand", **half})
        assert r.status_code == 422, half


async def test_intake_without_source_id_cannot_dedupe_and_says_so_by_creating_two(client, alarm_secret, db_session):
    """No id to dedupe on means no dedupe — not "dedupe against everything from this source".

    Matching on a NULL source_ref would have collapsed every id-less alarm from one sender
    into the first one ever received, which is far worse than a duplicate: the second real
    alarm of the night would silently return the first one's incident.
    """
    payload = {"source": "leitstelle", "title": "Wasser im Keller"}
    r1 = await client.post("/api/alarms?secret=alarm-secret-123", json=payload)
    r2 = await client.post("/api/alarms?secret=alarm-secret-123", json=payload)
    assert r1.status_code == 201
    assert r2.status_code == 201
    assert r1.json()["incident_id"] != r2.json()["incident_id"]
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 2


@pytest.mark.parametrize("way", ["intake", "divera", "poll", "firehub"])
@pytest.mark.parametrize(("field", "limit"), [("title", 1000), ("text", 10_000), ("address", 255)])
async def test_a_text_past_its_limit_is_cut_and_the_einsatz_still_opens(
    client, alarm_secret, db_session, monkeypatch, way, field, limit
):
    """Every way in, at the limit and one character over it."""
    if way == "firehub" and field == "text":
        pytest.skip("FireHub sends no text")
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    opened = []
    for number, length in enumerate((limit, limit + 1), start=1):
        alarm = {"title": "Brand", field: "x" * length}
        if way == "poll":
            for payload in divera_mod.parse_alarms_response(
                {"success": True, "data": {"items": {"1": {"id": number, **alarm}}}}
            ):
                await divera_mod.upsert_emergency(db_session, payload)
            await db_session.commit()
        elif way == "intake":
            await client.post(INTAKE, json={"source": "leitstelle", "source_id": str(number), **alarm})
        elif way == "divera":
            hook = {"X-Webhook-Secret": "hook-secret-123"}
            assert (
                await client.post("/api/divera/webhook", json={"id": number, **alarm}, headers=hook)
            ).status_code == 200
        else:
            sent = {"street" if key == "address" else key: value for key, value in alarm.items()}
            start = {"operation": {"opsID": number, **sent}, "trigger": {"type": "operation", "action": "start"}}
            await client.post("/api/firehub/webhook?secret=alarm-secret-123", json=start)
        # A second Divera alarm waits in the pool while the first one's Einsatz is open.
        where = DiveraEmergency.divera_id == number if way in ("divera", "poll") else Incident.source_ref == str(number)
        opened.append(
            await db_session.scalar(select(DiveraEmergency if way in ("divera", "poll") else Incident).where(where))
        )
    assert [getattr(row, field) for row in opened] == ["x" * limit, "x" * (limit - 1) + "…"]


@pytest.mark.parametrize("one", ["👨\u200d👩\u200d👧", "👍🏽", "🇨🇭", "❤\ufe0f", "a\u0308"])
async def test_a_text_is_never_cut_inside_one_character(one):
    """An emoji of several parts, a flag, an accent of its own: it stays whole or goes."""
    for before in range(255 - len(one), 256):
        address = AlarmIn(title="Brand", address="x" * before + one + "y" * 9).address
        kept = one if before + len(one) <= 254 else ""
        assert address == ("x" * min(before, 254) + kept + "…")


async def test_a_text_is_cut_after_the_clean_up():
    """What no database stores does not count towards the limit."""
    assert AlarmIn(title="Brand", address="\x00" + "x" * 255).address == "x" * 255


@pytest.mark.parametrize("identity", ["source_id", "upstream_id"])
async def test_a_long_identity_is_refused_not_cut(client, alarm_secret, db_session, identity):
    """Cut, two alarms could look like one."""
    r = await client.post(
        INTAKE, json={**PAYLOAD, "upstream_source": "divera", "upstream_id": "1", identity: "9" * 129}
    )
    assert r.status_code == 422, r.text
    assert await db_session.scalar(select(Incident)) is None


async def test_zero_coordinates_mean_no_location():
    """Divera sends lat/lng 0/0 for alarms without a location («Einrücken ins Magazin») —
    stored verbatim it centred map + weather on Null Island (nearest Swiss station:
    Grosser St. Bernhard). The payload validator and the intake guard both null it."""
    from app.schemas import DiveraWebhookPayload

    p = DiveraWebhookPayload(id=1, title="Einrücken ins Magazin", lat=0.0, lng=0.0)
    assert p.lat is None and p.lng is None
    # a real coordinate survives untouched
    p2 = DiveraWebhookPayload(id=2, title="Brand", lat=47.52, lng=7.57)
    assert p2.lat == 47.52 and p2.lng == 7.57


async def test_intake_zero_coordinate_falls_back_to_geocoder(client, alarm_secret, db_session, monkeypatch):
    """create_incident_from_alarm treats 0/0 as absent, so the address geocoder runs."""
    import app.alarms as alarms_mod

    async def fake_geocode(_addr):
        return (47.524, 7.570)

    monkeypatch.setattr(alarms_mod, "geocode", fake_geocode)
    payload = {**PAYLOAD, "source_id": "E-2026-0999", "lat": 0.0, "lng": 0.0, "address": "Bachweg 17, Musterdorf"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=payload)
    assert r.status_code == 201
    inc = (await db_session.execute(select(Incident).where(Incident.source_ref == "E-2026-0999"))).scalar_one()
    assert float(inc.lat) == 47.524
    assert float(inc.lng) == 7.570


@pytest.mark.parametrize(
    "position",
    [
        "2608000.0, 1267000.0",
        "1267000.0, 2608000.0",
        "47.5, 200.0",
        "NaN, 7.5",
        "Infinity, 7.5",
        '"", 7.5',
        '"unbekannt", ""',
        "true, 7.5",
    ],
)
@pytest.mark.parametrize("door", ["alarms", "divera", "firehub"])
async def test_a_position_that_is_not_wgs84_costs_no_alarm(
    client, alarm_secret, db_session, monkeypatch, door, position
):
    """Swiss grid metres did not fit the column (500), FireHub refused them (422): no Einsatz either
    way. The alarm comes in, and the address sets the pin."""

    async def fake_geocode(_addr):
        return (47.524, 7.570)

    monkeypatch.setattr("app.alarms.geocode", fake_geocode)
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    lat, lng = position.split(", ")
    url, body = {
        "alarms": ("/api/alarms?secret=alarm-secret-123", '{"title": "Brand", "address": "Bachweg 17", %s}'),
        "divera": (
            "/api/divera/webhook?secret=hook-secret-123",
            '{"id": 77, "title": "Brand", "address": "Bachweg 17", %s}',
        ),
        "firehub": (
            "/api/firehub/webhook?secret=alarm-secret-123",
            '{"operation": {"opsID": 77, "title": "Brand", "street": "Bachweg 17", %s}, "trigger": {"action": "start"}}',
        ),
    }[door]
    # by hand: `json=` refuses NaN, a sender's JSON does not
    r = await client.post(
        url, content=body % f'"lat": {lat}, "lng": {lng}', headers={"Content-Type": "application/json"}
    )
    assert r.status_code in (200, 201), r.text
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert (float(inc.lat), float(inc.lng)) == (47.524, 7.570)


@pytest.mark.parametrize("door", ["alarms", "divera", "firehub"])
async def test_texts_no_database_stores_cost_no_alarm(client, alarm_secret, db_session, monkeypatch, door):
    """A zero byte answered 500 and half an emoji 422, and the alarm was lost."""

    async def no_hit(_addr):
        return None

    monkeypatch.setattr("app.alarms.geocode", no_hit)
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    alarm = {"title": "Brand\x00 im \ud83dKeller", "address": "Bachweg\x00 17"}
    url, body = {
        "alarms": ("/api/alarms", {**alarm, "text": "Rauch\x00 \ud83d", "number": "E\x007"}),
        "divera": ("/api/divera/webhook", {**alarm, "id": 77, "text": "Rauch\x00 \ud83d", "number": "E\x007"}),
        "firehub": (
            "/api/firehub/webhook",
            {
                "operation": {"opsID": 77, "title": alarm["title"], "street": alarm["address"]},
                "trigger": {"action": "start"},
            },
        ),
    }[door]
    secret = "hook-secret-123" if door == "divera" else "alarm-secret-123"
    # escaped by hand, as a sender does: httpx cannot encode half an emoji
    r = await client.post(
        url, params={"secret": secret}, content=json.dumps(body), headers={"Content-Type": "application/json"}
    )
    assert r.status_code in (200, 201), r.text
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert (inc.title, inc.address) == ("Brand im Keller", "Bachweg 17")


def test_an_identity_or_a_position_is_never_cleaned():
    """«1<zero byte>2» is not alarm 12, and «4<zero byte>7» is not 47 degrees."""
    alarm = AlarmIn(
        title="Brand", source_id="A\x00B", upstream_source="divera", upstream_id="1\x002", lat="4\x007", lng=7
    )
    assert (alarm.source_id, alarm.upstream_id, alarm.lat, alarm.lng) == ("A\x00B", "1\x002", None, None)


def test_a_broken_address_answer_is_no_hit():
    """A place without a usable position must not stop the alarm that asked for it."""
    places = [("unknown", 7.5), (1267000.0, 2608000.0), (None, 7.5), (47.524, 7.570)]
    hits = _parse([{"attrs": {"label": "Bachweg 17", "lat": lat, "lon": lng}} for lat, lng in places])
    assert [(h.lat, h.lng) for h in hits] == [(47.524, 7.570)]


async def test_a_broken_address_lookup_costs_no_alarm(client, alarm_secret, db_session, monkeypatch):
    async def broken(_addr):
        raise TypeError("unhashable type: 'list'")

    monkeypatch.setattr("app.alarms.geocode", broken)
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={"title": "Brand", "address": "Bachweg 17"})
    assert r.status_code == 201, r.text
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert (inc.address, inc.lat, inc.lng) == ("Bachweg 17", None, None)


def test_a_take_ignores_a_position_that_is_not_wgs84():
    body = DiveraTakeBody(title="Brand", lat=1267000.0, lng=2608000.0)
    assert (body.title, body.lat, body.lng) == ("Brand", None, None)


async def test_intake_rejects_reserved_sources(client, alarm_secret):
    # The full union with kp-rueck's list, not just Front's own three — see the comment on
    # RESERVED_ALARM_SOURCES. "intake", "operator" and "training" are Rück's; rejecting them
    # here is what makes one dispatch integration portable between the two apps.
    for source in ("manual", "migrated", "divera", "intake", "operator", "training"):
        r = await client.post("/api/alarms?secret=alarm-secret-123", json={**PAYLOAD, "source": source})
        assert r.status_code == 422


# --- Divera auto-open ----------------------------------------------------------------

DIVERA_PAYLOAD = {"id": 4712, "title": "Brand Dachstock", "address": "Teststrasse 2"}


@pytest.fixture
def webhook_secret(monkeypatch):
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")


async def test_divera_webhook_opens_the_incident(client, webhook_secret, db_session):
    """No config, no flag: the alarm arrives and the Einsatz exists."""
    r = await client.post("/api/divera/webhook", json=DIVERA_PAYLOAD, headers={"X-Webhook-Secret": "hook-secret-123"})
    assert r.status_code == 200
    body = r.json()
    assert body["new"] is True
    assert body["incident_id"] is not None

    inc = (await db_session.execute(select(Incident).where(Incident.divera_id == 4712))).scalar_one()
    assert inc.auto_opened is True
    assert inc.source == "divera"
    # …and it is UNCONFIRMED until an editor opens it — nobody has attended anything yet
    assert inc.editor_opened_at is None
    em = (await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 4712))).scalar_one()
    assert em.is_taken is True
    assert em.taken_incident_id == inc.id


async def test_concurrent_divera_delivery_claims_and_pushes_once(client, webhook_secret, db_session, monkeypatch):
    from app import push

    monkeypatch.setattr(push, "push_enabled", lambda: True)
    pushes: list[str] = []

    async def fake_broadcast(_db, **kwargs):
        pushes.append(kwargs["tag"])
        return 1

    monkeypatch.setattr(push, "broadcast", fake_broadcast)
    first, second = await asyncio.gather(
        client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_PAYLOAD),
        client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_PAYLOAD),
    )
    await asyncio.sleep(0)
    await asyncio.sleep(0)

    assert first.status_code == second.status_code == 200
    assert sorted([first.json()["new"], second.json()["new"]]) == [False, True]
    assert first.json()["incident_id"] or second.json()["incident_id"]
    assert len((await db_session.execute(select(DiveraEmergency))).scalars().all()) == 1
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 1
    assert pushes == ["divera-4712"]


def _slow_geocoder(monkeypatch) -> asyncio.Event:
    """A lookup that takes a moment, as the real one does. It runs between the split-dispatch
    guard and the insert, so a second alarm gets every chance to slip in between. The event is
    set once a lookup runs."""
    from app import alarms

    looking = asyncio.Event()

    async def slow(_address):
        looking.set()
        await asyncio.sleep(0.3)
        return None

    monkeypatch.setattr(alarms, "geocode", slow)
    return looking


async def test_two_alarms_in_the_same_moment_open_one_einsatz(client, webhook_secret, db_session, monkeypatch):
    """One dispatch split into two alarms that arrive together: both saw no Einsatz running and
    each opened its own. The second now waits for the first and is parked for the EL.

    The connector row is there from the start, as on every deployment after its first alarm:
    creating it makes two deliveries wait for each other by accident, updating it does not."""
    db_session.add(ConnectorState(name=connector_state.DIVERA_ALARMS))
    await db_session.commit()
    _slow_geocoder(monkeypatch)
    url = "/api/divera/webhook?secret=hook-secret-123"
    first, second = await asyncio.gather(
        client.post(url, json={"id": 4801, "title": "Brand gross", "address": "Hauptstrasse 4"}),
        client.post(url, json={"id": 4802, "title": "Brand gross, Nachalarm", "address": "Hauptstrasse 4"}),
    )

    assert first.status_code == second.status_code == 200, (first.text, second.text)
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 1
    taken = (await db_session.execute(select(DiveraEmergency.is_taken))).scalars().all()
    assert sorted(taken) == [False, True]


async def test_a_divera_alarm_waits_for_a_generic_one_that_is_opening(
    client, webhook_secret, alarm_secret, db_session, monkeypatch
):
    """The same race against another alerting system, whose Einsatz is being opened while the
    Divera alarm looks for a running one: parked behind it."""
    looking = _slow_geocoder(monkeypatch)
    generic = asyncio.create_task(client.post("/api/alarms?secret=alarm-secret-123", json=PAYLOAD))
    await asyncio.wait_for(looking.wait(), 5)
    divera = await client.post(
        "/api/divera/webhook?secret=hook-secret-123",
        json={"id": 4803, "title": "BMA Alarm", "address": "Industriestrasse 5"},
    )

    assert (await generic).status_code == 201
    assert divera.json() == {"ok": True, "new": True, "incident_id": None}
    assert len((await db_session.execute(select(Incident))).scalars().all()) == 1


async def test_a_divera_alarm_waits_for_the_one_an_editor_takes_from_the_pool(
    client, editor, webhook_secret, db_session, monkeypatch
):
    """…and against the EL's own «open this one»: its Einsatz counts from the tap, not from the
    end of its address lookup."""
    db_session.add(DiveraEmergency(divera_id=4804, title="Brand gross", address="Hauptstrasse 4"))
    await db_session.commit()
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    looking = _slow_geocoder(monkeypatch)
    take = asyncio.create_task(client.post("/api/divera/pool/4804/take", json={}))
    await asyncio.wait_for(looking.wait(), 5)
    webhook = await client.post(
        "/api/divera/webhook?secret=hook-secret-123",
        json={"id": 4806, "title": "Brand gross, Nachalarm", "address": "Hauptstrasse 4"},
    )

    assert (await take).status_code == 201
    assert webhook.json() == {"ok": True, "new": True, "incident_id": None}


async def test_a_hanging_address_lookup_does_not_hold_the_alarm(client, webhook_secret, db_session, monkeypatch):
    """Every other alarm waits for this one (lock_alarm_opening): past the bound the Einsatz opens
    without a pin."""
    from app import alarms

    async def hangs(_address):
        await asyncio.sleep(30)

    monkeypatch.setattr(alarms, "geocode", hangs)
    monkeypatch.setattr(alarms, "ALARM_GEOCODE_TIMEOUT", 0.05)
    r = await asyncio.wait_for(
        client.post(
            "/api/divera/webhook?secret=hook-secret-123",
            json={"id": 4804, "title": "Brand gross", "address": "Hauptstrasse 4"},
        ),
        10,
    )
    assert r.json()["incident_id"] is not None
    inc = (await db_session.execute(select(Incident))).scalar_one()
    assert (inc.lat, inc.lng, inc.address_pin) == (None, None, None)


async def test_divera_auto_open_ignores_the_retired_config_flags(client, webhook_secret, db_session):
    """`autoOpen: false` and the keyword/priority filters are accepted and ignored. A station
    that never opted in must not keep its Einsatz-Link holders staring at «nicht verfügbar»
    after the upgrade — that is the failure this change exists to end."""
    await _set_alarms_config(db_session, {"autoOpen": False, "autoOpenPriorities": ["HIGH"]})
    # "Dienstleistung" infers LOW — under the old filter this pooled and waited for a human
    r = await client.post(
        "/api/divera/webhook",
        json={"id": 4713, "title": "Dienstleistung Verkehrsdienst"},
        headers={"X-Webhook-Secret": "hook-secret-123"},
    )
    assert r.status_code == 200
    assert r.json()["incident_id"] is not None
    em = (await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 4713))).scalar_one()
    assert em.is_taken is True


async def test_divera_auto_open_suppressed_while_incident_running(client, webhook_secret, db_session):
    """Split-dispatch guard: with an Einsatz running, a new alarm pools instead of
    auto-opening a duplicate (real split dispatch, 2026-07-15). With the take gone this is
    the ONLY thing left between a Nachalarm and a second incident — the EL attaches it."""
    running = Incident(
        title="Verunreinigung Bachweg",
        source="divera",
        status="offen",
        started_at=datetime.now(UTC) - timedelta(minutes=10),
    )
    db_session.add(running)
    await db_session.commit()

    r = await client.post(
        "/api/divera/webhook",
        json={"id": 4714, "title": "Brand Dachstock, Nachalarm"},
        headers={"X-Webhook-Secret": "hook-secret-123"},
    )
    assert r.status_code == 200
    assert r.json()["incident_id"] is None  # pooled, not opened
    em = (await db_session.execute(select(DiveraEmergency).where(DiveraEmergency.divera_id == 4714))).scalar_one()
    assert em.is_taken is False
    # the point of the guard: still ONE Einsatz, not the running one plus a Nachalarm twin
    assert [i.title for i in (await db_session.execute(select(Incident))).scalars()] == ["Verunreinigung Bachweg"]


async def test_divera_auto_open_ignores_stale_open_incident(client, webhook_secret, db_session):
    """An open incident older than the 4h running window (unfinished rapport) must not
    suppress auto-open for a genuinely new alarm."""
    stale = Incident(
        title="Alter Einsatz", source="manual", status="offen", started_at=datetime.now(UTC) - timedelta(hours=6)
    )
    db_session.add(stale)
    await db_session.commit()

    r = await client.post("/api/divera/webhook", json=DIVERA_PAYLOAD, headers={"X-Webhook-Secret": "hook-secret-123"})
    assert r.status_code == 200
    assert r.json()["incident_id"] is not None


@pytest.mark.parametrize(
    "held",
    [
        pytest.param({"status": "abgeschlossen"}, id="closed-but-unarchived"),
        pytest.param({"status": "offen", "is_exercise": True}, id="running-uebung"),
    ],
)
async def test_divera_auto_open_ignores_what_is_not_a_running_real_einsatz(client, webhook_secret, db_session, held):
    """Only a RUNNING real Einsatz holds a new alarm in the pool. A closed Einsatz whose Rapport
    is still open, or an Übung, is no re-dispatch target: holding a real alarm behind it left
    the crew without an Einsatz."""
    db_session.add(
        Incident(title="Vorher", source="manual", started_at=datetime.now(UTC) - timedelta(minutes=30), **held)
    )
    await db_session.commit()

    r = await client.post("/api/divera/webhook", json=DIVERA_PAYLOAD, headers={"X-Webhook-Secret": "hook-secret-123"})
    assert r.status_code == 200
    assert r.json()["incident_id"] is not None


# --- report_done_at (Abschluss-Assistent completion bookmark) --------------------------


async def test_report_done_patch_self_documents(client, editor):
    lr = await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    assert lr.status_code == 200
    r = await client.post("/api/incidents", json={"title": "Kleinereignis"})
    assert r.status_code == 201
    iid = r.json()["id"]

    r = await client.patch(f"/api/incidents/{iid}", json={"report_done_at": "2026-07-08T12:00:00Z"})
    assert r.status_code == 200
    assert r.json()["report_done_at"] is not None

    jr = await client.get(f"/api/incidents/{iid}/journal")
    assert jr.status_code == 200
    texts = [e["row"]["text"] for e in jr.json()["entries"]]
    assert "Rapport abgeschlossen" in texts

    # re-completion after corrections self-documents as a replacing version
    r = await client.patch(f"/api/incidents/{iid}", json={"report_done_at": "2026-07-08T14:00:00Z"})
    assert r.status_code == 200
    jr = await client.get(f"/api/incidents/{iid}/journal")
    texts = [e["row"]["text"] for e in jr.json()["entries"]]
    assert any("erneut abgeschlossen" in t for t in texts)


# --- auto-archive sweep ---------------------------------------------------------------


def _incident(**kw) -> Incident:
    base = {"title": "Alt", "source": "leitstelle", "status": "offen"}
    return Incident(**{**base, **kw})


async def test_sweep_archives_only_untouched_auto_opened(db_session):
    # the untouched clock ALONE — the stale one has its own tests below
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0})
    old = datetime.now(UTC) - timedelta(days=8)
    fresh = datetime.now(UTC) - timedelta(days=1)
    swept = _incident(auto_opened=True, workspace_rev=0, started_at=old, source_ref="a1")
    touched = _incident(auto_opened=True, workspace_rev=3, started_at=old, source_ref="a2")
    manual = _incident(auto_opened=False, workspace_rev=0, started_at=old, source="manual")
    recent = _incident(auto_opened=True, workspace_rev=0, started_at=fresh, source_ref="a3")
    db_session.add_all([swept, touched, manual, recent])
    await db_session.commit()

    n = await auto_archive_sweep(db_session)
    await db_session.commit()
    assert n == 1
    await db_session.refresh(swept)
    assert swept.is_archived is True
    assert swept.closed_at is not None
    for inc in (touched, manual, recent):
        await db_session.refresh(inc)
        assert inc.is_archived is False


async def test_sweep_disabled_at_zero_days(db_session):
    await _set_alarms_config(db_session, {"autoArchiveDays": 0, "staleIncidentDays": 0})
    old = datetime.now(UTC) - timedelta(days=30)
    db_session.add(_incident(auto_opened=True, workspace_rev=0, started_at=old, source_ref="z1"))
    await db_session.commit()
    assert await auto_archive_sweep(db_session) == 0


async def test_sweep_archives_worked_on_incidents_nobody_ever_closed(db_session):
    """The second clock: real work that was never closed. Measured from the LAST EDIT, and it
    must never claim the Rapport was finished."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 0, "staleIncidentDays": 30})
    long_ago = datetime.now(UTC) - timedelta(days=31)
    started = datetime.now(UTC) - timedelta(days=40)
    stale = _incident(source="manual", workspace_rev=12, started_at=started, updated_at=long_ago)
    # old Einsatz, corrected yesterday — somebody is still working on it
    worked_on = _incident(
        source="manual", workspace_rev=12, started_at=started, updated_at=datetime.now(UTC) - timedelta(days=1)
    )
    db_session.add_all([stale, worked_on])
    await db_session.commit()

    n = await auto_archive_sweep(db_session)
    await db_session.commit()
    assert n == 1
    await db_session.refresh(stale)
    await db_session.refresh(worked_on)
    assert stale.is_archived is True
    assert stale.closed_at is not None
    assert stale.report_done_at is None  # archived ≠ Rapport abgeschlossen
    assert worked_on.is_archived is False


async def test_sweep_archives_an_incident_due_on_both_clocks_once(db_session):
    """An untouched auto-opened Einsatz old enough for both clocks must not be archived — and
    journalled — twice."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 30})
    long_ago = datetime.now(UTC) - timedelta(days=40)
    both = _incident(auto_opened=True, workspace_rev=0, started_at=long_ago, updated_at=long_ago, source_ref="b1")
    db_session.add(both)
    await db_session.commit()

    assert await auto_archive_sweep(db_session) == 1


async def test_sweep_counts_a_kp_rueck_handover_from_its_receipt(db_session):
    """KP Rück hands a card over with started_at = the card's creation (Sol on #991): a week-old
    card or a 20-hour-old drill handed over NOW is new here, and no clock may sweep it on receipt."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0, "exerciseAutoCloseHours": 12})
    card_start = datetime.now(UTC) - timedelta(days=8)
    drill_start = datetime.now(UTC) - timedelta(hours=20)
    handover = _incident(source="kp-rueck", source_ref="c1", auto_opened=True, workspace_rev=0, started_at=card_start)
    drill = _incident(source="kp-rueck", source_ref="c2", is_exercise=True, workspace_rev=0, started_at=drill_start)
    alarm = _incident(source_ref="a1", auto_opened=True, workspace_rev=0, started_at=card_start)
    # a hand-over RECEIVED eight days ago and never touched is swept as before
    received_long_ago = _incident(
        source="kp-rueck",
        source_ref="c3",
        auto_opened=True,
        workspace_rev=0,
        started_at=card_start,
        created_at=card_start,
    )
    db_session.add_all([handover, drill, alarm, received_long_ago])
    await db_session.commit()

    assert await auto_archive_sweep(db_session) == 2
    for inc in (alarm, received_long_ago):
        await db_session.refresh(inc)
        assert inc.is_archived is True


async def test_sweep_closes_an_exercise_twelve_hours_after_its_last_human_change(db_session):
    """Owner 27.10.2026: an Übung closes itself 12 h after the last change, with its own Verlauf
    row; an Ernstfall never does, and a drill somebody wrote in recently stays open. An observer's
    row (the GPS sweep's `vps-`) is not a change."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 0, "staleIncidentDays": 0, "exerciseAutoCloseHours": 12})
    now = datetime.now(UTC)
    started = now - timedelta(hours=20)
    idle = _incident(source="manual", is_exercise=True, workspace_rev=4, started_at=started)
    worked = _incident(source="manual", is_exercise=True, workspace_rev=4, started_at=started)
    real = _incident(source="manual", workspace_rev=4, started_at=started)
    db_session.add_all([idle, worked, real])
    await db_session.flush()
    db_session.add_all(
        [
            JournalEntry(
                incident_id=idle.id,
                client_id="vps-1-scene-x",
                seq=1,
                row_json={"text": "TLF vor Ort"},
                created_at=now - timedelta(hours=1),
            ),
            JournalEntry(
                incident_id=worked.id,
                client_id="t1",
                seq=1,
                row_json={"text": "Lage"},
                created_at=now - timedelta(hours=11),
            ),
        ]
    )
    await db_session.commit()

    assert await auto_archive_sweep(db_session) == 1
    await db_session.commit()
    for inc in (idle, worked, real):
        await db_session.refresh(inc)
    assert idle.is_archived is True and idle.report_done_at is None
    assert worked.is_archived is False and real.is_archived is False
    texts = (
        (await db_session.execute(select(JournalEntry.row_json).where(JournalEntry.incident_id == idle.id)))
        .scalars()
        .all()
    )
    assert any(r.get("text") == "Automatisch abgeschlossen (Übung)" and r.get("lifecycle") == "closed" for r in texts)


@pytest.mark.parametrize("auto_opened,age_days,rev", [(True, 8, 0), (False, 40, 1)])
async def test_a_fresh_verlauf_note_keeps_an_old_einsatz_open(db_session, auto_opened, age_days, rev):
    """Hunt 24.11.2026, data-consistency F2: a note bumps neither the workspace nor
    `updated_at`, and the sweep archived the Einsatz the crew was writing in."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 30})
    old = datetime.now(UTC) - timedelta(days=age_days)
    inc = _incident(source="manual", auto_opened=auto_opened, started_at=old, updated_at=old, workspace_rev=rev)
    db_session.add(inc)
    await db_session.flush()
    db_session.add(JournalEntry(incident_id=inc.id, client_id="note-1", seq=1, row_json={"text": "Nachkontrolle"}))
    await db_session.commit()
    assert await auto_archive_sweep(db_session) == 0


async def test_an_einsatz_closed_while_the_sweep_decides_gets_no_second_close(db_session, session_factory):
    """Hunt 24.11.2026, data-consistency F3: the editor closed the idle drill after the sweep had
    picked it, and the sweep appended «Automatisch abgeschlossen» to the editor's close."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 0, "staleIncidentDays": 0, "exerciseAutoCloseHours": 12})
    inc = _incident(
        source="manual", is_exercise=True, workspace_rev=4, started_at=datetime.now(UTC) - timedelta(hours=20)
    )
    db_session.add(inc)
    await db_session.commit()
    execute = db_session.execute

    async def close_first(stmt, *args, **kwargs):
        # the editor's close lands between the sweep's pick and its locked re-read
        if getattr(stmt, "_for_update_arg", None) is not None:
            async with session_factory() as other:
                (await other.get(Incident, inc.id)).is_archived = True
                await other.commit()
        return await execute(stmt, *args, **kwargs)

    db_session.execute = close_first
    try:
        assert await auto_archive_sweep(db_session) == 0
    finally:
        db_session.execute = execute
    await db_session.commit()
    rows = (await db_session.execute(select(JournalEntry).where(JournalEntry.incident_id == inc.id))).scalars().all()
    assert rows == []


async def test_a_save_between_pick_and_lock_keeps_an_untouched_alarm_open(db_session, session_factory):
    """Sol review (K10): a workspace save after the sweep's first read bumps workspace_rev with no
    journal row – the clock is re-asked on the locked row, not on the first read."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0})
    inc = _incident(
        auto_opened=True, workspace_rev=0, started_at=datetime.now(UTC) - timedelta(days=8), source_ref="s1"
    )
    db_session.add(inc)
    await db_session.commit()
    execute = db_session.execute

    async def save_first(stmt, *args, **kwargs):
        if getattr(stmt, "_for_update_arg", None) is not None:
            async with session_factory() as other:
                (await other.get(Incident, inc.id)).workspace_rev = 1
                await other.commit()
        return await execute(stmt, *args, **kwargs)

    db_session.execute = save_first
    try:
        assert await auto_archive_sweep(db_session) == 0
    finally:
        db_session.execute = execute


async def test_an_old_alarm_turned_ubung_closes_by_the_ubung_clock(db_session):
    """Sol review (K10): the untouched clock no longer hides the others – an auto-opened alarm
    somebody wrote in two days ago is not «nicht verwendet», but as an idle Übung it closes."""
    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0, "exerciseAutoCloseHours": 12})
    now = datetime.now(UTC)
    inc = _incident(
        auto_opened=True, is_exercise=True, workspace_rev=0, started_at=now - timedelta(days=8), source_ref="u1"
    )
    db_session.add(inc)
    await db_session.flush()
    db_session.add(
        JournalEntry(
            incident_id=inc.id, client_id="n1", seq=1, row_json={"text": "Übung"}, created_at=now - timedelta(days=2)
        )
    )
    await db_session.commit()
    assert await auto_archive_sweep(db_session) == 1
    await db_session.commit()
    texts = (
        await db_session.execute(select(JournalEntry.row_json).where(JournalEntry.incident_id == inc.id))
    ).scalars()
    assert any(t.get("text") == "Automatisch abgeschlossen (Übung)" for t in texts)


async def test_the_intakes_own_events_do_not_count_as_touching_an_alarm(db_session):
    """Sol review (K10): a late-delivered alarm writes its incident.create event now – that is
    nobody touching it; the untouched clock still archives it."""
    from app import audit

    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0})
    inc = _incident(
        auto_opened=True, workspace_rev=0, started_at=datetime.now(UTC) - timedelta(days=8), source_ref="i1"
    )
    db_session.add(inc)
    await db_session.flush()
    await audit.append_event(
        db_session, incident_id=inc.id, op_type="incident.create", source="status", user_id=None, payload={"auto": True}
    )
    await db_session.commit()
    assert await auto_archive_sweep(db_session) == 1


async def test_an_alarm_update_row_is_no_touch_but_an_atemschutz_link_write_is(db_session):
    """Sol review (K10): the server's «Alarm aktualisiert» Verlauf row kept an unused alarm open;
    an Atemschutz link's event (written without a user) is a person working it."""
    from app import audit

    await _set_alarms_config(db_session, {"autoArchiveDays": 7, "staleIncidentDays": 0})
    old = datetime.now(UTC) - timedelta(days=8)
    quiet = _incident(auto_opened=True, workspace_rev=0, started_at=old, source_ref="q1")
    worked = _incident(auto_opened=True, workspace_rev=0, started_at=old, source_ref="w1")
    db_session.add_all([quiet, worked])
    await db_session.flush()
    db_session.add(
        JournalEntry(incident_id=quiet.id, client_id="sys0123456789ab", seq=1, row_json={"text": "Alarm aktualisiert"})
    )
    await audit.append_event(
        db_session,
        incident_id=worked.id,
        op_type="atemschutz.contact",
        source="atemschutz-link",
        user_id=None,
        payload={},
    )
    await db_session.commit()
    assert await auto_archive_sweep(db_session) == 1
    await db_session.commit()
    await db_session.refresh(quiet)
    await db_session.refresh(worked)
    assert quiet.is_archived is True and worked.is_archived is False


# --- an address corrected in KP Rück after the hand-over (Astra hunt kp-front-X6) --------------


async def test_a_corrected_handover_address_is_offered_never_applied(client, alarm_secret, db_session):
    """The second operator fixed the entrance and sent again: the Einsatz keeps its address, and
    the crew gets «Alarm aktualisiert» to take it or keep its own. A retry of the same correction
    writes nothing more."""
    first = {**HANDOVER, "address": "Hauptstrasse 4, 4104 Oberwil", "lat": 47.51, "lng": 7.55}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=first)
    assert r.status_code == 201, r.text
    incident_id = r.json()["incident_id"]
    fixed = {**first, "address": "Hauptstrasse 6, 4104 Oberwil", "lat": 47.512}
    for _ in range(2):
        r = await client.post("/api/alarms?secret=alarm-secret-123", json=fixed)
        assert r.json() == {"incident_id": incident_id, "created": False}
    db_session.expire_all()
    inc = (await db_session.execute(select(Incident).where(Incident.address.is_not(None)))).scalar_one()
    assert str(inc.id) == incident_id
    assert inc.address == "Hauptstrasse 4, 4104 Oberwil"
    update = inc.alarm_update
    assert update["state"] == "pending" and update["lat"] == 47.512
    assert [(f["field"], f["current"], f["alarm"]) for f in update["fields"]] == [
        ("address", "Hauptstrasse 4, 4104 Oberwil", "Hauptstrasse 6, 4104 Oberwil")
    ]
    rows = (await db_session.execute(select(JournalEntry).where(JournalEntry.incident_id == inc.id))).scalars()
    assert [r.row_json["text"] for r in rows if "aktualisiert" in r.row_json["text"]] == [
        "Von KP Rück aktualisiert: Adresse Hauptstrasse 4, 4104 Oberwil → Hauptstrasse 6, 4104 Oberwil"
    ]


async def test_a_handover_onto_the_divera_einsatz_offers_only_another_address(client, alarm_secret, db_session):
    """Title and text are KP Rück's own wording; a hand-over without an address says nothing."""
    held = Incident(
        title="BMA Schulhaus",
        text="Divera-Text",
        address="Schulweg 1",
        source="divera",
        source_ref="36591264",
        status="offen",
    )
    db_session.add(held)
    await db_session.commit()
    held_id = held.id
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "text": "eigener Text"})
    assert r.json() == {"incident_id": str(held_id), "created": False}
    db_session.expire_all()
    assert (await db_session.get(Incident, held_id)).alarm_update is None
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Schulweg 3"})
    db_session.expire_all()
    update = (await db_session.get(Incident, held_id)).alarm_update
    assert [f["field"] for f in update["fields"]] == ["address"]


async def test_a_corrected_address_of_a_card_entered_by_hand_is_offered(client, alarm_secret, db_session):
    """Sol r1 S1: a KP Rück card with no Divera alarm behind it is found by its own id."""
    card = {"source": "kp-rueck", "source_id": "card-77", "title": "Wasser im Keller", "address": "Bahnhofstrasse 1"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=card)
    incident_id = r.json()["incident_id"]
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**card, "address": "Bahnhofstrasse 11"})
    assert r.json() == {"incident_id": incident_id, "created": False}
    db_session.expire_all()
    update = (await db_session.get(Incident, uuid.UUID(incident_id))).alarm_update
    assert [(f["field"], f["alarm"]) for f in update["fields"]] == [("address", "Bahnhofstrasse 11")]


async def test_a_late_retry_does_not_take_back_a_newer_offer(client, alarm_secret, db_session):
    """Sol r1 S2: the correction was offered, a Divera update took the banner since; the
    correction's retry (its answer was lost) leaves that update alone."""
    first = {**HANDOVER, "address": "Hauptstrasse 4"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=first)
    incident_id = uuid.UUID(r.json()["incident_id"])
    fixed = {**first, "address": "Hauptstrasse 6"}
    await client.post("/api/alarms?secret=alarm-secret-123", json=fixed)
    inc = await db_session.get(Incident, incident_id)
    newer = {"state": "pending", "ts_update": 1_700_000_600, "alarm": {"text": "Leitstelle"}, "fields": []}
    inc.alarm_update_json = newer
    await db_session.commit()
    await client.post("/api/alarms?secret=alarm-secret-123", json=fixed)
    db_session.expire_all()
    assert (await db_session.get(Incident, incident_id)).alarm_update_json == newer


async def test_divera_first_delivery_keeps_a_pending_handover_correction(client, alarm_secret, db_session, monkeypatch):
    """Sol r1 S3: KP Rück handed over and corrected the address before this app saw the Divera
    alarm. Divera's first delivery is the alarm itself, its stamp the pool row's baseline; the
    correction stays, and Divera's next update is offered."""
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 3"})
    incident_id = uuid.UUID(r.json()["incident_id"])
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 7"})
    r = await client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_LATER)
    assert r.status_code == 200, r.text
    db_session.expire_all()
    update = (await db_session.get(Incident, incident_id)).alarm_update_json
    assert update["state"] == "pending" and update["alarm"]["address"] == "Dorfstrasse 7"
    later = {**DIVERA_LATER, "ts_update": 1_700_000_600, "address": "Dorfstrasse 9"}
    await client.post("/api/divera/webhook?secret=hook-secret-123", json=later)
    db_session.expire_all()
    update = (await db_session.get(Incident, incident_id)).alarm_update_json
    assert update["state"] == "pending" and update["alarm"]["address"] == "Dorfstrasse 9"


async def test_a_correction_taken_back_withdraws_its_offer(client, alarm_secret, db_session):
    """Sol r2 S1: A, then B, then A again before the crew decided – nothing is left to take, and
    B offered once more comes back."""
    first = {**HANDOVER, "address": "Hauptstrasse 4"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=first)
    incident_id = uuid.UUID(r.json()["incident_id"])
    for address in ("Hauptstrasse 6", "Hauptstrasse 4"):
        await client.post("/api/alarms?secret=alarm-secret-123", json={**first, "address": address})
    db_session.expire_all()
    inc = await db_session.get(Incident, incident_id)
    assert inc.alarm_update is None and inc.alarm_update_json["state"] == "same"
    rows = (await db_session.execute(select(JournalEntry).where(JournalEntry.incident_id == incident_id))).scalars()
    assert "Von KP Rück zurückgenommen: Adresse Hauptstrasse 6" in [r.row_json["text"] for r in rows]
    await client.post("/api/alarms?secret=alarm-secret-123", json={**first, "address": "Hauptstrasse 6"})
    db_session.expire_all()
    update = (await db_session.get(Incident, incident_id)).alarm_update
    assert [(f["field"], f["alarm"]) for f in update["fields"]] == [("address", "Hauptstrasse 6")]


async def test_another_senders_repeat_offers_nothing(client, alarm_secret, db_session):
    """Sol r2 S2: only a hand-over corrects an address; a generic sender's repeat stays idempotent."""
    alarm = {"source": "leitstelle", "source_id": "L-9", "title": "Ölspur", "address": "Ringstrasse 2"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=alarm)
    incident_id = uuid.UUID(r.json()["incident_id"])
    await client.post("/api/alarms?secret=alarm-secret-123", json={**alarm, "address": "Ringstrasse 20"})
    db_session.expire_all()
    assert (await db_session.get(Incident, incident_id)).alarm_update_json is None


async def test_a_correction_joins_a_pending_divera_update(client, alarm_secret, db_session):
    """Sol r2 S3: the Leitstelle's new text waits for the crew; KP Rück's address joins it."""
    held = _divera_einsatz_with_pending_text()
    db_session.add(held)
    await db_session.commit()
    held_id = held.id
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Schulweg 3"})
    db_session.expire_all()
    rec = (await db_session.get(Incident, held_id)).alarm_update_json
    assert rec["ts_update"] == 1_700_000_600
    assert sorted(f["field"] for f in rec["fields"]) == ["address", "text"]


async def test_a_retry_after_the_crews_own_edit_offers_nothing(client, alarm_secret, db_session):
    """Sol r3 S1: the crew corrected the address itself; the hand-over's unchanged retry (its
    answer was lost) does not offer the card's old address back."""
    first = {**HANDOVER, "address": "Hauptstrasse 4"}
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=first)
    incident_id = uuid.UUID(r.json()["incident_id"])
    inc = await db_session.get(Incident, incident_id)
    inc.address = "Hauptstrasse 4a"
    await db_session.commit()
    await client.post("/api/alarms?secret=alarm-secret-123", json=first)
    db_session.expire_all()
    assert (await db_session.get(Incident, incident_id)).alarm_update_json is None


def _divera_einsatz_with_pending_text() -> Incident:
    return Incident(
        title="BMA Schulhaus",
        address="Schulweg 1",
        source="divera",
        source_ref="36591264",
        status="offen",
        alarm_update_json={
            "state": "pending",
            "at": "2026-12-12T10:00:00+00:00",
            "ts_update": 1_700_000_600,
            "alarm": {"title": "BMA Schulhaus", "text": "Rauch im Keller", "address": "Schulweg 1"},
            "fields": [],
        },
    )


async def test_only_the_card_that_offered_an_address_takes_it_back(client, alarm_secret, db_session):
    """Sol r3 S2: two cards on one Einsatz – the second one's own address withdraws nothing."""
    held = Incident(title="BMA Schulhaus", address="Schulweg 1", source="divera", source_ref="36591264", status="offen")
    db_session.add(held)
    await db_session.commit()
    held_id = held.id
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Schulweg 3"})
    other = {**HANDOVER, "source_id": "7d1f0c9e-0000-4000-8000-000000000143", "address": "Schulweg 1"}
    await client.post("/api/alarms?secret=alarm-secret-123", json=other)
    db_session.expire_all()
    update = (await db_session.get(Incident, held_id)).alarm_update
    assert [(f["field"], f["alarm"]) for f in update["fields"]] == [("address", "Schulweg 3")]


async def test_a_hidden_correction_taken_back_leaves_the_rest_hidden(client, alarm_secret, db_session):
    """Sol r3 S3: the crew folded the banner; the card takes its address back – the Leitstelle's
    text stays folded, and the address is no longer on offer."""
    held = _divera_einsatz_with_pending_text()
    db_session.add(held)
    await db_session.commit()
    held_id = held.id
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Schulweg 3"})
    inc = await db_session.get(Incident, held_id)
    await db_session.refresh(inc)
    inc.alarm_update_json = {**inc.alarm_update_json, "state": "hidden"}
    await db_session.commit()
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Schulweg 1"})
    db_session.expire_all()
    rec = (await db_session.get(Incident, held_id)).alarm_update_json
    assert rec["state"] == "hidden" and [f["field"] for f in rec["fields"]] == ["text"]


async def test_a_withdrawn_correction_gives_back_the_divera_address_it_covered(client, alarm_secret, db_session):
    """Sol r4 S2: the Leitstelle offered Schulweg 5, KP Rück offered Schulweg 3 over it and took
    that back – Schulweg 5 is on offer again."""
    held = _divera_einsatz_with_pending_text()
    held.alarm_update_json = {
        **held.alarm_update_json,
        "alarm": {**held.alarm_update_json["alarm"], "address": "Schulweg 5"},
    }
    db_session.add(held)
    await db_session.commit()
    held_id = held.id
    for address in ("Schulweg 3", "Schulweg 1"):
        await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": address})
    db_session.expire_all()
    update = (await db_session.get(Incident, held_id)).alarm_update
    assert sorted((f["field"], f["alarm"]) for f in update["fields"]) == [
        ("address", "Schulweg 5"),
        ("text", "Rauch im Keller"),
    ]


async def test_divera_first_delivery_offers_the_address_a_handover_lacked(
    client, alarm_secret, db_session, monkeypatch
):
    """Sol r4 S3: KP Rück handed over without an address; Divera's alarm brings one."""
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post("/api/alarms?secret=alarm-secret-123", json=HANDOVER)
    incident_id = uuid.UUID(r.json()["incident_id"])
    r = await client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_LATER)
    assert r.status_code == 200, r.text
    db_session.expire_all()
    update = (await db_session.get(Incident, incident_id)).alarm_update
    assert [(f["field"], f["alarm"]) for f in update["fields"]] == [("address", "Dorfstrasse 3")]


async def test_a_divera_text_update_keeps_the_waiting_correction(client, alarm_secret, db_session, monkeypatch):
    """Sol r5 S1: the Leitstelle adds a line; KP Rück's address stays on offer beside it."""
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 3"})
    incident_id = uuid.UUID(r.json()["incident_id"])
    await client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_LATER)
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 7"})
    later = {**DIVERA_LATER, "ts_update": 1_700_000_600, "text": "Rauch aus dem Dach"}
    await client.post("/api/divera/webhook?secret=hook-secret-123", json=later)
    db_session.expire_all()
    update = (await db_session.get(Incident, incident_id)).alarm_update
    assert sorted((f["field"], f["alarm"]) for f in update["fields"]) == [
        ("address", "Dorfstrasse 7"),
        ("text", "Rauch aus dem Dach"),
    ]


async def test_divera_first_delivery_leaves_a_taken_correction_alone(client, alarm_secret, db_session, monkeypatch):
    """Sol r5 S3: the crew took KP Rück's corrected address before Divera's alarm came in."""
    monkeypatch.setattr(settings, "divera_webhook_secret", "hook-secret-123")
    r = await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 3"})
    incident_id = uuid.UUID(r.json()["incident_id"])
    await client.post("/api/alarms?secret=alarm-secret-123", json={**HANDOVER, "address": "Dorfstrasse 7"})
    inc = await db_session.get(Incident, incident_id)
    await db_session.refresh(inc)
    inc.address = "Dorfstrasse 7"
    inc.alarm_update_json = {**inc.alarm_update_json, "state": "taken", "fields": []}
    await db_session.commit()
    await client.post("/api/divera/webhook?secret=hook-secret-123", json=DIVERA_LATER)
    db_session.expire_all()
    assert (await db_session.get(Incident, incident_id)).alarm_update is None
