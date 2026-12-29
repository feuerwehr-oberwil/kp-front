"""the reference of an alarm by hand, the same for every device

Revision ID: b4d8e2f6a1c7
Revises: a7e1c3d5b9f2
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "b4d8e2f6a1c7"
down_revision: str | None = "a7e1c3d5b9f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "alarm_orders",
        sa.Column("fingerprint", sa.String(64), primary_key=True),
        sa.Column("ref", sa.String(64), nullable=False, unique=True),
        sa.Column("open_tries", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("rang_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_table("alarm_orders")
