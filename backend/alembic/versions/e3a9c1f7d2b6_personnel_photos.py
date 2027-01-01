"""personnel_photos — one small photo per person

Revision ID: e3a9c1f7d2b6
Revises: c5e8f1a4b7d3
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "e3a9c1f7d2b6"
down_revision: str | None = "c5e8f1a4b7d3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "personnel_photos",
        sa.Column("personnel_id", sa.UUID(), sa.ForeignKey("personnel.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("jpeg", sa.LargeBinary(), nullable=False),
        sa.Column("version", sa.UUID(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("personnel_photos")
