#!/usr/bin/env bash
# One or more isolated production stacks on one CI runner: each its own compose project, so its own
# database, volumes, app and fake fleet. They share only the image and the runner's processors.
#
#   STACKS="field text" .github/scripts/stacks.sh <command>     # :8000 = field, :8001 = text
#
#   in-memory      Docker's storage in memory: a runner's disk takes ~20 s to unpack the image, memory
#                  8 s. It empties the daemon, so it comes first. Not for «Performance»: its baseline
#                  was measured with the database on the disk.
#   prepare        writes .env, pulls the registry images, starts each database
#   up             boots each app (migrations + seed) and waits until it is ready
#   smoke          health, readiness, seeded roster and login of each stack
#   run <cmd …>    runs the command once per stack, side by side, with STACK and E2E_BASE_URL set;
#                  fails when one of them failed
#   logs [regex]   the app's log lines that match, or every container's whole log
#
# Without STACKS there is one stack under compose's own project name, on :8000 (what a workflow that
# calls `docker compose` itself expects). There is no teardown: the runner goes away with the job.
# Reads SEED_PIN, ADMIN_SECRET, ALARM_WEBHOOK_SECRET and COMPOSE_FILE from the job's env.
set -euo pipefail

read -ra stacks <<< "${STACKS:-}"
[ "${#stacks[@]}" -gt 0 ] || stacks=('')
port() { echo $((8000 + $1)); }
url() { echo "http://localhost:$(port "$1")"; }
# compose for the stack with this index; its port beats the one in .env
compose() { local i=$1; shift; APP_PORT=$(port "$i") docker compose ${stacks[$i]:+-p "kp-${stacks[$i]}"} "$@"; }

# Runs "$@ <index>" for every stack at the same time, each line marked with its stack's name.
each() {
  local pids=() failed=0 i
  for i in "${!stacks[@]}"; do
    { "$@" "$i" 2>&1 | sed -u "s/^/${stacks[$i]:+[${stacks[$i]}] }/"; } & pids+=($!)
  done
  for i in "${!pids[@]}"; do
    wait "${pids[$i]}" || { failed=1; echo "::error::${stacks[$i]:-the stack}: failed (${1})"; }
  done
  return "$failed"
}

in_memory() {
  sudo systemctl stop docker.socket docker
  sudo mount -t tmpfs -o size=8g tmpfs /var/lib/docker
  sudo systemctl start docker
}

prepare() {
  {
    echo "POSTGRES_PASSWORD=ci_test_password"
    echo "SECRET_KEY=$(openssl rand -hex 32)"
    echo "APP_PORT=8000"
    echo "COOKIE_SECURE=false"
    echo "SEED_PIN=$SEED_PIN"
    echo "ADMIN_SECRET=$ADMIN_SECRET"
    echo "ALARM_WEBHOOK_SECRET=$ALARM_WEBHOOK_SECRET"
    # compose pulls ghcr.io/…:${KP_FRONT_TAG:-latest}; `ci` is the image of THIS commit
    # (image.sh, build-image), not the last published release.
    echo "KP_FRONT_TAG=ci"
    # The Karte's weather layer fetches MeteoSwiss radar from the backend; in CI that is outbound
    # traffic, CPU (a radar frame takes ~1 s to render) and a picture that changes with the sky. Off
    # here: the e2e sees «not served», and the perf + visual harnesses answer /api/weather/layer
    # themselves with a canned layer (e2e/*/harness.ts).
    echo "WEATHER_LAYER_ENABLED=false"
  } > .env

  # docker-compose.yml names its Docker Official Images on ECR Public, for the stations that run
  # it. CI does not pull them there: ECR Public meters anonymous clients by source IP, GitHub's
  # runners share theirs, and once the shared allowance is gone every pull is «toomanyrequests:
  # Data limit exceeded» (13.10.2026; «Rate exceeded» past ~1 pull/s before that). An overlay
  # swaps each one for the same image (same tag, same digest) on mirror.gcr.io, Google's cache of
  # Docker Hub; COMPOSE_FILE carries it into every later compose call of the job.
  #
  # It also asks for a starting container's health every second. The file's own first questions
  # come at 5 s, and a boot waited for them twice; once healthy, the file's intervals hold again.
  local overlay="$RUNNER_TEMP/compose.ci.json" img i
  docker compose config --format json | jq '{services: (.services | with_entries(.value = (
      (if (.value.image // "" | startswith("public.ecr.aws/docker/library/"))
        then {image: (.value.image | sub("^public\\.ecr\\.aws/docker/library/"; "mirror.gcr.io/library/"))} else {} end)
      + (if .value.healthcheck then {healthcheck: {start_period: "60s", start_interval: "1s"}} else {} end))))}' > "$overlay"
  export COMPOSE_FILE="$COMPOSE_FILE:$overlay"
  echo "COMPOSE_FILE=$COMPOSE_FILE" >> "$GITHUB_ENV"
  # one at a time, retried
  for img in $(docker compose config --images | grep -v '^ghcr.io/feuerwehr-oberwil/'); do
    echo "pulling $img"
    for i in 1 2 3 4 5; do
      docker pull -q "$img" && break
      [ "$i" = 5 ] && exit 1
      sleep $((i * 5))
    done
  done
  each db
}

db() { compose "$1" up -d --wait --wait-timeout 60 db; }
app() { compose "$1" up -d --wait --wait-timeout 180; } # migrations + seed + readiness

smoke() {
  local base roster user code
  base=$(url "$1")
  curl -fsS "$base/health"; echo
  curl -fsS "$base/ready"; echo   # DB + storage readiness in the real container
  # Roster proves seeding ran; login proves auth + DB write + cookie issuance. An empty roster
  # means seeding was skipped or raised – say so here instead of failing on its first entry.
  roster=$(curl -fsS "$base/api/auth/roster")
  user=$(jq -er '.[0].id' <<< "$roster") \
    || { echo "roster is empty — seeding did not run; see the container logs below"; return 1; }
  # In production the seeded PIN is SEED_PIN, never the seed file's own (see seed.py).
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/api/auth/login" \
    -H 'Content-Type: application/json' -d "{\"user_id\":\"$user\",\"pin\":\"$SEED_PIN\"}")
  test "$code" = 200 || { echo "login smoke failed: HTTP $code"; return 1; }
  echo "image smoke OK"
}

# Each with a cache of its own for the compiled specs: three Playwrights that start together on an empty
# one read each other's half-written files (seen in scripts/check-e2e-suites.mjs, 25.12.2026).
on_stack() {
  local i=${*: -1}
  STACK=${stacks[$i]} E2E_BASE_URL=$(url "$i") PLAYWRIGHT_TRANSFORM_CACHE_DIR="$RUNNER_TEMP/specs-${stacks[$i]}" "${@:1:$#-1}"
}

command=${1:?usage: stacks.sh in-memory|prepare|up|smoke|run|logs}
shift
case "$command" in
  in-memory) in_memory ;;
  prepare) prepare ;;
  up) each app ;;
  smoke) each smoke ;;
  run) each on_stack "$@" ;;
  logs)
    for i in "${!stacks[@]}"; do
      echo "::group::${stacks[$i]:-stack} (:$(port "$i"))"
      if [ $# -gt 0 ]; then compose "$i" logs --no-color app | grep -E "$1" || echo "no such line in the container log"
      else compose "$i" logs --no-color; fi
      echo "::endgroup::"
    done ;;
  *) echo "stacks.sh: unknown command $command" >&2; exit 2 ;;
esac
