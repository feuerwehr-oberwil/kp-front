"""Native registration, delivery isolation and HTTP v1 outcomes without Firebase credentials."""

import asyncio
import json
from unittest.mock import Mock

import pytest
import requests
from sqlalchemy import select

from app import fcm, push
from app.config import settings
from app.models import NativePushToken, PushSubscription


@pytest.mark.parametrize("logout", [False, True], ids=["opt_out", "atomic_logout"])
async def test_register_move_and_remove_only_owned_token(
    client, editor, viewer, db_session, session_factory, monkeypatch, logout
):
    monkeypatch.setattr("app.auth.native_logout.async_session_maker", session_factory)
    token = {"token": "device", "platform": "android"}

    async def login(user):
        assert (
            await client.post("/api/auth/login", json={"user_id": str(user.id), "pin": "135790"})
        ).status_code == 200

    async def remove():
        if logout:
            return await client.post("/api/auth/logout", json=token)
        return await client.request("DELETE", "/api/push/native", json=token)

    assert (await client.post("/api/push/native", json=token)).status_code == 401
    await login(editor)
    monkeypatch.setattr(settings, "fcm_service_account_file", "")
    assert (await client.post("/api/push/native", json={**token, "user_id": str(editor.id)})).status_code == 409
    monkeypatch.setattr(settings, "fcm_service_account_file", "fake")
    assert (await client.post("/api/push/native", json={**token, "user_id": str(viewer.id)})).status_code == 409
    assert await db_session.scalar(select(NativePushToken.token)) is None
    for user in (editor, viewer):
        await login(user)
        response = await client.post("/api/push/native", json={**token, "user_id": str(user.id)})
        assert response.status_code == 201
        assert response.json() == {"ok": True}
    await login(editor)
    assert (await remove()).is_success
    assert await db_session.scalar(select(NativePushToken.user_id)) == viewer.id
    await login(viewer)
    if logout:
        with monkeypatch.context() as fault:
            fault.setattr("app.auth.native_logout.clear_auth_cookies", Mock(side_effect=RuntimeError("rollback")))
            assert (await remove()).is_success  # the web logout still signs the person out
        assert await db_session.scalar(select(NativePushToken.user_id)) == viewer.id  # the native step rolled back
        assert (await client.get("/api/auth/me")).status_code == 401
        await login(viewer)
    cookies = dict(client.cookies)
    assert (await client.post("/api/auth/refresh")).is_success
    rotated = dict(client.cookies)
    client.cookies.clear()
    client.cookies.update(cookies)
    if logout:
        client.cookies.delete("access_token")
        client.headers["X-Incident-Link"] = "off"
    assert (await remove()).is_success
    if logout:
        client.cookies.clear()
        client.cookies.update(rotated)
        assert (await client.post("/api/push/native", json={**token, "user_id": str(viewer.id)})).status_code == 409
        assert (await client.post("/api/auth/refresh")).status_code == 401
        client.cookies.update(cookies)
        assert (await client.post("/api/auth/refresh")).status_code == 401
    assert await db_session.scalar(select(NativePushToken.token)) is None


async def test_native_logout_with_unknown_token_still_revokes_session(client, editor, session_factory, monkeypatch):
    monkeypatch.setattr("app.auth.native_logout.async_session_maker", session_factory)
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    cookies = dict(client.cookies)
    assert (await client.post("/api/auth/logout", json={"token": "unknown"})).status_code == 200
    assert "access_token" not in client.cookies and "refresh_token" not in client.cookies
    client.cookies.update(cookies)
    assert (await client.get("/api/auth/me")).status_code == 401
    assert (await client.post("/api/auth/refresh")).status_code == 401


