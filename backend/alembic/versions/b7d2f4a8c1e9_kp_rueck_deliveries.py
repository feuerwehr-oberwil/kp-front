"""the outbox for an Einsatz opened by hand that goes to KP Rück

Revision ID: b7d2f4a8c1e9
Revises: e3a9c1f7d2b6

One row per Einsatz (app/kp_rueck_send.py), written only while KP_RUECK_ALARM_URL is set. It goes
with its Einsatz (CASCADE).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

from alembic import op

revision: str = "b7d2f4a8c1e9"
down_revision: str | None = "e3a9c1f7d2b6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "kp_rueck_deliveries",
        sa.Column("incident_id", UUID(as_uuid=True), sa.ForeignKey("incidents.id", ondelete="CASCADE"), nullable=False),
        sa.Column("state", sa.String(length=16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sent_address", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("incident_id"),
    )


def downgrade() -> None:
    op.drop_table("kp_rueck_deliveries")
