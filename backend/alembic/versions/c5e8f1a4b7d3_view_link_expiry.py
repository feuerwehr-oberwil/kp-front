"""incident view_link_expires_at, view_link_ended_key — the Rapport link ends after 90 days

Revision ID: c5e8f1a4b7d3
Revises: a7e1c3d5b9f2
Create Date: 2026-12-29 00:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "c5e8f1a4b7d3"
down_revision: str | None = "a7e1c3d5b9f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("view_link_expires_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("incidents", sa.Column("view_link_ended_key", sa.Text(), nullable=True))
    # A link that is out already gets its 90 days from this migration, whatever its age: the
    # person who holds it was told that it does not end, so none ends on the day of the update.
    op.execute("UPDATE incidents SET view_link_expires_at = now() + interval '90 days' WHERE view_link_key IS NOT NULL")


def downgrade() -> None:
    op.drop_column("incidents", "view_link_ended_key")
    op.drop_column("incidents", "view_link_expires_at")
