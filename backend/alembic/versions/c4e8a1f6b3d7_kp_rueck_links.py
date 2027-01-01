"""the live link to KP Rück

Revision ID: c4e8a1f6b3d7
Revises: b7d2f4a8c1e9

One row per Einsatz that knows, or asks for, its card in KP Rück (app/kp_rueck_link.py), written only
while KP_RUECK_LINK is set. No foreign key: it stays after its Einsatz is deleted, without any value
of it, until KP Rück has heard of it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB, UUID

from alembic import op

revision: str = "c4e8a1f6b3d7"
down_revision: str | None = "b7d2f4a8c1e9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kp_rueck_links",
        sa.Column("incident_id", UUID(as_uuid=True), nullable=False),
        sa.Column("card_id", UUID(as_uuid=True), nullable=True),
        sa.Column("card_number", sa.Integer(), nullable=True),
        sa.Column("status", sa.String(length=16), server_default="unknown", nullable=False),
        sa.Column("released", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("withdrawn", sa.Boolean(), server_default="false", nullable=False),
        sa.Column("turn", sa.Integer(), server_default="0", nullable=False),
        sa.Column("report_open", sa.Integer(), nullable=True),
        sa.Column("shown_leader", sa.Text(), nullable=True),
        sa.Column("in_state", JSONB(), nullable=True),
        sa.Column("in_version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("in_digest", sa.String(length=64), server_default="", nullable=False),
        sa.Column("in_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("out_version", sa.Integer(), server_default="0", nullable=False),
        sa.Column("sent_digest", sa.String(length=64), nullable=True),
        sa.Column("sent_turn", sa.Integer(), server_default="0", nullable=False),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), server_default="0", nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("incident_id"),
    )


def downgrade() -> None:
    op.drop_table("kp_rueck_links")
