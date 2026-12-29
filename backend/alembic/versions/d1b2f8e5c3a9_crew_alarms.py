"""crew module: alarms, answers, receipts and availability

Revision ID: d1b2f8e5c3a9
Revises: c0a1e7d4b2f8
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "d1b2f8e5c3a9"
down_revision: str | None = "c0a1e7d4b2f8"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _time(name: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def _person(**kw: bool) -> sa.Column:
    return sa.Column(
        "person_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("personnel.id", ondelete="CASCADE"),
        nullable=False,
        **kw,
    )


def _alarm() -> sa.Column:
    return sa.Column("alarm_id", sa.String(100), sa.ForeignKey("crew_alarms.id", ondelete="CASCADE"), primary_key=True)


def upgrade() -> None:
    op.create_table(
        "crew_alarms",
        sa.Column("id", sa.String(100), primary_key=True),
        sa.Column("rev", sa.BigInteger(), nullable=False),
        sa.Column("revs", postgresql.JSONB(), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("mode", sa.String(16), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("address", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("lat", sa.Float(), nullable=True),
        sa.Column("lng", sa.Float(), nullable=True),
        sa.Column("group_keys", postgresql.JSONB(), nullable=False),
        _time("dispatched_at"),
        _time("closed_at", nullable=True),
    )
    op.create_index("ix_crew_alarms_dispatched_at", "crew_alarms", ["dispatched_at"])
    op.create_table(
        "crew_alarm_people",
        _alarm(),
        _person(primary_key=True),
        sa.Column("answer", sa.String(16), nullable=True),
        _time("answered_at", nullable=True),
        sa.Column("early", postgresql.JSONB(), server_default="[]", nullable=False),
    )
    op.create_index("ix_crew_alarm_people_person_id", "crew_alarm_people", ["person_id"])
    op.create_table(
        "crew_receipts",
        _alarm(),
        sa.Column("device_id", sa.String(64), primary_key=True),
        sa.Column("rev", sa.BigInteger(), primary_key=True, autoincrement=False),
        _person(),
        _time("received_at"),
        sa.Column("rang", sa.Boolean(), nullable=False),
    )
    op.create_index("ix_crew_receipts_person_id", "crew_receipts", ["person_id"])
    op.create_table(
        "crew_dispatches",
        sa.Column("external_ref", sa.String(200), primary_key=True),
        sa.Column("group_keys", postgresql.JSONB(), nullable=False),
        sa.Column("person_ids", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_table(
        "crew_statuses",
        _person(primary_key=True),
        sa.Column("manual", sa.Boolean(), nullable=True),
        _time("manual_until", nullable=True),
        _time("manual_at", nullable=True),
        sa.Column("location", sa.Boolean(), nullable=True),
        _time("location_at", nullable=True),
        sa.Column("early", postgresql.JSONB(), server_default="[]", nullable=False),
    )
    op.create_table(
        "crew_absences",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _person(),
        _time("starts_at"),
        _time("ends_at"),
    )
    op.create_index("ix_crew_absences_person_id", "crew_absences", ["person_id"])


def downgrade() -> None:
    for table in (
        "crew_absences",
        "crew_statuses",
        "crew_dispatches",
        "crew_receipts",
        "crew_alarm_people",
        "crew_alarms",
    ):
        op.drop_table(table)
