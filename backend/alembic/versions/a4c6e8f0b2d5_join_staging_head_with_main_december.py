"""join the staging head with main of 24.12.2026 (staging integration only)

f2b8d4a6c0e5 (the staging-only join) and b3d5f7a9c1e2 (the head of main) both descend from
e7a2c5b9d3f1, so the staging branch has two heads after main came in on 24.12.2026. This empty
revision joins them so `alembic upgrade head` has one target. It lives on the staging branch only.

Revision ID: a4c6e8f0b2d5
Revises: f2b8d4a6c0e5, b3d5f7a9c1e2
Create Date: 2026-12-24 01:00:00.000000
"""

from collections.abc import Sequence

revision: str = "a4c6e8f0b2d5"
down_revision: str | tuple[str, ...] | None = ("f2b8d4a6c0e5", "b3d5f7a9c1e2")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
