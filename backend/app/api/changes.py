"""«Letzte Änderungen» of the Status page: what changed at this station, by whom, and one undo each.

One list over three records that existed or have their own reason to: the config history, the file
history (app/reference_history) and the credential log. Undoing ONE change takes only that change
back: a setting somebody changed later stays (app/station_file · merge), and a change that something
newer builds on is not undoable any more. Putting a whole earlier document back is
``POST /api/config/history/{id}/restore``.
"""

from datetime import datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import credentials as creds
from .. import reference_history
from ..auth.dependencies import CurrentAdmin, OptionalUser
from ..config_history import keep_previous
from ..database import get_db
from ..deployment_config import config_row
from ..i18n import set_locale
from ..models import DeploymentConfig, DeploymentConfigHistory, IntegrationCredentialAudit, ReferenceHistory, User
from ..schemas import DeploymentConfigIn, stored_config_for_write
from ..station_file import change_list, comparable, masked, merge

router = APIRouter(prefix="/admin/changes", tags=["admin"])

#: The Verwaltung saves while somebody types: writes of one hand this close together are ONE change.
_BURST = timedelta(minutes=3)


class SettingChange(BaseModel):
    """One setting: ``was``/``now``, or for a list what came, went and was edited."""

    path: str
    was: Any = None
    now: Any = None
    added: list[str] | None = None
    removed: list[str] | None = None
    edited: list[str] | None = None


class Change(BaseModel):
    id: str
    kind: Literal["settings", "file", "key"]
    at: datetime
    #: a person's name, or the agent key's; None = the Verwaltung without a personal login
    by: str | None = None
    agent: bool = False
    #: settings: which path wrote it (api, cli, workbook, branding, geodata, roster)
    source: str | None = None
    settings: list[SettingChange] = Field(default_factory=list)
    #: file, key: what it is about, and what happened (created, replaced, deleted, set, …)
    title: str | None = None
    dataset: str | None = None
    action: str | None = None
    undoable: bool = False


Burst = tuple[list[DeploymentConfigHistory], dict[str, Any]]


async def _bursts(db: AsyncSession, limit: int) -> list[Burst]:
    """The config history as changes, newest first: the kept documents of one burst (newest first)
    and the document that burst led to."""
    query = select(DeploymentConfigHistory).order_by(DeploymentConfigHistory.id.desc()).limit(limit)
    live = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    after = (live.config_json if live else None) or {}
    out: list[Burst] = []
    for row in (await db.execute(query)).scalars():
        last = out[-1][0][-1] if out else None
        if (
            last is not None
            and (last.source, last.replaced_by, last.agent) == (row.source, row.replaced_by, row.agent)
            and last.replaced_at - row.replaced_at <= _BURST
        ):
            out[-1][0].append(row)
        else:
            out.append(([row], after))
        after = row.config_json or {}
    return out


def _full(document: dict[str, Any]) -> dict[str, Any]:
    """A stored document with every section, so one from an older build compares cleanly."""
    return comparable(DeploymentConfigIn.model_validate(document, context={"stored": True}).model_dump(mode="json"))


