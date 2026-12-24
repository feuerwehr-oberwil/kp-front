"""Web-Push subscriptions: VAPID key handout + endpoint registration.

Any logged-in user (editor or viewer) may subscribe their browser — alarm relevance is
crew-wide. The endpoint URL is the natural key: re-subscribing upserts, and the sender
prunes endpoints the push service reports gone.

⚠️ The endpoint is a DESTINATION THIS SERVER POSTS TO, not just a row. It used to be an
unconstrained string from any logged-in user, which made the alarm sender a request forwarder
(SEC-09, 05.09.). Two things bound it now: `app/egress.py` decides where an endpoint may point,
and a per-user cap decides how many of them one login can leave behind.
"""

import asyncio
import hmac
import json
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import partial
from typing import Literal

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request
from jwt import InvalidTokenError
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from .. import fcm
from ..auth.cookies import REFRESH_COOKIE
from ..auth.dependencies import CurrentUser
from ..auth.security import decode_token
from ..config import settings
from ..credentials import get as credential
from ..credentials import load as load_credentials
from ..database import dialect_insert, get_db
from ..egress import EgressRefusedError, require_public_https
from ..models import NativePushToken, PushSubscription, RevokedToken, User
from ..push import NEW_ALARM_ROLES, SUBSCRIPTION_TTL_DAYS, SendOutcome, _send_one, is_known_push_host
from ..push import web_push_enabled as push_enabled
from ..schemas import NativeTokenIn

router = APIRouter(prefix="/push", tags=["push"])

#: Browsers per login. A person carries a phone, a tablet and a station PC, and a browser
#: rotates its endpoint after a while — ten leaves room for that and still bounds the fan-out
#: one login can add to every alarm sweep. The oldest registration goes when the cap is hit.
MAX_SUBSCRIPTIONS_PER_USER = 10

#: Absolute size ceilings on what a browser may register. A Web-Push endpoint is a URL and the
#: keys are short base64 (a P-256 point, a 16-byte auth secret); ~500 KB of «key» was accepted
#: before. Generous enough for any real push service, small enough that the row is not a store
#: (SEC-09, 05.09.). Over the line is a 422, like any other bad field.
MAX_ENDPOINT_CHARS = 2048
MAX_KEY_CHARS = 256

#: «Testalarm senden» — one per browser per minute. The push goes to ONE endpoint the caller owns,
#: so the cap only keeps a stuck finger from spamming the push service (and the person's own tray).
TEST_PUSH_INTERVAL_SECONDS = 60
#: How long a Testalarm waits before it goes out (owner, 24.12.2026): the person locks the phone in
#: this time. Sent at once, it was on the screen a second after the tap and never showed whether a
#: LOCKED phone rings.
TEST_PUSH_DELAY_SECONDS = 10


@dataclass
class _TestPush:
    at: float
    """event-loop time of the tap"""
    outcome: Literal["scheduled", "none"] | SendOutcome = "scheduled"


#: The last Testalarm per endpoint. In memory: a restart loses one that still waits, and
#: ``/test/result`` then answers «none», which the app shows as not sent.
_tests: dict[str, _TestPush] = {}
#: asyncio itself keeps only a weak reference to a task
_test_tasks: set[asyncio.Task[None]] = set()


class SubscriptionKeys(BaseModel):
    p256dh: str = Field(max_length=MAX_KEY_CHARS)
    auth: str = Field(max_length=MAX_KEY_CHARS)


class SubscriptionIn(BaseModel):
    endpoint: str = Field(max_length=MAX_ENDPOINT_CHARS)
    keys: SubscriptionKeys


async def _checked_endpoint(endpoint: str) -> str:
    """The endpoint, or a 422 an operator can read. Resolution runs off the event loop."""
    try:
        host = await anyio.to_thread.run_sync(
            lambda: require_public_https(endpoint, what="Push-Endpunkt", resolve=True)
        )
    except EgressRefusedError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    # SEC-09: public-HTTPS is necessary but not sufficient — an arbitrary public host would still
    # make the alarm sender a request forwarder. Accept only a known push service or an
    # admin-allowlisted one (the send path re-checks this, so a row that predates the policy
    # cannot ship either).
    if not is_known_push_host(host):
        raise HTTPException(status_code=422, detail="Push-Endpunkt: kein bekannter Push-Dienst.")
    return endpoint.strip()


