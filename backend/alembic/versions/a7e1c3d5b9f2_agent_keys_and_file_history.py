"""agent keys, which one made a change, and what an upload replaced

Revision ID: a7e1c3d5b9f2
Revises: c7eb91ad36f2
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
    op.create_table(
        "reference_history",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("dataset_id", sa.Text(), nullable=False),
        sa.Column("action", sa.String(16), nullable=False),
        sa.Column("title", sa.Text(), nullable=True),
        sa.Column("storage_key", sa.Text(), nullable=True),
        sa.Column("content_type", sa.Text(), nullable=True),
        sa.Column("source_note", sa.Text(), nullable=True),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("changed_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("agent", sa.String(80), nullable=True),
    )
    op.create_index("ix_reference_history_dataset", "reference_history", ["dataset_id", "id"])


def downgrade() -> None:
    op.drop_index("ix_reference_history_dataset", table_name="reference_history")
    op.drop_table("reference_history")
    op.drop_column("integration_credential_audit", "agent")
    op.drop_column("deployment_config_history", "agent")
    op.drop_table("agent_keys")
