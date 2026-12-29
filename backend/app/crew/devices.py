"""The phones, and the directory the sender reads them from."""

import hashlib
import json
from collections import defaultdict
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from ..database import execute_dml
from ..models import Personnel, PersonnelExternalIdentity
from . import people
from .auth import Member, hold
from .models import CrewDevice, CrewMember
from .schemas import DeadToken, DeviceIn, DeviceOut

#: More phones than anybody carries; the bound keeps one session from filling the table.
MAX_DEVICES = 10

_again = HTTPException(status.HTTP_409_CONFLICT, "Bitte nochmals versuchen")


def device_out(device: CrewDevice) -> DeviceOut:
    return DeviceOut(
        id=device.id,
        platform=device.platform,  # type: ignore[arg-type]  # a CrewDevice is only written from DeviceIn
        app_version=device.app_version,
        checks=device.checks,  # type: ignore[arg-type]  # validated from the stored dict
        rings=people.phone_rings(device),
        registered=device.push_token is not None,
        muted=device.muted,
        last_seen_at=device.last_seen_at,
    )


async def of_person(db: AsyncSession, member: Member) -> list[CrewDevice]:
    rows = await db.execute(people.live_phones().where(CrewDevice.person_id == member.person.id))
    return list(rows.scalars())


async def own(db: AsyncSession, member: Member, device_id: str) -> CrewDevice:
    device = await db.get(CrewDevice, device_id)
    if device is None or device.person_id != member.person.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Gerät nicht gefunden")
    return device


async def register(db: AsyncSession, member: Member, device_id: str, body: DeviceIn) -> CrewDevice:
    """Create or renew this phone. The app calls it at every start.

    A phone somebody else is signed in on is only taken over by whoever holds its push token, i.e. by
    the phone itself; knowing its id is not enough to silence another member.

    Without a token the stored one stays: the phone could not read it this time, and the old one may
    well ring. It goes when the phone signs out, an operator ends it, or the push service refuses it.
    """
    this = CrewDevice.id == device_id
    owners = select(CrewDevice.person_id).where(
        or_(this, CrewDevice.push_token == body.push_token) if body.push_token else this
    )
    held = {member.person.id, *(await db.execute(owners)).scalars()}
    await hold(db, member, *held)
    if set((await db.execute(owners)).scalars()) - held:
        raise _again  # another person's phone since the first look
    device = await db.get(CrewDevice, device_id, populate_existing=True)
    itself = device is not None and device.push_token is not None and device.push_token == body.push_token
    if device is not None and device.person_id != member.person.id and not itself:
        raise HTTPException(status.HTTP_409_CONFLICT, "Dieses Gerät gehört zu einer anderen Anmeldung")
    if body.push_token:
        # one token is one phone: an older entry of it would ring it twice
        await execute_dml(
            db,
            delete(CrewDevice)
            .where(CrewDevice.push_token == body.push_token, CrewDevice.id != device_id)
            .execution_options(synchronize_session=False),
        )
    if device is None:
        if len(await of_person(db, member)) >= MAX_DEVICES:
            raise HTTPException(status.HTTP_409_CONFLICT, "Zu viele Geräte – bitte eines abmelden")
        device = CrewDevice(id=device_id, muted=False)
        db.add(device)
    elif device.person_id != member.person.id:
        device.muted = False  # that was the other member's word
    if body.muted is not None:
        device.muted = body.muted
    device.person_id, device.session_id = member.person.id, member.session.id
    device.platform, device.app_version = body.platform, body.app_version
    device.push_token, device.payload_key = body.push_token or device.push_token, body.payload_key
    device.checks = body.checks.model_dump()
    device.last_seen_at = datetime.now(UTC)
    try:
        await db.flush()
    except IntegrityError as e:
        # The same phone or token registered at the same moment. The app registers at every start.
        raise _again from e
    return device


async def forget_tokens(db: AsyncSession, dead: Sequence[DeadToken]) -> None:
    """The push service called these dead. A newer token of the same phone stays."""
    owners = select(CrewDevice.person_id).where(CrewDevice.id.in_([d.device_id for d in dead]))
    await people.lock(db, (await db.execute(owners)).scalars().all())
    for d in dead:
        await execute_dml(
            db,
            update(CrewDevice)
            .where(CrewDevice.id == d.device_id, CrewDevice.push_token == d.push_token)
            .values(push_token=None)
            .execution_options(synchronize_session=False),
        )


async def directory(db: AsyncSession) -> dict[str, Any]:
    """The whole directory without its time stamp; ``version`` is a hash of the rest.

    Everybody on the roster is listed, also without ``rings``, so the sender can compare whom it
    would ring with whom another system addressed. Who switched all their phones off counts as not to
    be rung, so nobody is alarmed about them.
    """
    active = select(Personnel.id).where(Personnel.is_active.is_(True))
    ringing = set((await db.execute(select(CrewMember.person_id).where(CrewMember.rings.is_(True)))).scalars())
    # One look at the phones: a phone and its owner's ``rings`` always agree.
    phones = (await db.execute(people.live_phones().where(CrewDevice.person_id.in_(active)))).scalars().all()
    ringing -= people.muted_among(phones)
    identities: dict[Any, dict[str, str]] = defaultdict(dict)
    for row in (await db.execute(select(PersonnelExternalIdentity))).scalars():
        if "@" not in row.external_id:  # a provider that keys people by e-mail address
            identities[row.personnel_id][row.provider] = row.external_id
    doc: dict[str, Any] = {
        "groups": [
            {"key": g.key, "name": g.name, "codes": g.codes, "kind": g.kind, "members": sorted(map(str, g.members))}
            for g in await people.groups(db)
        ],
        "people": [
            {"id": str(person_id), "rings": person_id in ringing, "identities": identities[person_id]}
            for person_id in (await db.execute(active.order_by(Personnel.id))).scalars()
        ],
        "devices": [
            {
                "device_id": d.id,
                "person_id": str(d.person_id),
                "platform": d.platform,
                "push_token": d.push_token,
                "payload_key": d.payload_key,
            }
            for d in sorted(phones, key=lambda d: d.id)
            if d.push_token and not d.muted
        ],
    }
    version = hashlib.sha256(json.dumps(doc, sort_keys=True).encode()).hexdigest()[:32]
    return {"version": version, **doc}