@router.get("/vapid-key")
async def vapid_key(_user: CurrentUser, db: AsyncSession = Depends(get_db)) -> dict:
    """The deployment's VAPID public key — null while push is not configured.

    Reads the credential store fresh: a station that just generated its VAPID pair in
    /admin must be able to subscribe a browser without waiting for anything, and this is
    the endpoint that browser asks first.
    """
    await load_credentials(db)
    return {
        "key": credential("vapid_public_key") or None,
        "enabled": push_enabled(),
        # the Android app's own way (Firebase)
        "native": bool(settings.fcm_service_account_file),
    }


@router.post("/subscriptions", status_code=201)
async def subscribe(body: SubscriptionIn, user: CurrentUser, db: AsyncSession = Depends(get_db)) -> dict:
    endpoint = await _checked_endpoint(body.endpoint)
    now = datetime.now(UTC)
    # ⚠️ Take the parent user's `FOR UPDATE` lock BEFORE the child INSERT below (SEC-09, 05.09.).
    # On Postgres, inserting a row with an FK to `users` grabs a `KEY SHARE` lock on that user
    # row; if the quota's `FOR UPDATE` came AFTER the insert, two concurrent registrations would
    # each hold `KEY SHARE` and deadlock trying to upgrade. Locking the parent first orders the
    # acquisition so a second txn simply waits. (A no-op on SQLite, which serialises writers.)
    await db.execute(select(User.id).where(User.id == user.id).with_for_update())
    existing = (
        await db.execute(select(PushSubscription).where(PushSubscription.endpoint == endpoint))
    ).scalar_one_or_none()
    if existing:
        # ⚠️ Ownership, not an upsert on a shared key: the endpoint is what the push service
        # delivers to, so re-pointing somebody else's row would hand their device's notifications
        # to another login's keys. A NULL-owner (kiosk) row is not ours to claim either — the
        # endpoint is that browser's own capability URL; a logged-in caller who merely knows it
        # must not overwrite its keys (SEC-09, 05.09.). The kiosk row keeps delivering as a kiosk.
        if existing.user_id != user.id:
            raise HTTPException(status_code=403, detail="Dieser Push-Endpunkt gehört einem anderen Konto.")
        existing.p256dh = body.keys.p256dh
        existing.auth = body.keys.auth
        existing.user_id = user.id
        existing.created_at = now  # a renewed registration is not a stale one
    else:
        db.add(
            PushSubscription(
                user_id=user.id, endpoint=endpoint, p256dh=body.keys.p256dh, auth=body.keys.auth, created_at=now
            )
        )
    await db.flush()
    await _enforce_quota(db, user.id, now)
    await db.flush()
    return {"ok": True}


async def _enforce_quota(db: AsyncSession, user_id: uuid.UUID, now: datetime) -> None:
    """Expire this user's stale registrations, then keep only the newest MAX per user.

    ⚠️ Runs under this user's `FOR UPDATE` row lock, which serialises concurrent registrations so
    two parallel POSTs cannot each count < MAX and both insert, jointly overshooting the cap
    (SEC-09, 05.09.). `subscribe` now takes that lock BEFORE its child INSERT so FK-lock
    acquisition stays correctly ordered and cannot deadlock on Postgres; the re-acquisition here
    keeps this function safe to call on its own (a no-op inside the txn that already holds it, and
    a no-op on SQLite, which serialises writers anyway).
    """
    await db.execute(select(User.id).where(User.id == user_id).with_for_update())
    cutoff = now - timedelta(days=SUBSCRIPTION_TTL_DAYS)
    await db.execute(
        delete(PushSubscription).where(PushSubscription.user_id == user_id, PushSubscription.created_at < cutoff)
    )
    rows = list(
        (
            await db.execute(
                select(PushSubscription)
                .where(PushSubscription.user_id == user_id)
                .order_by(PushSubscription.created_at.desc(), PushSubscription.id.desc())
            )
        ).scalars()
    )
    for row in rows[MAX_SUBSCRIPTIONS_PER_USER:]:
        await db.delete(row)


