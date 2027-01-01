"""the live link's shared values and photos

Revision ID: f1b6d9a3c8e5
Revises: c4e8a1f6b3d7

What is known of the address and the contact both apps may write, and the photos a device counted in
the Verlauf (app/kp_rueck_link.py).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision: str = "f1b6d9a3c8e5"
down_revision: str | None = "c4e8a1f6b3d7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("kp_rueck_links", sa.Column("photo_ids", JSONB(), nullable=True))
    op.add_column("kp_rueck_links", sa.Column("tracks", JSONB(), nullable=True))


def downgrade() -> None:
    op.drop_column("kp_rueck_links", "tracks")
    op.drop_column("kp_rueck_links", "photo_ids")
