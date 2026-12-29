"""``/api/crew`` – members on their own phone (docs/crew.md).

This file: sign-in, phones, the operator's list, the station's files, the sender's directory. Alarms are
in alarm_api, Termine and messages in agenda_api. The callers and their dependencies are in auth. ⚠️ A member's route reads and writes what belongs to ``member.person`` and nothing
else; an id from the path is always looked up together with the person.
"""

import uuid
from collections import defaultdict
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Request, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import connector_state
from ..config import settings
from ..database import dialect_insert, get_db
from ..deployment_config import read_config
from ..models import Personnel
from ..reference_encoding import etag_matches
from . import agenda, alarms, auth, availability, devices, dispatch, mail, messages, people, snapshots
from .auth import (
    CREW_COOKIE,
    CREW_COOKIE_PATH,
    Admin,
    CurrentMember,
    Operator,
    Sender,
    end_session,
    hold,
    redeem,
    require_enabled,
    touch,
)
from .models import CrewCalendar, CrewDevice, CrewInvite, CrewMember, CrewSession
from .schemas import (
    DeadTokensIn,
    DeviceId,
    DeviceIn,
    DeviceOut,
    DirectoryOut,
    GroupOut,
    InviteIn,
    InviteOut,
    MemberIn,
    MemberOut,
    MeOut,
    PersonOut,
    SessionIn,
    SyncIn,
    SyncOut,
)

router = APIRouter(prefix="/crew", tags=["crew"])

Db = Annotated[AsyncSession, Depends(get_db)]
CrewCookie = Annotated[str | None, Cookie(alias=CREW_COOKIE)]

#: How many Termine and messages the one page gets.
ON_ONE_PAGE = 5


# --- the phone --------------------------------------------------------------------------------


@router.post("/session", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_enabled)])
async def open_session(
    body: SessionIn, request: Request, response: Response, db: Db, cookie: CrewCookie = None
) -> None:
    """Exchange a personal link for a session. The page asks for a tap first: a mail scanner that
    only opens the link must not use it up."""
    await redeem(db, request, response, body.invite, cookie)


@router.delete("/session", status_code=status.HTTP_204_NO_CONTENT)
async def close_session(member: CurrentMember, response: Response, db: Db) -> None:
    await hold(db, member)
    await end_session(db, member.session.id)
    response.delete_cookie(CREW_COOKIE, path=CREW_COOKIE_PATH)


@router.get("/me", response_model=MeOut)
async def me(member: CurrentMember, response: Response, db: Db, cookie: CrewCookie = None) -> MeOut:
    await touch(db, member, response, cookie)
    mine = [g for g in await people.groups(db) if member.person.id in g.members]
    row = await db.get(CrewMember, member.person.id)
    return MeOut(
        person=PersonOut(id=member.person.id, name=member.person.display_name),
        groups=[GroupOut(key=g.key, name=g.name, short=g.short, kind=g.kind) for g in mine],
        officer=any(g.officers for g in mine),
        rings=bool(row and row.rings),
        devices=[devices.device_out(d) for d in await devices.of_person(db, member)],
        status=await availability.of_member(db, member),
        alarms_open=await alarms.open_of_member(db, member),
        next_events=await agenda.coming(db, member.person.id, ON_ONE_PAGE),
        messages=await messages.of_member(db, member, ON_ONE_PAGE),
        has_calendar=await db.get(CrewCalendar, member.person.id) is not None,
        home_area_version=availability.home_area_version((await read_config(db)).crew.homeArea),
    )


@router.put("/devices/{device_id}", response_model=DeviceOut)
async def put_device(device_id: DeviceId, body: DeviceIn, member: CurrentMember, db: Db) -> DeviceOut:
    return devices.device_out(await devices.register(db, member, device_id, body))


# --- the station ------------------------------------------------------------------------------


