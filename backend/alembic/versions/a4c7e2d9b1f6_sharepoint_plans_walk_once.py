"""sharepoint_sync_state — the plans area walks once, so a Modul-PDF over the upload cap is named

The plans pull now reports every Modul-PDF it leaves in SharePoint for being over `MAX_UPLOAD_MB`,
with its size (sharepoint_sync · AreaOutcome.oversize). Only a WALK reads the sizes: a plans row
resuming from its delta cursor answers «unverändert» as long as nothing in the folder changes, so
a PDF that was already too big before this build (Mühlematt 22 Modul 6, 33.7 MB, skipped since
06.09.2026) would never reach the report. This drops the plans row's cursor once. The eTag memo
(`files`) stays, so the walk downloads nothing that is already imported.

Undo: none needed – a missing cursor only costs one walk. The downgrade does nothing.

Revision ID: a4c7e2d9b1f6
Revises: f3b8d1a6c2e9
"""

from collections.abc import Sequence

from alembic import op

revision: str = "a4c7e2d9b1f6"
down_revision: str | None = "f3b8d1a6c2e9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("UPDATE sharepoint_sync_state SET delta_token = NULL WHERE area = 'plans'")


def downgrade() -> None:
    pass
