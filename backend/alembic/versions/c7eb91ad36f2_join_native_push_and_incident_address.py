"""Join the native push and incident address migrations.

Either parent can already exist on a tablet trial server. Alembic runs the missing
parent before this revision. The parents change separate tables.
"""

revision = "c7eb91ad36f2"
down_revision = ("b3d5f7a9c1e2", "b73a8e2194cf")
branch_labels = None
depends_on = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