@router.get("/members", response_model=list[MemberOut])
async def list_members(_op: Operator, db: Db) -> list[MemberOut]:
    """Everybody on the roster: who has a phone that rings, and when it was last heard."""
    roster = (
        (await db.execute(select(Personnel).where(Personnel.is_active.is_(True)).order_by(Personnel.display_name)))
        .scalars()
        .all()
    )
    status_of = await availability.of_people(db, [p.id for p in roster])
    rings = set((await db.execute(select(CrewMember.person_id).where(CrewMember.rings.is_(True)))).scalars())
    addresses = await people.emails(db)
    in_groups: dict[uuid.UUID, list[str]] = defaultdict(list)
    for group in await people.groups(db):
        for person_id in group.members:
            in_groups[person_id].append(group.key)
    phones: dict[uuid.UUID, list[CrewDevice]] = defaultdict(list)
    for device in (await db.execute(people.live_phones())).scalars():
        phones[device.person_id].append(device)
    seen = dict(
        (
            await db.execute(
                select(CrewSession.person_id, func.max(CrewSession.last_seen_at)).group_by(CrewSession.person_id)
            )
        )
        .tuples()
        .all()
    )
    invited = dict(
        (
            await db.execute(
                select(CrewInvite.person_id, func.max(CrewInvite.expires_at))
                .where(CrewInvite.used_at.is_(None), CrewInvite.expires_at > datetime.now(UTC))
                .group_by(CrewInvite.person_id)
            )
        )
        .tuples()
        .all()
    )
    return [
        MemberOut(
            person_id=p.id,
            name=p.display_name,
            groups=in_groups[p.id],
            rings=p.id in rings,
            has_email=p.id in addresses,
            phone_ready=any(people.phone_rings(d) for d in phones[p.id]),
            available=status_of[p.id].available,
            muted=people.all_muted(phones[p.id]),
            invite_open_until=invited.get(p.id),
            last_contact_at=max(
                [d.last_seen_at for d in phones[p.id]] + [t for t in [seen.get(p.id)] if t], default=None
            ),
            devices=[devices.device_out(d) for d in phones[p.id]],
        )
        for p in roster
    ]


async def _lock_person(db: AsyncSession, person_id: uuid.UUID) -> None:
    if person_id not in await people.lock(db, [person_id]):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Person nicht gefunden")


@router.put("/members/{person_id}", status_code=status.HTTP_204_NO_CONTENT)
async def put_member(person_id: uuid.UUID, body: MemberIn, _op: Operator, db: Db) -> None:
    await _lock_person(db, person_id)
    stmt = dialect_insert(db)(CrewMember).values(person_id=person_id, rings=body.rings)
    await db.execute(stmt.on_conflict_do_update(index_elements=["person_id"], set_={"rings": body.rings}))


@router.delete("/members/{person_id}/phones", status_code=status.HTTP_204_NO_CONTENT)
async def end_all_phones(person_id: uuid.UUID, _op: Operator, db: Db) -> None:
    """Sign this member out everywhere. They need a new invitation."""
    await _lock_person(db, person_id)
    await people.end_phones(db, person_id)


