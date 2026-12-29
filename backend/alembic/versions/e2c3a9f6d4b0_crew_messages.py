"""crew module: calendar addresses and messages

Revision ID: e2c3a9f6d4b0
Revises: d1b2f8e5c3a9
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "e2c3a9f6d4b0"
down_revision: str | None = "d1b2f8e5c3a9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _time(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=True)


def _person() -> sa.Column:
    return sa.Column(
        "person_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("personnel.id", ondelete="CASCADE"),
        primary_key=True,
    )


def upgrade() -> None:
    op.create_table(
        "crew_calendars",
        _person(),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
    )
    op.create_table(
        "crew_messages",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("program", sa.String(16), nullable=True),
        sa.Column("external_ref", sa.String(200), nullable=True),
        sa.Column(
            "author_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("personnel.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("choices", postgresql.JSONB(), nullable=False),
        _time("answer_until"),
        sa.Column("unknown", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint("program", "external_ref"),
    )
    op.create_index("ix_crew_messages_created_at", "crew_messages", ["created_at"])
    op.create_table(
        "crew_message_people",
        sa.Column(
            "message_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("crew_messages.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        _person(),
        _time("read_at"),
        sa.Column("choice", sa.Text(), nullable=True),
        _time("answered_at"),
    )
    op.create_index("ix_crew_message_people_person_id", "crew_message_people", ["person_id"])


def downgrade() -> None:
    for table in ("crew_message_people", "crew_messages", "crew_calendars"):
        op.drop_table(table)
