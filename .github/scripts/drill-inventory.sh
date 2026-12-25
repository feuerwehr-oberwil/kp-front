#!/usr/bin/env bash
# What a deployment holds, one line each and sorted, so two deployments compare with `diff`:
#   rows <table> <count> <md5>    every table of the database; the md5 covers every value of every row
#   file <path> <sha256>          every file a backup carries (app/backup.py · pin_blobs)
# Used by .github/workflows/restore-drill.yml. Reads the compose project the environment names; the
# app may be stopped.
set -euo pipefail

docker compose up -d --wait db >/dev/null 2>&1
docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -At -F " "' <<'SQL' | LC_ALL=C sort
SELECT 'rows', table_name,
       (xpath('/row/c/text()', query_to_xml(format(
         $q$SELECT concat_ws(' ', count(*), md5(string_agg(md5(t::text), '' ORDER BY md5(t::text)))) AS c FROM public.%I t$q$, table_name), false, true, '')))[1]::text
FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';
SQL

docker compose run --rm --no-deps -T app sh -c '
  cd /data/storage
  find . -mindepth 1 \( -name ".*" -o -path ./backups -o -path ./plan-tiles -o -path ./app-files \) -prune -o -type f -exec sha256sum {} +
' </dev/null | awk '{ print "file", $2, $1 }' | LC_ALL=C sort