@router.delete("/members/{person_id}/phones/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def end_one_phone(person_id: uuid.UUID, device_id: DeviceId, _op: Operator, db: Db) -> None:
    """A lost phone: it stops ringing and is signed out. The member's other phones stay."""
    if not await people.end_phones(db, person_id, device_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Gerät nicht gefunden")


async def _new_invitations(db: AsyncSession, body: InviteIn) -> dict[uuid.UUID, auth.Invitation]:
    if body.person_id is not None:
        await _lock_person(db, body.person_id)
        return {body.person_id: await auth.invite(db, body.person_id, body.replaces)}
    with_phone = people.live_phones().order_by(None).with_only_columns(CrewDevice.person_id)
    wanted = select(Personnel.id).where(Personnel.is_active.is_(True), Personnel.id.not_in(with_phone))
    locked = await people.lock(db, (await db.execute(wanted)).scalars().all())
    # asked again: somebody may have signed in while this call waited
    who = (await db.execute(wanted.where(Personnel.id.in_(locked)))).scalars().all()
    return {person_id: await auth.invite(db, person_id, None) for person_id in who}


@router.post("/invites", response_model=list[InviteOut])
async def invite(body: InviteIn, _op: Operator, db: Db) -> list[InviteOut]:
    """Make personal links, and mail them where the station has a mail service (crew/mail). The
    operator gets each link too, for the QR code. Who has an open link keeps it. The same
    ``operation_id`` again answers for the same people and makes no new link."""
    click, first = await auth.click(db, body.operation_id, body.person_id)
    if first:
        made = await _new_invitations(db, body)
        click.made = {str(person_id): [str(i.id), i.state] for person_id, i in made.items()}
    else:
        made = await auth.made_before(db, click)
    mail_way = mail.available()
    addresses = await people.emails(db) if mail_way else {}
    who = await db.execute(select(Personnel).where(Personnel.id.in_(made)).order_by(Personnel.display_name))
    out: list[InviteOut] = []
    mails: dict[uuid.UUID, mail.Mail] = {}
    for person in who.scalars():
        link = made[person.id]
        # After the «#», so that the secret reaches no server log on the way.
        url = f"{settings.public_url.strip().rstrip('/')}/crew#{link.secret}" if link.secret else None
        # Again with the same reference for the same link: the mail service sends it once.
        if url and link.expires_at and (address := addresses.get(person.id)):
            mails[person.id] = mail.Mail(f"invite:{link.id}", address, person.display_name, url, link.expires_at)
        out.append(
            InviteOut(
                person_id=person.id,
                name=person.display_name,
                invite_id=link.id,
                state=link.state,
                mail=None if url is None else "no_address" if mail_way else "off",
                url=url,
                expires_at=link.expires_at if url else None,
            )
        )
    if mails:
        # A mail must not carry a link that is not stored, and no lock waits for the mail service.
        await db.commit()
        taken = await mail.send(list(mails.values()))
        for row in out:
            if letter := mails.get(row.person_id):
                row.mail = "sent" if letter.external_ref in taken else "not_sent"
    return out


async def _sync_state(db: AsyncSession) -> SyncOut:
    state = (await connector_state.states(db, (snapshots.CONNECTOR,)))[snapshots.CONNECTOR]
    return SyncOut(
        last_attempt=state["lastAttempt"],
        last_success=state["lastSuccess"],
        last_error=state["lastError"],
        files=state["counts"] or {},
        roster=await snapshots.compare_with_roster(db),
    )


@router.get("/sync", response_model=SyncOut)
async def sync_state(_admin: Admin, db: Db) -> SyncOut:
    return await _sync_state(db)


@router.post("/sync", response_model=SyncOut)
async def sync_now(body: SyncIn, _admin: Admin, db: Db) -> SyncOut:
    """Read the station's files now. ``release`` takes one file that was held back, and only that one."""
    try:
        await snapshots.run(db, release=body.release)
    except ValueError as e:
        raise HTTPException(status.HTTP_409_CONFLICT, "Kein Stationsdaten-Index eingerichtet") from e
    return await _sync_state(db)


# --- the sender -------------------------------------------------------------------------------


@router.get("/sender/directory", response_model=DirectoryOut, responses={304: {"description": "Not modified"}})
async def sender_directory(
    _sender: Sender,
    response: Response,
    db: Db,
    if_none_match: Annotated[str | None, Header()] = None,
    x_crew_mode: Annotated[str | None, Header()] = None,
) -> Any:
    """``X-Crew-Mode`` is the sender's own mode: ``off``, ``shadow`` or ``live``."""
    await dispatch.sender_said(db, x_crew_mode)
    doc = await devices.directory(db)
    etag = f'"{doc["version"]}"'
    if etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers={"ETag": etag})
    response.headers["ETag"] = etag
    return {**doc, "generated_at": datetime.now(UTC)}


@router.post("/sender/dead-tokens", status_code=status.HTTP_204_NO_CONTENT)
async def dead_tokens(body: DeadTokensIn, _sender: Sender, db: Db) -> None:
    """The push service refused these for good. Such a phone counts as «rings not» until its next start."""
    await devices.forget_tokens(db, body.devices)
