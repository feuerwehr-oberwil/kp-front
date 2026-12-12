"""incidents.source_number — the sender's Einsatz number, for search

KP Rück sends its card number («Einsatz 14») with a hand-over (AlarmIn.number). It was
accepted and dropped, so «Einsatz 14» found nothing in «Alle Einsätze» (Astra hunt
kp-front-X5, 12.12.2026). A nullable column; older records stay NULL.

Revision ID: b6d2e8f4a1c3
Revises: a4c7e2d9b1f6
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b6d2e8f4a1c3"
down_revision: str | None = "a4c7e2d9b1f6"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("source_number", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "source_number")
