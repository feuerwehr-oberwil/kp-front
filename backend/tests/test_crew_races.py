"""Giving and taking access at the same moment (crew/people.py · ``lock``). Each request has its own
connection, so this needs Postgres."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text, update
from starlette.requests import Request
from starlette.responses import Response

from app.crew import auth, people
from app.crew.models import PERSONAL_SECRETS, CrewDevice, CrewInvite, CrewSession
from app.models import Personnel
from tests.crew_support import device, invitation, person, phone, set_key, sign_in, switch_on
from tests.ov_support import login


@pytest.fixture
async def anna(client, db_session, editor):
    if db_session.get_bind().dialect.name != "postgresql":
        pytest.skip("requires PostgreSQL row locks and independent transactions")
    await switch_on(db_session)
    await set_key(db_session)
    await login(client, editor)
    return await person(db_session, "Muster Anna", "1")


async def _waits(session_factory, task: asyncio.Task) -> None:
    """Until the database holds a request back."""
    async with session_factory() as db:
        for _ in range(500):
            assert not task.done(), "it did not wait"
            blocked = (
                "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
            )
            if (await db.execute(text(blocked))).scalar_one():
                return
            await db.rollback()
            await asyncio.sleep(0.01)
    raise AssertionError("no request waited")


async def _nothing_left(session_factory, person_id) -> None:
    async with session_factory() as db:
        for table in (CrewSession, CrewDevice, *PERSONAL_SECRETS):
            rows = (await db.execute(select(table).where(table.person_id == person_id))).all()
            assert rows == [], table.__tablename__


async def _invite(session_factory, person_id) -> str:
    async with session_factory() as db:
        secret = (await auth.mint_invite(db, person_id)).secret
        await db.commit()
    return secret


async def _end_all(db, person_id) -> None:
    await people.end_phones(db, person_id)


async def _leave(db, person_id) -> None:
    (await db.get_one(Personnel, person_id)).is_active = False
    await db.flush()


ENDINGS = pytest.mark.parametrize("end", [_end_all, _leave])


@ENDINGS
async def test_a_sign_in_that_waited_for_the_end_is_refused(anna, client, session_factory, end):
    secret = await _invite(session_factory, anna.id)
    async with session_factory() as db:
        await end(db, anna.id)
        late = asyncio.create_task(phone().post("/api/crew/session", json={"invite": secret}))
        await _waits(session_factory, late)
        await db.commit()
    assert (await late).status_code == 401
    await _nothing_left(session_factory, anna.id)


@ENDINGS
async def test_the_end_finds_a_session_that_is_just_being_made(anna, client, session_factory, end):
    secret = await _invite(session_factory, anna.id)
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 1), "method": "POST", "path": "/"})

    async def _ends() -> None:
        async with session_factory() as other:
            await end(other, anna.id)
            await other.commit()

    async with session_factory() as db:
        await auth.redeem(db, request, Response(), secret, None)
        ending = asyncio.create_task(_ends())
        await _waits(session_factory, ending)
        await db.commit()
    await ending
    await _nothing_left(session_factory, anna.id)


async def _registers(member, **body):
    return await member.put("/api/crew/devices/phone-0001", json=device(**body))


async def _signs_out(member):
    return await member.delete("/api/crew/session")


async def _makes_a_calendar(member):
    return await member.post("/api/crew/calendar-token")


WRITES = [_registers, _signs_out, _makes_a_calendar]


@pytest.mark.parametrize("write", WRITES)
@ENDINGS
async def test_a_request_that_waited_for_the_end_writes_nothing(anna, db_session, session_factory, end, write):
    member = await sign_in(db_session, anna)
    async with session_factory() as db:
        await end(db, anna.id)
        late = asyncio.create_task(write(member))
        await _waits(session_factory, late)
        await db.commit()
    assert (await late).status_code == 401
    await _nothing_left(session_factory, anna.id)


async def test_an_ended_phone_does_not_move_to_another_session(anna, client, db_session, session_factory):
    """The phone registers under the member's other session while the operator ends it."""
    old, new = await sign_in(db_session, anna), await sign_in(db_session, anna)
    mine = device()
    assert (await old.put("/api/crew/devices/phone-0001", json=mine)).status_code == 200
    async with session_factory() as db:
        await people.lock(db, [anna.id])
        moves = asyncio.create_task(new.put("/api/crew/devices/phone-0001", json=mine))
        await _waits(session_factory, moves)
        ends = asyncio.create_task(client.delete(f"/api/crew/members/{anna.id}/phones/phone-0001"))
        await db.commit()
    assert (await ends).status_code == 204
    # whoever came first: ended before it moved, the phone is new again under the live session; ended
    # after, that session went too
    moved = (await moves).status_code == 200
    async with session_factory() as db:
        left = (await db.execute(select(CrewDevice.session_id))).scalars().all()
        sessions = (await db.execute(select(CrewSession.id))).scalars().all()
    assert len(sessions) == 1 and set(left) <= set(sessions) and (moved or not left)