def _taken_back(burst: Burst, live: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    rows, after = burst
    return merge(_full(after), _full(rows[-1].config_json or {}), _full(live))


@router.get("", response_model=list[Change])
async def list_changes(_admin: CurrentAdmin, db: AsyncSession = Depends(get_db), limit: int = 30) -> list[Change]:
    limit = max(1, min(limit, 100))
    bursts = await _bursts(db, 200)
    files = list(
        (await db.execute(select(ReferenceHistory).order_by(ReferenceHistory.id.desc()).limit(limit))).scalars()
    )
    log = select(IntegrationCredentialAudit).order_by(IntegrationCredentialAudit.id.desc()).limit(limit)
    keys = list((await db.execute(log)).scalars())
    people = {rows[0].replaced_by for rows, _ in bursts} | {f.changed_by for f in files} | {k.actor_id for k in keys}
    query = select(User.id, User.display_name).where(User.id.in_(people - {None}))
    names: dict[Any, str] = {row.id: row.display_name for row in await db.execute(query)}

    live = (await db.execute(select(DeploymentConfig).where(DeploymentConfig.id == 1))).scalar_one_or_none()
    current = (live.config_json if live else None) or {}
    out: list[Change] = []
    for burst in bursts[:limit]:
        rows, after = burst
        found = [
            SettingChange(**c) for c in change_list(masked(_full(rows[-1].config_json or {})), masked(_full(after)))
        ]
        if not found and rows[0].source == "branding":
            found = [SettingChange(path="identity.assets")]
        if not found:
            continue  # a save that changed nothing, or only a hand tick of the setup list
        document, conflicts = _taken_back(burst, current)
        out.append(
            Change(
                id=f"settings-{rows[-1].id}",
                kind="settings",
                at=rows[0].replaced_at,
                by=rows[0].agent or names.get(rows[0].replaced_by),
                agent=bool(rows[0].agent),
                source=rows[0].source,
                settings=found,
                undoable=not conflicts and document != _full(current),
            )
        )
    for f in files:
        out.append(
            Change(
                id=f"file-{f.id}",
                kind="file",
                at=f.at,
                by=f.agent or names.get(f.changed_by),
                agent=bool(f.agent),
                title=f.title,
                dataset=f.dataset_id,
                action=f.action,
                undoable=await reference_history.undoable(db, f),
            )
        )
    for k in keys:
        out.append(
            Change(
                id=f"key-{k.id}",
                kind="key",
                at=k.at,
                by=k.agent or names.get(k.actor_id),
                agent=bool(k.agent),
                title=creds.BY_NAME[k.name].label if k.name in creds.BY_NAME else k.name,
                action=k.action,
            )
        )
    return sorted(out, key=lambda c: c.at, reverse=True)[:limit]


_STALE = "Seither wurde dasselbe nochmals geändert – diese Änderung lässt sich nicht mehr allein zurücknehmen."


@router.post("/{change_id}/undo", status_code=204)
async def undo_change(
    change_id: str, _admin: CurrentAdmin, actor: OptionalUser, db: AsyncSession = Depends(get_db)
) -> None:
    """Take one change back. 409 when something newer changed the same setting or file."""
    kind, _, number = change_id.partition("-")
    actor_id = actor.id if actor else None
    if not number.isdigit() or kind not in ("settings", "file"):
        raise HTTPException(status_code=404, detail="Diese Änderung gibt es nicht")
    if kind == "file":
        entry = await db.get(ReferenceHistory, int(number))
        if entry is None:
            raise HTTPException(status_code=404, detail="Diese Änderung gibt es nicht")
        if not await reference_history.undoable(db, entry):
            raise HTTPException(status_code=409, detail=_STALE)
        await reference_history.restore(db, entry, actor_id)
        await db.commit()  # the page reads the list again straight after
        return

    row = await config_row(db, lock=True)
    burst = next((b for b in await _bursts(db, 200) if b[0][-1].id == int(number)), None)
    if burst is None:
        raise HTTPException(status_code=404, detail="Diese Änderung gibt es nicht")
    live = row.config_json or {}
    document, conflicts = _taken_back(burst, live)
    if conflicts:
        raise HTTPException(status_code=409, detail=_STALE)
    # the logos and the setup ticks are not part of the comparison: they stay as they are
    kept = {k: v for k, v in live.items() if k not in document}
    assets = (live.get("identity") or {}).get("assets")
    whole = {**kept, **document, "identity": {**document["identity"], "assets": assets or {}}}
    stored = stored_config_for_write(whole).model_dump(mode="json")
    await keep_previous(db, "api", actor_id)
    row.config_json = stored
    row.updated_by = actor_id
    await db.commit()
    set_locale(stored["identity"].get("locale"))
    from ..divera import reset_vocabulary_cache  # pulls in the intake graph

    reset_vocabulary_cache()