async def test_native_logout_falls_back_to_web_logout_when_its_transaction_fails(client, editor, monkeypatch):
    async def broken(*args, **kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr("app.auth.router.logout_native", broken)
    await client.post("/api/auth/login", json={"user_id": str(editor.id), "pin": "135790"})
    cookies = dict(client.cookies)
    assert (await client.post("/api/auth/logout", json={"token": "device"})).status_code == 200
    assert "access_token" not in client.cookies and "refresh_token" not in client.cookies
    client.cookies.update(cookies)
    assert (await client.get("/api/auth/me")).status_code == 401


@pytest.mark.parametrize(("tag", "target"), [("divera-1", "divera"), ("alarm-kp-rueck-2", None), ("firehub-3", None)])
async def test_dispatch_contains_no_incident_details_on_android_or_web(db_session, editor, monkeypatch, tag, target):
    monkeypatch.setattr(settings, "fcm_service_account_file", "fake")
    monkeypatch.setattr(push, "web_push_enabled", lambda: True)
    native = Mock(return_value="accepted")
    web = Mock(return_value="accepted")
    monkeypatch.setattr(fcm, "send", native)
    monkeypatch.setattr(push, "_send_one", web)
    db_session.add(NativePushToken(token="one", user_id=editor.id, platform="android"))
    db_session.add(
        PushSubscription(endpoint="https://fcm.googleapis.com/fcm/send/a", p256dh="k", auth="a", user_id=editor.id)
    )
    await db_session.flush()
    await push.notify_new_alarm(db_session, tag=tag, target=target)
    await db_session.commit()
    await asyncio.gather(*tuple(push._inflight))

    native.assert_called_once()
    message = native.call_args.args[1].payload("one")["message"]
    assert message["notification"] == {"title": "Neuer Einsatz"}
    assert message["data"] == {"url": "/?kpn=divera" if target else "/"}
    assert message["android"]["notification"]["sound"] == "kp_alarm"
    assert message["android"]["notification"]["channel_id"] == "alarm"
    assert tag not in json.dumps(message)
    web.assert_called_once()
    payload = json.loads(web.call_args.args[1])
    assert payload["title"] == "Neuer Einsatz"
    assert payload["body"] == ""
    assert payload["newAlarm"] is True


@pytest.mark.parametrize("configured", [True, False])
async def test_same_recipient_for_web_and_native_and_web_alone_without_key(
    db_session, editor, viewer, monkeypatch, configured
):
    monkeypatch.setattr(settings, "fcm_service_account_file", "fake" if configured else "")
    monkeypatch.setattr(push, "web_push_enabled", lambda: True)
    endpoint = "https://fcm.googleapis.com/fcm/send/example"
    db_session.add(PushSubscription(endpoint=endpoint, p256dh="k", auth="a", user_id=editor.id))
    for token, user in [("one", editor), ("other", viewer), ("gone", editor), ("retry", editor)]:
        db_session.add(NativePushToken(token=token, user_id=user.id, platform="android"))
    await db_session.commit()
    fake = Mock(side_effect=lambda token, msg: {"one": "accepted", "gone": "gone", "retry": "retry"}[token])
    web = Mock(return_value="accepted")
    monkeypatch.setattr(fcm, "send", fake)
    monkeypatch.setattr(push, "_send_one", web)
    sent = await push.broadcast(
        db_session, title="Alarm", body="Test", tag="a", target="divera", urgency="high", user_ids=[editor.id]
    )
    assert sent == (2 if configured else 1)
    web.assert_called_once()
    assert {c.args[0] for c in fake.call_args_list} == ({"one", "gone", "retry"} if configured else set())
    remaining = set(await db_session.scalars(select(NativePushToken.token)))
    assert remaining == ({"one", "retry", "other"} if configured else {"one", "retry", "other", "gone"})


@pytest.mark.parametrize(
    ("status", "code", "message", "expected"),
    [
        (200, "", "", "accepted"),
        (404, "NOT_FOUND", "Requested project was not found", "retry"),
        (403, "PERMISSION_DENIED", "Permission denied", "retry"),
        (404, "UNREGISTERED", "", "gone"),
        (400, "INVALID_ARGUMENT", "The registration token is not a valid FCM registration token", "gone"),
        (400, "INVALID_ARGUMENT", "Invalid notification payload", "retry"),
        (503, "UNAVAILABLE", "", "retry"),
        (0, "", "", "retry"),
    ],
)
def test_fcm_outcome_and_android_payload(monkeypatch, status, code, message, expected):
    creds = Mock(valid=True, token="fake", project_id="test")
    monkeypatch.setattr(fcm, "_credentials", lambda _: creds)
    error = {
        "message": message,
        "details": [{"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": code}],
    }
    post = Mock(
        return_value=Mock(status_code=status, json=lambda: {"error": error}),
        side_effect=None if status else requests.Timeout(),
    )
    monkeypatch.setattr(fcm.requests, "post", post)
    msg = fcm.Message("Test", "Body", "alarm", "atemschutz:t1", 120, status == 200)
    assert fcm.send("fake", msg) == expected
    payload = post.call_args.kwargs["json"]["message"]
    assert payload["data"] == {"url": "/?kpn=atemschutz%3At1"}
    assert payload["android"]["notification"]["channel_id"] == ("alarm" if status == 200 else "hinweise")
    assert payload["android"]["priority"] == "HIGH"
    creds.refresh.assert_not_called()


@pytest.mark.parametrize(
    ("urgent", "sound", "priority"),
    [(True, "kp_alarm", "PRIORITY_MAX"), (False, "default", "PRIORITY_DEFAULT")],
)
def test_android_notification_without_channels(urgent, sound, priority):
    msg = fcm.Message("Test", "Body", "test", None, 120, urgent)
    notification = msg.payload("fake")["message"]["android"]["notification"]
    assert notification["sound"] == sound
    assert notification["notification_priority"] == priority
    assert notification["default_vibrate_timings"] is True
    assert notification["visibility"] == "PUBLIC"


def test_the_tap_names_the_einsatz_the_alarm_is_of():
    msg = fcm.Message("Test", "Body", "alarm", "journal", 120, False, "inc-1")
    assert msg.payload("fake")["message"]["data"] == {"url": "/?kpn=journal&einsatz=inc-1"}
