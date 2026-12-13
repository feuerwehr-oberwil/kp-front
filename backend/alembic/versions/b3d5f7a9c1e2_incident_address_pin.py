"""incidents.address_pin – where a pin no person set came from, or why there is none

Three additive NULLable columns (models · Incident.address_pin, address_no_fit,
address_pin_removed_at). «guess»: this app geocoded the
alarm's address itself on open (its first hit). «no_fit»: the alerting system found no geocoder
hit that fits the address (milestone `address_pin`), so the guess is taken back and «Einsatzdaten
prüfen» names the reason. No backfill: older rows have no answer, and NULL reads as «the pin came
from the alarm or a person», which keeps them as they are.

Revision ID: b3d5f7a9c1e2
Revises: b6d2e8f4a1c3
Create Date: 2026-12-13 12:00:00.000000
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "b3d5f7a9c1e2"
down_revision: str | None = "b6d2e8f4a1c3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("incidents", sa.Column("address_pin", sa.String(length=16), nullable=True))
    op.add_column("incidents", sa.Column("address_no_fit", postgresql.JSONB(astext_type=sa.Text()), nullable=True))
    op.add_column("incidents", sa.Column("address_pin_removed_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("incidents", "address_pin_removed_at")
    op.drop_column("incidents", "address_no_fit")
    op.drop_column("incidents", "address_pin")
