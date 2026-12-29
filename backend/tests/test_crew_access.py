"""Who a crew session is – and is not (docs/crew.md): the sign-in, its end, and every other door."""

import re
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.auth.cookies import ACCESS_COOKIE, ADMIN_COOKIE, REFRESH_COOKIE
from app.auth.incident_link import LINK_COOKIE
from app.crew import people
from app.crew.auth import CREW_COOKIE, hash_secret, invite_limiter, mint_invite
from app.crew.models import CrewDevice, CrewInvite, CrewSession
from tests.conftest import _make_user
from tests.crew_support import bearer, device, invitation, person, phone, set_key, sign_in, statements, switch_on
from tests.ov_support import login
from tests.test_route_auth import PUBLIC, _mounted

NIL = "00000000-0000-0000-0000-000000000000"


@pytest.fixture(autouse=True)
def _full_bucket():
    invite_limiter.reset()


def _url(path: str) -> str:
    return re.sub(r"\{[^}]*\}", NIL, path)


def _as_every_cookie(secret: str) -> dict[str, str]:
    """The crew secret, offered in its own cookie and in each of the app's others."""
    names = (CREW_COOKIE, ACCESS_COOKIE, REFRESH_COOKIE, ADMIN_COOKIE, LINK_COOKIE)
    return {"Cookie": "; ".join(f"{n}={secret}" for n in names)}


async def test_every_other_route_refuses_a_crew_session(client, db_session):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    assert (await member.get("/api/crew/me")).status_code == 200
    secret = member.cookies[CREW_COOKIE]
    walked = 0
    async with phone() as c:
        for method, path, _guarded in _mounted():
            if path.startswith("/api/crew") or (method, path) in PUBLIC:
                continue
            walked += 1
            for headers in ({"Cookie": f"{CREW_COOKIE}={secret}"}, _as_every_cookie(secret)):
                r = await c.request(method, _url(path), headers=headers)
                assert r.status_code in (401, 403), (method, path, r.status_code)
                c.cookies.clear()
    assert walked > 200


async def test_an_open_route_answers_a_crew_session_like_a_stranger(client, db_session):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    cookie = {"Cookie": f"{CREW_COOKIE}={member.cookies[CREW_COOKIE]}"}
    async with phone() as stranger:
        for path in ("/api/config", "/api/auth/roster", "/api/admin/session", "/api/monitor"):
            assert (await phone().get(path, headers=cookie)).json() == (await stranger.get(path)).json(), path


async def test_member_routes_refuse_an_operator_and_operator_routes_a_member(client, db_session, editor, admin_login):
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    member = await sign_in(db_session, who)
    await login(client, editor)
    await admin_login(client)
    assert (await client.get("/api/crew/me")).status_code == 401
    assert (await client.put("/api/crew/devices/phone-0001", json=device())).status_code == 401
    for method, path, body in (
        ("GET", "/api/crew/members", None),
        ("PUT", f"/api/crew/members/{who.id}", {"rings": True}),
        ("POST", "/api/crew/invites", invitation(who)),
        ("GET", "/api/crew/sync", None),
        ("POST", "/api/crew/sync", {}),
        ("GET", "/api/crew/sender/directory", None),
    ):
        assert (await member.request(method, path, json=body)).status_code in (401, 403), path


async def test_a_viewer_is_no_operator(client, db_session):
    await switch_on(db_session)
    await login(client, await _make_user(db_session, username="einsatzleiter", role="el"))
    assert (await client.get("/api/crew/members")).status_code == 403


async def test_everything_is_off_until_the_station_switches_it_on(client, db_session, editor):
    who = await person(db_session, "Muster Anna", "1")
    secret = (await mint_invite(db_session, who.id)).secret
    await db_session.commit()
    await set_key(db_session)
    await login(client, editor)
    assert (await client.post("/api/crew/session", json={"invite": secret})).status_code == 404
    assert (await client.get("/api/crew/me")).status_code == 404
    assert (await client.get("/api/crew/members")).status_code == 404
    async with phone() as stranger:
        for path in ("me", "members", "sync", "sender/directory"):
            assert (await stranger.get(f"/api/crew/{path}")).status_code == 404, path
    assert (await client.get("/api/crew/sender/directory", headers=bearer())).status_code == 404


async def test_one_invitation_works_once(client, db_session, editor):
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    await login(client, editor)
    [made] = (await client.post("/api/crew/invites", json=invitation(who))).json()
    assert made["name"] == "Muster Anna" and made["mail"] == "off"
    secret = made["url"].split("/crew#")[1]
    stored = (await db_session.execute(select(CrewInvite))).scalar_one()
    assert secret not in stored.token_hash
    first, second = phone(), phone()
    r = await first.post("/api/crew/session", json={"invite": secret})
    assert r.status_code == 204
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "path=/api/crew;" in f"{cookie};"
    assert (await second.post("/api/crew/session", json={"invite": secret})).status_code == 401
    assert (await second.get("/api/crew/me")).status_code == 401
    assert (await first.get("/api/crew/me")).json()["person"] == {"id": str(who.id), "name": "Muster Anna"}


