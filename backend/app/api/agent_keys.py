"""Agent keys in the Verwaltung: list, create, revoke (app/auth/agent_keys says what one may do)."""

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import agent_keys
from ..auth.agent_keys import Scope
from ..auth.dependencies import CurrentAdmin
from ..database import get_db
from ..models import AgentKey

router = APIRouter(prefix="/admin/agent-keys", tags=["admin"])


class AgentKeyIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    scope: Scope = "read"


class AgentKeyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    name: str
    scope: Scope
    created_at: datetime
    last_used_at: datetime | None = None


class AgentKeyCreated(AgentKeyOut):
    #: shown once, in this answer; the server keeps only its hash
    key: str


@router.get("", response_model=list[AgentKeyOut])
async def list_agent_keys(_admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> list[AgentKey]:
    query = select(AgentKey).where(AgentKey.revoked_at.is_(None)).order_by(AgentKey.created_at)
    return list((await db.execute(query)).scalars())


@router.post("", response_model=AgentKeyCreated, status_code=201)
async def create_agent_key(body: AgentKeyIn, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> dict:
    row, key = await agent_keys.create(db, body.name.strip(), body.scope)
    return {**AgentKeyOut.model_validate(row).model_dump(), "key": key}


@router.delete("/{key_id}", status_code=204)
async def revoke_agent_key(key_id: uuid.UUID, _admin: CurrentAdmin, db: AsyncSession = Depends(get_db)) -> None:
    """Ends the key and its open sessions. The row stays: the change history names it."""
    row = await db.get(AgentKey, key_id)
    if row is None or row.revoked_at is not None:
        raise HTTPException(status_code=404, detail="Diesen Schlüssel gibt es nicht")
    row.revoked_at = datetime.now(UTC)