@router.post("/subscriptions/renew")
async def renew(body: SubscriptionIn, db: AsyncSession = Depends(get_db)) -> dict:
    """Renew a registration WITHOUT a session: the subscription's own endpoint + keys are the
    credential (3am sweep §1.3, 23.10.2026).

    The 180-day TTL (``SUBSCRIPTION_TTL_DAYS``) used to be renewable only with a live login,
    so a phone whose session had lapsed silently fell out of the alarm audience. The endpoint is
    a capability URL only that browser holds, and ``p256dh``/``auth`` are its private
    registration — a caller who presents all three IS that browser. Nothing is created and no
    owner changes: an unknown endpoint or a key mismatch answers the same 404, so this cannot be
    used to probe which endpoints exist. The row keeps its user (and so its alarm audience).

    Callers: the readiness card's button, and the service worker on every delivered push
    (public/sw-notify.js · renewOnPush, hunt 11.12.2026) – a phone that still receives alarms
    stays in the audience without being opened.
    """
    endpoint = body.endpoint.strip()
    row = (await db.execute(select(PushSubscription).where(PushSubscription.endpoint == endpoint))).scalar_one_or_none()
    # Compare bytes: compare_digest(str, str) raises on a non-ASCII guess instead of refusing it.
    if row is None or not (
        hmac.compare_digest(row.p256dh.encode("utf-8"), body.keys.p256dh.encode("utf-8"))
        and hmac.compare_digest(row.auth.encode("utf-8"), body.keys.auth.encode("utf-8"))
    ):
        raise HTTPException(status_code=404, detail="Kein solches Push-Abo.")
    row.created_at = datetime.now(UTC)
    await db.flush()
    return {"ok": True, "renewed_at": row.created_at.isoformat()}


@router.post("/native", status_code=201)
async def register_native(
    body: NativeTokenIn, request: Request, user: CurrentUser, db: AsyncSession = Depends(get_db)
) -> dict:
    """Register only when user_id matches this session; an absent or different account returns 409."""
    if body.user_id != user.id:
        raise HTTPException(status_code=409, detail="Konto hat gewechselt.")
    if not settings.fcm_service_account_file:
        raise HTTPException(status_code=409, detail="Native Push-Nachrichten sind nicht eingerichtet.")
    await db.execute(select(User.id).where(User.id == user.id).with_for_update())
    # Logout holds the same lock. An already admitted request must see its revocation here.
    # A concurrent refresh can issue a new access cookie. Logout also revokes that refresh successor.
    jtis = [request.state.access_jti]
    if refresh := request.cookies.get(REFRESH_COOKIE):
        try:
            jtis.append(decode_token(refresh)["jti"])
        except (InvalidTokenError, KeyError) as exc:
            raise HTTPException(status_code=409, detail="Sitzung widerrufen") from exc
    if await db.scalar(select(RevokedToken.jti).where(RevokedToken.jti.in_(jtis)).limit(1)):
        raise HTTPException(status_code=409, detail="Sitzung widerrufen")
    values = {"user_id": user.id, "platform": body.platform, "last_seen_at": datetime.now(UTC)}
    await db.execute(
        dialect_insert(db)(NativePushToken)
        .values(token=body.token, **values)
        .on_conflict_do_update(index_elements=["token"], set_=values)
    )
    excess = (
        select(NativePushToken.token)
        .where(NativePushToken.user_id == user.id)
        .order_by(NativePushToken.last_seen_at.desc(), NativePushToken.token)
        .offset(MAX_SUBSCRIPTIONS_PER_USER)
    )
    await db.execute(delete(NativePushToken).where(NativePushToken.token.in_(excess)))
    return {"ok": True}


@router.delete("/native", status_code=204)
async def unregister_native(body: NativeTokenIn, user: CurrentUser, db: AsyncSession = Depends(get_db)) -> None:
    await db.execute(
        delete(NativePushToken).where(NativePushToken.token == body.token, NativePushToken.user_id == user.id)
    )


class TestPushIn(BaseModel):
    endpoint: str = Field(max_length=MAX_ENDPOINT_CHARS)


async def _registration(
    db: AsyncSession, endpoint: str, user_id: uuid.UUID
) -> NativePushToken | PushSubscription | None:
    """The caller's own registration of this device: a browser's endpoint, or ``native:<token>``."""
    if endpoint.startswith("native:"):
        return await db.scalar(
            select(NativePushToken).where(NativePushToken.token == endpoint[7:], NativePushToken.user_id == user_id)
        )
    return await db.scalar(
        select(PushSubscription).where(PushSubscription.endpoint == endpoint, PushSubscription.user_id == user_id)
    )


