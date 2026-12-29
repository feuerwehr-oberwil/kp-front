"""crew module: station files, invitations, sessions and phones of members

Revision ID: c0a1e7d4b2f8
Revises: a7e1c3d5b9f2
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "c0a1e7d4b2f8"
down_revision: str | None = "a7e1c3d5b9f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _now(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _person(**kw: bool) -> sa.Column:
    return sa.Column(
        "person_id",
        postgresql.UUID(as_uuid=True),
        sa.ForeignKey("personnel.id", ondelete="CASCADE"),
        nullable=False,
        **kw,
    )


def upgrade() -> None:
    op.create_table(
        "crew_snapshots",
        sa.Column("kind", sa.String(32), primary_key=True),
        sa.Column("provider", sa.String(32), nullable=False),
        sa.Column("generated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("doc", postgresql.JSONB(), nullable=False),
        sa.Column("people", postgresql.JSONB(), nullable=False),
    )
    op.create_table(
        "crew_members",
        _person(primary_key=True),
        sa.Column("rings", sa.Boolean(), server_default="false", nullable=False),
    )
    op.create_table(
        "crew_invites",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _person(),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        _now("created_at"),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_crew_invites_person_id", "crew_invites", ["person_id"])
    op.create_table(
        "crew_sessions",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        _person(),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        _now("created_at"),
        _now("last_seen_at"),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_crew_sessions_person_id", "crew_sessions", ["person_id"])
    op.create_table(
        "crew_devices",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column(
            "session_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("crew_sessions.id", ondelete="CASCADE"),
            nullable=False,
        ),
        _person(),
        sa.Column("platform", sa.String(16), nullable=False),
        sa.Column("push_token", sa.Text(), nullable=True, unique=True),
        sa.Column("payload_key", sa.String(64), nullable=False),
        sa.Column("app_version", sa.String(32), nullable=False),
        sa.Column("checks", postgresql.JSONB(), nullable=False),
        sa.Column("muted", sa.Boolean(), server_default="false", nullable=False),
        _now("created_at"),
        _now("last_seen_at"),
    )
    op.create_index("ix_crew_devices_session_id", "crew_devices", ["session_id"])
    op.create_index("ix_crew_devices_person_id", "crew_devices", ["person_id"])


def downgrade() -> None:
    for table in ("crew_devices", "crew_sessions", "crew_invites", "crew_members", "crew_snapshots"):
        op.drop_table(table)
