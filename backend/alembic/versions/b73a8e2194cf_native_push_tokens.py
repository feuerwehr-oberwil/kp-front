"""Store each native push token with its current account."""

import sqlalchemy as sa
from alembic import op

revision = "b73a8e2194cf"
down_revision = "a4c7e2d9b1f6"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "native_push_tokens",
        sa.Column("token", sa.Text(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("platform", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column("last_seen_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_native_push_tokens_user_id", "native_push_tokens", ["user_id"])


def downgrade() -> None:
    op.drop_table("native_push_tokens")