@router.post("/test")
async def test_push(body: TestPushIn, user: CurrentUser, db: AsyncSession = Depends(get_db)) -> dict:
    """«Testalarm senden»: one push to THIS browser's registration, so the person sees with their
    own eyes that an alarm would reach this phone (3am sweep §1.1, 23.10.2026).

    It goes out ``delay_seconds`` after the tap, so the person can lock the phone first. The answer
    comes at once (``scheduled``); ``/test/result`` has the push service's.

    Only a row the caller owns — the endpoint is the device's capability URL, and sending to
    somebody else's would be a stranger ringing their phone. 409 while push is not configured,
    429 inside the per-endpoint minute, 404 for a registration this login does not hold.
    """
    endpoint = body.endpoint.strip()
    if endpoint.startswith("native:"):
        if not settings.fcm_service_account_file:
            raise HTTPException(status_code=409, detail="Native Push-Nachrichten sind nicht eingerichtet.")
    elif not push_enabled():
        raise HTTPException(status_code=409, detail="Alarm-Benachrichtigungen sind hier nicht verfügbar.")
    if await _registration(db, endpoint, user.id) is None:
        raise HTTPException(status_code=404, detail="Dieses Gerät ist nicht für Alarme registriert.")
    now = asyncio.get_running_loop().time()
    last = _tests.get(endpoint)
    if last is not None and now - last.at < TEST_PUSH_INTERVAL_SECONDS:
        raise HTTPException(status_code=429, detail="Kein Testalarm gesendet – bitte eine Minute warten.")
    test = _tests[endpoint] = _TestPush(at=now)
    # promise only what this login gets: «Neuer Einsatz» wakes NEW_ALARM_ROLES alone, every other
    # account only the Atemschutz alarms (the readiness card's «Konto» row says the same)
    body_text = (
        "Dieses Gerät bekommt Alarme von KP Front."
        if user.role in NEW_ALARM_ROLES
        else "Dieses Gerät bekommt Atemschutz-Alarme von KP Front – keinen «Neuer Einsatz»."
    )
    factory = async_sessionmaker(db.bind, class_=AsyncSession, expire_on_commit=False)
    task = asyncio.create_task(_send_test(test, endpoint, user.id, body_text, factory))
    _test_tasks.add(task)
    task.add_done_callback(_test_tasks.discard)
    return {"ok": True, "outcome": test.outcome, "delay_seconds": TEST_PUSH_DELAY_SECONDS}


async def _send_test(
    test: _TestPush, endpoint: str, user_id: uuid.UUID, body: str, factory: async_sessionmaker[AsyncSession]
) -> None:
    """The waiting half of ``test_push``. A ``gone`` registration is pruned like in a sweep."""
    await asyncio.sleep(TEST_PUSH_DELAY_SECONDS)
    # read again: somebody may have signed out or switched the notifications off in the meantime
    async with factory() as db:
        row = await _registration(db, endpoint, user_id)
    if row is None:
        test.outcome = "none"
        return
    if isinstance(row, NativePushToken):
        send = partial(fcm.send, row.token, fcm.Message("Testalarm", body, "kp-test", None, 120, True))
    else:
        payload = json.dumps({"title": "Testalarm", "body": body, "tag": "kp-test", "target": None})
        sub = {"endpoint": row.endpoint, "p256dh": row.p256dh, "auth": row.auth}
        send = partial(_send_one, sub, payload, urgency="high")
    test.outcome = await asyncio.to_thread(send)
    if test.outcome == "gone":
        # only what was tried: the device may have registered anew, or for somebody else, meanwhile
        dead = (
            delete(NativePushToken).where(NativePushToken.token == row.token, NativePushToken.user_id == user_id)
            if isinstance(row, NativePushToken)
            else delete(PushSubscription).where(
                PushSubscription.id == row.id,
                PushSubscription.user_id == user_id,
                PushSubscription.p256dh == row.p256dh,
                PushSubscription.auth == row.auth,
            )
        )
        async with factory() as db, db.begin():
            await db.execute(dead)


@router.post("/test/result")
async def test_push_result(body: TestPushIn, _user: CurrentUser) -> dict:
    """What became of this device's last Testalarm: ``scheduled`` while it waits, then the push
    service's answer, not the phone's: ``accepted`` means it took the message, ``gone`` that this
    registration is dead. ``none``: nothing was sent (this server restarted, or the device signed
    out meanwhile). No owner check: the endpoint is a capability only that device holds, and the
    answer says nothing else.
    """
    test = _tests.get(body.endpoint.strip())
    return {"outcome": test.outcome if test else "none"}


@router.delete("/subscriptions", status_code=204)
async def unsubscribe(body: SubscriptionIn, user: CurrentUser, db: AsyncSession = Depends(get_db)) -> None:
    # Removes THIS user's registration of that endpoint, and says nothing either way: whether a
    # row existed is not something a caller needs to learn about another account.
    # (A comment, not a docstring — FastAPI publishes a docstring as the operation description,
    # and docs/openapi.json is a committed contract this change has no business moving.)
    await db.execute(
        delete(PushSubscription).where(
            PushSubscription.endpoint == body.endpoint.strip(), PushSubscription.user_id == user.id
        )
    )
