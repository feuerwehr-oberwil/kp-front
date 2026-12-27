"""join the staging head with main of 27.12.2026 (staging integration only)

a4c6e8f0b2d5 (the staging-only join) and c7eb91ad36f2 (the head of main) are two heads after main came
in. This empty revision joins them so `alembic upgrade head` has one target. It lives on the staging
branch only.

Revision ID: b5d7f9a1c3e6
Revises: a4c6e8f0b2d5, c7eb91ad36f2
Create Date: 2026-12-27 19:00:00.000000
"""

from collections.abc import Sequence

revision: str = "b5d7f9a1c3e6"
down_revision: str | tuple[str, ...] | None = ("a4c6e8f0b2d5", "c7eb91ad36f2")
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
