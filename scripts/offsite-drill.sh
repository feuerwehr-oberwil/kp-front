#!/usr/bin/env bash
# The encrypted off-site backup and its restore, with the backend image's own tools: two nights
# into a stand-in for SharePoint, the source deleted, restored, compared. No network, no secret.
#
#   scripts/offsite-drill.sh <backend image> [--big <GB>] [<postgres image>]
#
# --big measures the memory of a large backup instead. What it checks: backend/tests/offsite_drill.py.
set -euo pipefail
image=${1:?usage: scripts/offsite-drill.sh <backend image> [--big <GB>] [<postgres image>]}
shift
big=()
if [ "${1:-}" = "--big" ]; then big=(--big "$2"); shift 2; fi
postgres=${1:-docker.io/library/postgres:16-alpine}
backend=$(cd "$(dirname "$0")/../backend" && pwd)

name="offsite-drill-$$"
docker network create --internal "$name" > /dev/null
trap 'docker rm -f "$name" > /dev/null 2>&1; docker network rm "$name" > /dev/null' EXIT
docker run -d --rm --name "$name" --network "$name" --network-alias db \
    -e POSTGRES_PASSWORD=drill -e POSTGRES_DB=source "$postgres" > /dev/null

docker run --rm -i --network "$name" -v "$backend/tests:/drill/tests:ro" \
    -e ENVIRONMENT=production -e SECRET_KEY=offsite-drill-only-not-a-credential-000 \
    -e AUTH_SECRET_KEY=offsite-drill-only-not-a-credential-001 \
    -e DATABASE_URL=postgresql+asyncpg://postgres:drill@db:5432/source \
    -e MEDIA_STORAGE_DIR=/tmp/source-files -e PHOTOS_DIR=/tmp/source-files \
    -e PYTHONPATH=/drill -e PYTHONDONTWRITEBYTECODE=1 --entrypoint bash "$image" -euo pipefail -s -- "${big[@]}" <<'IMAGE'
cd "$(dirname "$(find /app -maxdepth 2 -name alembic.ini | head -1)")"
export PATH="$PWD/.venv/bin:$PATH" PYTHONPATH="$PWD:$PYTHONPATH"
for _ in $(seq 60); do pg_isready -qh db && break; sleep 1; done
sleep 1
pg_isready -qh db
echo "$(age --version | sed 's/^/age /'), $(pg_dump --version)"
alembic upgrade head > /dev/null 2>&1
age-keygen -o /tmp/key.txt 2> /dev/null
export DRILL_KEY=/tmp/key.txt OFFSITE_BACKUP_AGE_RECIPIENT="$(age-keygen -y /tmp/key.txt)"
export OFFSITE_BACKUP_TENANT_ID=tenant OFFSITE_BACKUP_CLIENT_ID=client OFFSITE_BACKUP_CLIENT_SECRET=an-app-secret
export OFFSITE_BACKUP_DRIVE_ID='b!drive' OFFSITE_BACKUP_FOLDER_ID=folder-id
python -m tests.offsite_drill "$@"
IMAGE