async def test_an_invitation_prepared_before_somebody_left_is_not_made(anna, client, session_factory):
    async with session_factory() as db:
        await _leave(db, anna.id)
        late = asyncio.create_task(client.post("/api/crew/invites", json=invitation(anna)))
        await _waits(session_factory, late)
        await db.commit()
    assert (await late).status_code == 404
    await _nothing_left(session_factory, anna.id)


async def test_everything_at_once_never_blocks_itself(anna, client, db_session, session_factory):
    """Two people hand one phone to and fro while operators invite and end, and sessions run out."""
    beat = await person(db_session, "Muster Beat", "2")
    shared = device()

    async def _expire() -> int:
        async with session_factory() as db:
            await db.execute(
                update(CrewSession)
                .where(CrewSession.person_id == beat.id)
                .values(expires_at=datetime.now(UTC) - timedelta(seconds=1))
            )
            await db.commit()
            await people.clean_up(db)
            await db.commit()
        return 204

    for _ in range(12):
        members = [await sign_in(db_session, p) for p in (anna, beat)]
        secrets = [await _invite(session_factory, p.id) for p in (anna, beat)]
        codes = await asyncio.wait_for(
            asyncio.gather(
                *(m.put("/api/crew/devices/phone-0001", json=shared) for m in members),
                *(
                    m.post("/api/crew/session", json={"invite": s})
                    for m, s in zip(members, reversed(secrets), strict=True)
                ),
                *(client.post("/api/crew/invites", json=invitation(p)) for p in (anna, beat, None)),
                *(client.delete(f"/api/crew/members/{p.id}/phones") for p in (beat, anna)),
                *(m.post("/api/crew/calendar-token") for m in members),
                _expire(),
            ),
            20,
        )
        seen = {c if isinstance(c, int) else c.status_code for c in codes}
        assert seen <= {200, 204, 401, 409}, seen
    for p in (anna, beat):
        assert (await client.delete(f"/api/crew/members/{p.id}/phones")).status_code == 204
        await _nothing_left(session_factory, p.id)


async def test_one_click_twice_at_once_makes_one_link(anna, client, db_session):
    everybody = invitation()
    first, second = await asyncio.gather(*(client.post("/api/crew/invites", json=everybody) for _ in range(2)))
    assert (first.status_code, second.status_code) == (200, 200) and first.json() == second.json()
    assert len((await db_session.execute(select(CrewInvite))).all()) == 1


async def test_a_member_opens_a_link_while_the_operator_replaces_it(anna, client, db_session, session_factory):
    for _ in range(10):
        (made,) = (await client.post("/api/crew/invites", json=invitation(anna))).json()
        secret = made["url"].partition("#")[2]
        opened, replaced = await asyncio.wait_for(
            asyncio.gather(
                phone().post("/api/crew/session", json={"invite": secret}),
                client.post("/api/crew/invites", json=invitation(anna, replaces=made["invite_id"])),
            ),
            10,
        )
        assert opened.status_code in (204, 401) and replaced.status_code == 200
        assert replaced.json()[0]["state"] == "new"
        assert (await client.delete(f"/api/crew/members/{anna.id}/phones")).status_code == 204
        await _nothing_left(session_factory, anna.id)