async def test_an_old_and_a_replaced_invitation_are_refused(client, db_session):
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    replaced = (await mint_invite(db_session, who.id)).secret
    late = (await mint_invite(db_session, who.id)).secret
    row = (await db_session.execute(select(CrewInvite).where(CrewInvite.token_hash == hash_secret(late)))).scalar_one()
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()
    for secret in (replaced, late, "x" * 43):
        assert (await client.post("/api/crew/session", json={"invite": secret})).status_code == 401


async def test_who_leaves_the_roster_is_out_at_once_and_stays_out(client, db_session):
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    member = await sign_in(db_session, who)
    assert (await member.put("/api/crew/devices/phone-0001", json=device())).status_code == 200
    unused = (await mint_invite(db_session, who.id)).secret
    who.is_active = False
    await db_session.commit()
    assert (await member.get("/api/crew/me")).status_code == 401
    assert (await client.post("/api/crew/session", json={"invite": unused})).status_code == 401
    await people.clean_up(db_session)
    who.is_active = True
    await db_session.commit()
    assert (await member.get("/api/crew/me")).status_code == 401
    assert (await client.post("/api/crew/session", json={"invite": unused})).status_code == 401
    assert (await db_session.execute(select(CrewDevice))).first() is None


async def test_signing_out_ends_the_session_and_its_phone(client, db_session):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    await member.put("/api/crew/devices/phone-0001", json=device())
    kept = member.cookies[CREW_COOKIE]
    r = await member.delete("/api/crew/session")
    assert r.status_code == 204 and "path=/api/crew;" in f"{r.headers['set-cookie'].lower()};"
    assert CREW_COOKIE not in member.cookies
    assert (await phone().get("/api/crew/me", headers={"Cookie": f"{CREW_COOKIE}={kept}"})).status_code == 401
    assert (await db_session.execute(select(CrewDevice))).first() is None


async def test_out_of_the_roster_and_back_in_needs_a_new_invitation(client, db_session, editor):
    """Without the minute job in between."""
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    member = await sign_in(db_session, who)
    unused = (await mint_invite(db_session, who.id)).secret
    await db_session.commit()
    await login(client, editor)
    assert (await client.delete(f"/api/personnel/{who.id}")).status_code == 200
    await db_session.refresh(who)
    who.is_active = True
    await db_session.commit()
    assert (await member.get("/api/crew/me")).status_code == 401
    assert (await member.post("/api/crew/session", json={"invite": unused})).status_code == 401


async def test_a_station_without_the_module_deletes_nothing_when_somebody_leaves(client, db_session, engine):
    who = await person(db_session, "Muster Anna", "1")
    who.is_active = False
    with statements(engine) as seen:
        await db_session.commit()
    assert not [s for s in seen if s.startswith("DELETE")]


async def test_who_leaves_while_the_module_is_off_again_is_signed_out(client, db_session):
    await switch_on(db_session)
    who = await person(db_session, "Muster Anna", "1")
    await sign_in(db_session, who)
    await switch_on(db_session, enabled=False)
    who.is_active = False
    await db_session.commit()
    assert (await db_session.execute(select(CrewSession.id))).first() is None


async def test_the_same_phone_signs_in_again(client, db_session):
    """The same person keeps the phone without a gap; for another person it goes with the old session."""
    await switch_on(db_session)
    anna = await person(db_session, "Muster Anna", "1")
    beat = await person(db_session, "Muster Beat", "2")
    member = await sign_in(db_session, anna)
    await member.put("/api/crew/devices/phone-0001", json=device())
    for who, phones in ((anna, 1), (beat, 0)):
        secret = (await mint_invite(db_session, who.id)).secret
        await db_session.commit()
        assert (await member.post("/api/crew/session", json={"invite": secret})).status_code == 204
        me = (await member.get("/api/crew/me")).json()
        assert (me["person"]["name"], len(me["devices"])) == (who.display_name, phones)
        assert len((await db_session.execute(select(CrewSession.id))).all()) == 1


async def test_a_session_ends_after_its_time_and_use_renews_it(client, db_session):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    row = (await db_session.execute(select(CrewSession))).scalar_one()
    row.expires_at = datetime.now(UTC) + timedelta(days=30)
    await db_session.commit()
    renewed = (await member.get("/api/crew/me")).headers["set-cookie"].lower()
    assert CREW_COOKIE in renewed and "path=/api/crew;" in f"{renewed};"
    await db_session.refresh(row)
    assert row.expires_at > datetime.now(UTC) + timedelta(days=399)
    row.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await db_session.commit()
    assert (await member.get("/api/crew/me")).status_code == 401


async def test_a_foreign_page_cannot_write_with_the_crew_cookie(client, db_session):
    await switch_on(db_session)
    member = await sign_in(db_session, await person(db_session, "Muster Anna", "1"))
    r = await member.delete("/api/crew/session", headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert (await member.get("/api/crew/me")).status_code == 200
