"""An Einsatz opened offline is held while a running one may be the same event.

`POST /api/incidents` with `X-Create-Offline` (app/incident_duplicates): the retry answer comes
first, a match is place + time + class (Übung or real), a consent covers only the matches it
lists, and two tablets that reconnect together create one Einsatz. The online create is not asked.
"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.models import Incident, IncidentEvent

ALARM_AT = datetime(2026, 12, 21, 13, 3, tzinfo=UTC)
PLACE = {"address": "Teststrasse 2", "lat": 47.5, "lng": 7.6}
OFFLINE = {"X-Create-Offline": "1"}


async def _login(client, user) -> None:
    r = await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
    assert r.status_code == 200
    client.headers["X-Create-Owner"] = str(user.id)  # as the tablet sends it with every create


async def _alarm(db, **over) -> Incident:
    """The Einsatz an alarm opened on the server while the tablet was offline."""
    inc = Incident(
        **{
            "source": "divera",
            "divera_id": 142,
            "title": "Brand Dachstock",
            "started_at": ALARM_AT,
            "status": "offen",
            "auto_opened": True,
            **PLACE,
            **over,
        }
    )
    db.add(inc)
    await db.commit()
    return inc


def _offline(**over) -> dict:
    """The create a tablet kept while offline: its own id, opened two minutes before the alarm."""
    return {
        "id": str(uuid.uuid4()),
        "title": "Brand Dachstock",
        "started_at": (ALARM_AT - timedelta(minutes=2)).isoformat(),
        **PLACE,
        **over,
    }


async def _publish(client, body: dict, reviewed: list[str] | None = None):
    headers = OFFLINE | ({"X-Create-Reviewed": ",".join(reviewed)} if reviewed is not None else {})
    return await client.post("/api/incidents", json=body, headers=headers)


async def _ids(db) -> set[str]:
    return {str(i) for i in (await db.execute(select(Incident.id))).scalars()}


async def test_offline_einsatz_is_held_for_the_alarm_at_the_same_place(client, editor, db_session):
    await _login(client, editor)
    alarm = await _alarm(db_session, text="Rauch aus Dachstock")
    body = _offline()

    held = await _publish(client, body)

    assert held.status_code == 409, held.text
    detail = held.json()["detail"]
    assert detail["code"] == "possible_duplicate"
    assert [(m["id"], m["source"], m["divera_id"], m["has_alarm_text"]) for m in detail["matches"]] == [
        (str(alarm.id), "divera", 142, True)
    ]
    assert await _ids(db_session) == {str(alarm.id)}, "a held Einsatz must not exist on the server"

    # the operator compared the two and wants a separate Einsatz
    separate = await _publish(client, body, reviewed=[str(alarm.id)])
    assert separate.status_code == 201, separate.text
    assert await _ids(db_session) == {str(alarm.id), body["id"]}
    created = await db_session.scalar(
        select(IncidentEvent.payload_json).where(IncidentEvent.incident_id == uuid.UUID(body["id"]))
    )
    assert created["reviewed_duplicates"] == [str(alarm.id)]


async def test_retry_of_a_published_einsatz_is_answered_before_the_match(client, editor, db_session):
    """The answer to the first publish was lost. Meanwhile an alarm opened at the same place: the
    retry still gets its Einsatz back, with or without a consent."""
    await _login(client, editor)
    body = _offline()
    assert (await _publish(client, body)).status_code == 201
    await _alarm(db_session)

    for reviewed in (None, []):
        again = await _publish(client, body, reviewed=reviewed)
        assert again.status_code == 201, again.text
        assert again.json()["id"] == body["id"]
    assert len(await _ids(db_session)) == 2


async def test_online_create_at_the_same_place_is_not_asked(client, editor, db_session):
    await _login(client, editor)
    await _alarm(db_session)

    r = await client.post("/api/incidents", json=_offline())

    assert r.status_code == 201, r.text


async def test_uebung_and_real_einsatz_never_match(client, editor, db_session):
    await _login(client, editor)
    await _alarm(db_session)

    drill = _offline(is_exercise=True)
    assert (await _publish(client, drill)).status_code == 201, "an Übung is not held for a real Einsatz"

    second_drill = await _publish(client, _offline(is_exercise=True))
    assert second_drill.status_code == 409
    assert [m["id"] for m in second_drill.json()["detail"]["matches"]] == [drill["id"]]


async def test_consent_covers_only_the_matches_it_lists(client, editor, db_session):
    await _login(client, editor)
    first = await _alarm(db_session)
    body = _offline()
    assert (await _publish(client, body)).status_code == 409

    # a second Einsatz opens at the place after the operator compared the first
    second = await _alarm(db_session, divera_id=143, started_at=ALARM_AT + timedelta(minutes=5))

    stale = await _publish(client, body, reviewed=[str(first.id)])
    assert stale.status_code == 409
    assert [m["id"] for m in stale.json()["detail"]["matches"]] == [str(first.id), str(second.id)]
    assert body["id"] not in await _ids(db_session)

    assert (await _publish(client, body, reviewed=[str(first.id), str(second.id)])).status_code == 201


async def test_only_a_running_einsatz_nearby_and_in_time_is_a_match(client, editor, db_session):
    await _login(client, editor)
    await _alarm(db_session, is_archived=True)
    await _alarm(db_session, divera_id=143, lat=47.503, lng=7.6)  # ~330 m north
    await _alarm(db_session, divera_id=144, started_at=ALARM_AT - timedelta(hours=5))

    assert (await _publish(client, _offline())).status_code == 201


async def test_without_coordinates_the_street_line_decides(client, editor, db_session, monkeypatch):
    from app.api import incidents as incidents_api

    async def no_geocoder(_address):
        return None

    monkeypatch.setattr(incidents_api, "geocode", no_geocoder)
    await _login(client, editor)
    alarm = await _alarm(db_session, address="Teststrasse 2, 4104 Oberwil")

    held = await _publish(client, _offline(address="teststrasse  2", lat=None, lng=None))
    assert held.status_code == 409
    assert [m["id"] for m in held.json()["detail"]["matches"]] == [str(alarm.id)]

    assert (await _publish(client, _offline(address="Teststrasse 4", lat=None, lng=None))).status_code == 201
    assert (await _publish(client, _offline(address=None, lat=None, lng=None))).status_code == 201


async def test_two_tablets_reconnecting_together_create_one_einsatz(client, editor, db_session):
    await _login(client, editor)
    one, two = _offline(), _offline()

    answers = await asyncio.gather(_publish(client, one), _publish(client, two))

    assert sorted(a.status_code for a in answers) == [201, 409]
    created = next(a for a in answers if a.status_code == 201).json()["id"]
    held = next(a for a in answers if a.status_code == 409).json()["detail"]
    assert [m["id"] for m in held["matches"]] == [created]
    assert await _ids(db_session) == {created}


async def test_malformed_reviewed_list_and_foreign_owner_are_refused(client, editor, db_session):
    await _login(client, editor)
    alarm = await _alarm(db_session)
    body = _offline()

    assert (await _publish(client, body, reviewed=["not-an-id"])).status_code == 422
    foreign = await client.post(
        "/api/incidents",
        json=body,
        headers=OFFLINE | {"X-Create-Owner": str(uuid.uuid4()), "X-Create-Reviewed": str(alarm.id)},
    )
    assert foreign.status_code == 403
    assert await _ids(db_session) == {str(alarm.id)}


async def test_offline_create_without_its_owner_id_or_alarm_time_is_refused(client, editor, db_session):
    await _login(client, editor)
    assert (await _publish(client, _offline(id=None))).status_code == 422
    assert (await _publish(client, _offline(started_at=None))).status_code == 422
    del client.headers["X-Create-Owner"]
    assert (await _publish(client, _offline())).status_code == 422
    assert await _ids(db_session) == set()
