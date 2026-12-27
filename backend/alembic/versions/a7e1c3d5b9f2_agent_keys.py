"""agent keys, and which one made a change

Revision ID: a7e1c3d5b9f2
Revises: c7eb91ad36f2
Create Date: 2026-12-27 23:30:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "a7e1c3d5b9f2"
down_revision: str | None = "c7eb91ad36f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "agent_keys",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("name", sa.String(80), nullable=False),
        sa.Column("scope", sa.String(16), nullable=False),
        sa.Column("key_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("deployment_config_history", sa.Column("agent", sa.String(80), nullable=True))
    op.add_column("integration_credential_audit", sa.Column("agent", sa.String(80), nullable=True))


def downgrade() -> None:
    op.drop_column("integration_credential_audit", "agent")
    op.drop_column("deployment_config_history", "agent")
    op.drop_table("agent_keys")
