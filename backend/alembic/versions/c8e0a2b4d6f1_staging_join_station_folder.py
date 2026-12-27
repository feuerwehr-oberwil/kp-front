"""staging only: join main's agent keys with staging's own joins

Revision ID: c8e0a2b4d6f1
Revises: a7e1c3d5b9f2, b5d7f9a1c3e6
"""

from collections.abc import Sequence

revision: str = "c8e0a2b4d6f1"
down_revision: str | Sequence[str] | None = ("a7e1c3d5b9f2", "b5d7f9a1c3e6")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
