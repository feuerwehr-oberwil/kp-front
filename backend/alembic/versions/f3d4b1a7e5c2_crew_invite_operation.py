"""crew module: which click made an invitation

Revision ID: f3d4b1a7e5c2
Revises: e2c3a9f6d4b0
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "f3d4b1a7e5c2"
down_revision: str | None = "e2c3a9f6d4b0"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("crew_invites", sa.Column("operation_id", postgresql.UUID(as_uuid=True), nullable=True))


def downgrade() -> None:
    op.drop_column("crew_invites", "operation_id")
