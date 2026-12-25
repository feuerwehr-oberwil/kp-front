# KP Front — task runner.  Run `just` (or `just --list`) to see everything.
# Frontend: pnpm + Vite.  Backend: uv + FastAPI + Postgres.  Most recipes are thin
# wrappers over the underlying tools — see README.md / docs/DEPLOYMENT.md for context.
#
# Three conventions worth knowing before you edit this file:
#   · `[group('…')]` is what puts a recipe under a heading in `just --list` — a comment
#     banner would only be visible in this file, not in the listing.
#   · `just --list` shows the LAST comment line above a recipe — keep the summary there and
#     put the caveats in the lines above it.
#   · File arguments go through `absolute_path()`, so paths are relative to where YOU are,
#     not to the backend/ directory the admin CLIs run from.

# Dev backend port. NOT 8000: that one is usually taken by a local kp-rueck, and a silent
# port clash sends the frontend's /api calls to the wrong app. Override: `just api_port=8000 dev`.
api_port := "8001"
api_url := "http://localhost:" + api_port

default:
    @just --list --unsorted

# --- Setup -------------------------------------------------------------------

# (A DEVELOPER machine: needs pnpm and uv. This is not the self-host path — a station server
# has neither, and never runs `just` at all. That path is `self-host` below, which is plain
# bash + docker on purpose.)
# Install ALL deps (frontend + backend) — run this once after cloning.
[group('Setup')]
setup:
    pnpm install
    cd backend && uv sync --extra dev --extra georef
    @echo "\033[1;32m✓ Setup complete. Next: 'just demo-load' (demo data), then 'just dev' (db + backend + frontend).\033[0m"

# (The real entry point is `bash scripts/setup.sh` — this recipe is only here so a developer
# who lives in `just --list` can find it. It asks for the domain and the port and decides the
# things people get wrong from those two answers: COOKIE_SECURE, the tls profile, a free
# APP_PORT, KP_FRONT_TAG, and all four secrets. Pass flags through: `just self-host --build`,
# `just self-host --yes --lan`.)
# Guided first-run install of a station server — asks three questions, then starts the stack.
[group('Setup')]
self-host *args:
    bash scripts/setup.sh {{args}}

# (The non-interactive half of `self-host`, and the same code: it generates the secrets and
# stops. Nothing is asked, nothing is started — you set DOMAIN / APP_PORT / APP_BIND /
# COOKIE_SECURE / KP_FRONT_TAG in the .env yourself and run `docker compose up -d`.)
# Generate a deployment .env with all four required secrets (POSTGRES_PASSWORD / SECRET_KEY / ADMIN_SECRET / SEED_PIN).
[group('Setup')]
init-env:
    bash scripts/init-env.sh

# --- Operations  (the scripts a station runs; `just` is never required for them) ----

# (Read-only: it starts and stops nothing. Walks host → stack → app → backups and names the
# fix for each thing it finds, using the same diagnosis `setup.sh` prints on a failed install —
# one implementation, in scripts/lib.sh. A station runs `bash scripts/doctor.sh` directly.)
# Check a deployment and say what is wrong with it, in plain language.
[group('Operations')]
doctor *args:
    @bash scripts/dev-behind.sh
    bash scripts/doctor.sh {{args}}

# (⚠️ DESTRUCTIVE — it drops the schema and refills the asset volume. Confirmation is the typed
# word `restore`, not y/N. Restores the database and the storage volume TOGETHER, because a
# database restored against a mismatched volume leaves media rows pointing at blobs that are not
# there. `--dry-run` first – it restores nothing, but it does START the db container to read what
# it would replace, so it is not read-only on a stopped stack. Deliberately a script and never a
# button: you need it when the app is down.)
# Restore a deployment from a backup pair — run the drill once before you rely on it.
[group('Operations')]
restore *args:
    bash scripts/restore.sh {{args}}

# (Read-only: the database session is switched to read-only before the first query. `id` is an
# incident id, a unique prefix, or `latest`. Pass the Railway logs as `--logs app.jsonl --http
# http.jsonl` and a post-mortem's JSON dumps as `--dump DIR`. Paths are relative to where you
# are, like every file argument here. Exit 0 = clean, 1 = findings, 2 = could not run.)
# The post-Einsatz check: crashes, HTTP errors, clock jumps, duplicates, PIN prompts, vehicles.
[group('Operations')]
[positional-arguments]
postcheck id *args:
    #!/usr/bin/env bash
    set -euo pipefail
    # "$@" keeps every argument whole (a path with a space stays one argument). The paths given
    # to --logs / --http / --dump, as `--logs FILE` or `--logs=FILE`, are made absolute HERE,
    # where you typed them, because the CLI runs from backend/ (its .env is read from there).
    cd "{{invocation_directory()}}"
    shift  # $1 is the incident
    out=()
    want_path=0
    for a in "$@"; do
      if [ "$want_path" = 1 ]; then
        out+=("$(realpath -m -- "$a")"); want_path=0; continue
      fi
      case "$a" in
        --logs|--http|--dump) out+=("$a"); want_path=1 ;;
        --logs=*|--http=*|--dump=*) out+=("${a%%=*}=$(realpath -m -- "${a#*=}")") ;;
        *) out+=("$a") ;;
      esac
    done
    cd "{{justfile_directory()}}/backend"
    uv run python -m app.admin_postcheck "{{id}}" ${out[@]+"${out[@]}"}

# (Overwrites the Railway `staging` environment's database and volume; prod is only read. It
# empties prod's push subscriptions and webhooks in the copy – docs/DEPLOYMENT.md §3a.)
# Copy prod into the Railway staging environment (`--db-only` skips the volume).
[group('Operations')]
staging-refresh *args:
    bash scripts/railway-staging-refresh.sh {{args}}

# Railway staging is stopped between test sessions: its scheduler and the Divera poll keep it
# busy around the clock, so App Sleeping never kicks in and it bills like a second prod. The
# project is pinned rather than taken from `railway link`, which may point at the demo.
staging_project := "cd015874-865f-4a39-8a3c-499751a9ec15"

# (Database first, so the app does not boot against nothing. The app comes from the latest
# commit on the `staging` branch; a push there also starts it, but never the database.)
# Start the stopped Railway staging environment.
[group('Operations')]
staging-up:
    railway redeploy --from-source -p {{staging_project}} -e staging -s Postgres -y
    railway redeploy --from-source -p {{staging_project}} -e staging -s kp-front -y

# (Removes the running deployments only – database volume, storage and variables stay. A
# service that is already stopped is skipped: `railway down` fails on it, hence the `-`.)
# Stop the Railway staging environment so it stops billing; `just staging-up` brings it back.
[group('Operations')]
staging-down:
    -railway down -p {{staging_project}} -e staging -s kp-front -y
    -railway down -p {{staging_project}} -e staging -s Postgres -y

# --- Development -------------------------------------------------------------

# THE dev command: Postgres + backend + frontend in one terminal (Ctrl+C stops all).
[group('Development')]
dev: db migrate
    #!/usr/bin/env bash
    set -euo pipefail
    printf '\033[1;34m→ API  http://localhost:%s   ·   App  http://localhost:5188  (Ctrl+C stops both)\033[0m\n' '{{api_port}}'
    # PINs are peppered with SECRET_KEY (app/auth/security.py), so the dev backend must run
    # under the SAME key the dev DB's users were hashed with — the one in the root .env.
    # ONLY that var: the rest of .env is the docker deployment's config (real Divera/Traccar
    # keys) and must not leak into a dev server. Without it every boot mints a
    # throwaway key and every login answers «Falsche PIN».
    (cd backend && SECRET_KEY="$(grep -m1 '^SECRET_KEY=' ../.env 2>/dev/null | cut -d= -f2- || true)" uv run uvicorn app.main:app --reload --port {{api_port}}) &
    api=$!
    # Ctrl+C reaches both directly (same process group). The trap covers the other exit paths —
    # vite crashing or being quit leaves nothing holding {{api_port}}. `uv run` passes the
    # signal on to uvicorn, and the database is a container: it stays up until 'just db-stop'.
    trap 'kill $api 2>/dev/null' EXIT
    # Vite in the foreground, so quitting it ends the recipe (and the trap takes the backend down).
    VITE_API_PROXY='{{api_url}}' pnpm dev

# (`--no-recreate` here and in every recipe below: one dev Postgres serves every worktree, and
# compose recreates a running container when another checkout calls `up` – killing any backend
# run in flight there, 30.10.2026.)
# Start the dev Postgres (docker-compose.dev.yml, localhost:5434) — waits until it's healthy.
[group('Development')]
db:
    docker compose -f docker-compose.dev.yml up -d --wait --no-recreate
    @echo "\033[1;32m✓ Dev Postgres on localhost:5434\033[0m"

# Stop the dev Postgres (keeps the data volume).
[group('Development')]
db-stop:
    docker compose -f docker-compose.dev.yml stop

# Wipe the dev Postgres volume and restart fresh — an empty database, no schema.
[group('Development')]
db-reset:
    docker compose -f docker-compose.dev.yml down -v
    docker compose -f docker-compose.dev.yml up -d --wait
    @echo "\033[1;32m✓ Fresh dev Postgres — rebuild with 'just migrate' (schema) or 'just demo-load' (schema + demo data).\033[0m"

# Apply database migrations (alembic upgrade head).
[group('Development')]
migrate:
    cd backend && uv run alembic upgrade head

# --- Demo & test data  (local dev DB — see examples/demo-data/README.md) ------

# The scenario `just scenario` replays when you don't name one (a variable, so the recipe
# signature stays short enough for `just --list` to keep its summary on one line).
demo_alarm := "examples/scenarios/zimmerbrand.json"

# (Starts the DB and migrates first, so this works on a fresh clone.)
# Load the Musterdorf demo dataset: config, geodata, Objekt, Checklisten, Mannschaft — no incident.
[group('Demo data')]
demo-load: db migrate
    bash examples/demo-data/load.sh

# (The dataset's config has demoMode ON — right for the public demo, but locally it shows the
# DEMO ribbon and blocks creating incidents. Re-run this after every 'just demo-load'.)
# Turn demo mode OFF in the local dev DB: no ribbon, no welcome, incidents can be created.
[group('Demo data')]
demo-off:
    docker compose -f docker-compose.dev.yml exec -T db psql -q -U kpfront -d kpfront -c \
      "update deployment_config set config_json = jsonb_set(config_json, '{identity,demoMode}', 'false') where id = 1;"
    @echo "\033[1;32m✓ Demo mode off (identity.demoMode = false)\033[0m"

# (Needs the dev backend running. Mints a fresh divera_id per run, so alarms never collide; it
# then waits for you to take the alarm before sending the times — Ctrl+C if you don't want them.)
# Inject a fake alarm through the real webhooks (default: the Zimmerbrand demo alarm).
[group('Demo data')]
scenario file=demo_alarm:
    cd backend && uv run python -m app.fake_scenario run "{{absolute_path(file)}}" --base {{api_url}}

# (Needs DATABASE_URL / SECRET_KEY / KP_BASE_URL / KP_ADMIN_SECRET set to the demo's values.)
# Reset a DEMO deployment: wipe incidents + roster, re-ensure accounts, reload data + demo incident.
[group('Demo data')]
demo-reset:
    bash scripts/demo-reset.sh

# --- Code quality  (run 'just ci' before pushing) -----------------------------

# (CI's Frontend, Backend and Static analysis jobs call the same recipes this one runs –
# ci-frontend, ci-unit, ci-backend-checks, ci-static-analysis – so the local gate and CI cannot
# drift apart. They did while this copied CI's steps by hand: ruff format, mypy, `pnpm build`
# and Postgres-only test failures each passed here and turned main red. Each side keeps its own
# Postgres: CI a service container, here a throwaway database on the dev Postgres. Not covered –
# they need more than a container: the gitleaks scan, the KP Rück comparison, the image build,
# e2e, visual and perf. It runs only the stacks the branch can affect – scripts/ci-scope.mjs
# decides from the diff against origin/main and prints why; GitHub CI still runs all of them.)
# Run the gates this branch's changes can affect (frontend, backend or both, in parallel).
[group('Quality')]
ci:
    #!/usr/bin/env bash
    set -euo pipefail
    gates=$(node scripts/ci-scope.mjs)
    case "$gates" in
      "") echo "ci: no gate reads what this branch changes" ;;
      # ci-all and ci-no-backend run the static analysis beside their other gates
      ci-backend) just ci-backend ci-static-analysis ;;
      *) just "$gates" ;;
    esac

# (The pre-push hook's set: only checks that give the same answer on a busy box. The unit suites,
# pytest and the schema check flaked under load when the hook ran all of `just ci` (22.11.2026:
# two pushes, six different failures, each green alone) – they stay `just ci`'s and GitHub CI's.
# A gate that passed on exactly this tree is skipped and says so (scripts/tree-stamp.sh);
# `TREE_STAMP=off just ci-static` runs every one.)
# Run the deterministic gates this branch can affect: frontend lint/types/build, ruff + mypy, static analysis.
[group('Quality')]
ci-static:
    #!/usr/bin/env bash
    set -euo pipefail
    gates=$(node scripts/ci-scope.mjs)
    case "$gates" in ci-all|ci-no-backend) just ci-frontend ;; esac
    case "$gates" in ci-all|ci-backend) just ci-backend-static ;; esac
    if [ -n "$gates" ]; then just ci-static-analysis; else echo "ci-static: no gate reads what this branch changes"; python3 scripts/check_comments.py; fi

# (Once per clone; every worktree of it then runs the .githooks/ of its own branch. `git push
# --no-verify` skips the push hook. The clone's value wins over a hook folder the user set for all
# their repositories (`git config --global core.hooksPath`): .githooks/pre-commit passes each
# commit on to that folder's `pre-commit`, its other hooks stay off in this clone. It stops when
# .git/hooks holds an installed hook – e.g. `pre-commit install` – that the switch would silently
# turn off, or when the user's folder has a `pre-commit` and a worktree is on a branch without
# .githooks/pre-commit: a commit there would skip it.)
# Point git at .githooks/: `just ci-static` before every push, the user's own pre-commit hook before every commit.
[group('Quality')]
hooks:
    #!/usr/bin/env bash
    set -euo pipefail
    # The value without the user's own one (scope `global`): that is the one .githooks/pre-commit
    # passes on to. A value from anywhere else (this clone, one worktree, the system) still stops the
    # recipe. The user's config stays loaded for the read: git may trust this clone only through its
    # `safe.directory`, and without it git shows no value of the clone.
    current=$(git config --show-scope --get-all core.hooksPath | awk -F'\t' '$1 != "global" { path = $2 } END { print path }' || true)
    if [ "$current" = .githooks ]; then echo "hooks: already on .githooks"; exit 0; fi
    if [ -n "$current" ]; then echo "hooks: core.hooksPath is $current – set it by hand if .githooks should replace it." >&2; exit 1; fi
    # Not `--git-path hooks`: that follows core.hooksPath, so a global value would name the user's folder.
    dir=$(git rev-parse --git-common-dir)/hooks
    installed=$(ls "$dir" 2>/dev/null | grep -v '\.sample$' | tr '\n' ' ' || true)
    if [ -n "$installed" ]; then
      echo "hooks: $dir has $installed– core.hooksPath would turn them off in every worktree. Commit an equivalent into .githooks/ (or remove them), then run this again." >&2
      exit 1
    fi
    # The switch counts for every worktree of the clone, and each one runs the hooks of the branch
    # it is on. A worktree stops the recipe when the user's own pre-commit hook runs there now and
    # no .githooks/pre-commit would pass a commit on to it. `own` is the user's folder as that
    # worktree sees it, read as .githooks/pre-commit reads it.
    behind=$(git worktree list --porcelain | sed -n 's/^worktree //p' | while IFS= read -r tree; do
      # no .git: a bare repository, or the folder of the worktree is gone
      [ -e "$tree/.git" ] && cd "$tree" || continue
      own=$(git config --show-scope --type=path --get-all core.hooksPath | awk -F'\t' '$1 == "global" { path = $2 } END { print path }' || true)
      if [ -n "$own" ] && [ -x "$own/pre-commit" ] && [ ! -x .githooks/pre-commit ]; then echo "  $tree"; fi
    done)
    if [ -n "$behind" ]; then
      printf 'hooks: no .githooks/pre-commit in these worktrees:\n%s\nA commit there would skip your own pre-commit hook. Rebase their branches onto main (or remove them), then run this again.\n' "$behind" >&2
      exit 1
    fi
    git config core.hooksPath .githooks

# Run the frontend, coverage, backend and static-analysis gates together (just >=1.56); --jobs 1 runs them serially.
[group('Quality')]
[parallel]
ci-all: ci-frontend ci-lint-typed (ci-unit "half") ci-backend ci-static-analysis

# The frontend gates only: static checks and build beside the unit suite and the static analysis.
[group('Quality')]
[parallel]
ci-no-backend: ci-frontend ci-lint-typed (ci-unit "half") ci-static-analysis

# (CI's «Frontend static» job. lint: per-rule ratchet against scripts/eslint-baseline.json; knip:
# against scripts/knip-baseline.json; the e2e specs, the build configs and the sync harness have
# their own tsconfig (tsconfig.e2e.json, tsconfig.node.json, tsconfig.sim.json); the build is the
# only step that parses CSS; sourcemaps exist, are referenced by no
# shipped file and are not precached (docs/SOURCEMAPS.md); the bundle budget is +5 % against
# scripts/bundle-baseline.json; no shipped script holds a regex the browser floor cannot read; site/ is served verbatim, so its generated pages must match their
# sources. Audits: high/critical production advisories. An exception goes into pnpm-workspace.yaml with one advisory
# and an expiry; the full tree at moderate is the daily upstream-apis.yml job. The license audit
# fails on a production dependency with an AGPL-incompatible license. The steps in `_ci-frontend`
# read nothing but the tree: after a pass they are skipped on the same tree (scripts/tree-stamp.sh).
# The audit reads the advisory database, so it runs every time.)
# Frontend static checks and production build.
[group('Quality')]
ci-frontend:
    scripts/tree-stamp.sh ci-frontend just _ci-frontend
    pnpm audit --prod --audit-level high

# The steps of `ci-frontend` that read nothing but the tree, side by side: in one row they took
# 106 s on a GitHub runner, most of it `tsc` on one core.
[parallel]
_ci-frontend: _frontend-lint _frontend-types _frontend-configs _frontend-build

_frontend-lint:
    pnpm lint
    pnpm knip
    node site/build.mjs --check
    python3 scripts/check_licenses.py frontend

# (`_frontend-types` and `_frontend-build` are `pnpm build` in two halves.)
_frontend-types:
    pnpm exec tsc --noEmit

_frontend-configs:
    pnpm exec tsc -p tsconfig.e2e.json
    pnpm exec tsc -p tsconfig.node.json
    pnpm exec tsc -p tsconfig.sim.json
    node scripts/check-e2e-suites.mjs

_frontend-build:
    pnpm exec vite build
    node scripts/check-sourcemaps.mjs
    node scripts/check-bundle-size.mjs
    node scripts/check-browser-syntax.mjs

# (CI's «Frontend static» job runs it beside ci-frontend. It is not part of ci-frontend, so the
# pre-push hook skips it: beside the untyped rules eslint went past its heap, and alone it takes
# about as long as `pnpm lint` – eslint.typed.config.js.)
# Type-aware lint of src/, per-rule ratchet against scripts/eslint-typed-baseline.json.
[group('Quality')]
ci-lint-typed:
    pnpm lint:typed

# (As many workers as the machine has room for: scripts/unit-pool.ts · unitWorkers. `just ci-unit 4`
# sets the number; `ci-unit half` counts on half of the CPUs, for the recipes that run tsc, eslint
# and pytest beside it.)
# Full frontend suite and unchanged coverage floor, in one command.
[group('Quality')]
ci-unit workers="":
    {{ if workers == "half" { "UNIT_CPUS=$((" + num_cpus() + "/2))" } else { "" } }} pnpm test:coverage {{ if workers =~ '^\d+$' { "--maxWorkers=" + workers } else { "" } }}

# (`just ci-unit-shard 1/3`: a third of the test files by estimated work. The shards together are
# the suite. Results and coverage go to .vitest-reports/; a shard checks no coverage floor. Its own
# coverage folder, because a run empties the folder when it starts: shards may run side by side.)
# One part of `ci-unit`, for a machine of its own; `just ci-unit-merge` finishes the check.
[group('Quality')]
ci-unit-shard shard:
    pnpm test:coverage --shard={{shard}} --coverage.reportsDirectory=coverage/shard-{{replace(shard, "/", "-")}} --reporter=default {{ if env("GITHUB_ACTIONS", "") == "" { "" } else { "--reporter=github-actions" } }} --reporter=blob

# (Needs the .vitest-reports/ of all shards, from the same commit and the same checkout path. It
# fails when a test failed, when a test file ran in no shard or in two, and below the floor in
# scripts/coverage-floor.json. Writes coverage/coverage-summary.json, as `ci-unit` does.)
# Add up the shards of `ci-unit-shard`: every test file ran, coverage of the whole suite, its floor.
[group('Quality')]
ci-unit-merge:
    pnpm test:coverage --merge-reports

# Backend checks against a throwaway database on the test Postgres, including migration/model drift.
[group('Quality')]
ci-backend:
    @just _on-test-db ci-backend-checks

# (CI runs the same recipes on several runners, against a Postgres service each: «Backend static» and
# «Backend tests». `ci-backend` gives them a throwaway database here. pip-audit blocks on every
# advisory except the one below until it expires. The license audit runs from the repo root; the
# script cd's into backend/. Side by side: pytest's workers have databases of their own, so the
# migrations have the one DATABASE_URL names to themselves.)
# Backend checks against the database in DATABASE_URL: ruff, mypy, audits, migration drift, pytest.
[group('Quality')]
[parallel]
ci-backend-checks: ci-backend-static _schema _audit-backend _licenses-backend (_pytest "--durations=15")

_licenses-backend:
    python3 scripts/check_licenses.py backend

# (CI's «Backend tests (i/n)»; part = i/n, every n-th test – backend/tests/parts.py.)
# One part of the backend suite against the database in DATABASE_URL.
[group('Quality')]
ci-backend-tests part: _needs-database (_pytest "--durations=15" "--part" part)

# Without one pytest runs on SQLite and skips the tests that need Postgres – and is green.
_needs-database:
    @[ -n "${DATABASE_URL:-}" ] || { echo "DATABASE_URL is not set: use just ci-backend, or name a test database" >&2; exit 1; }

# CVE-2026-137940 requires ImageMath division or modulo. Neither the app nor its dependencies
# use ImageMath. Only Pillow's own module may mention it. Remove this exception on upgrade
# to 13.1.0 (unreleased on 2026-12-22). The last covered day is 2027-01-07 UTC.
_audit-backend:
    #!/usr/bin/env bash
    set -euo pipefail
    cd backend
    set --
    today=$(date -u +%F)
    pillow=$(uv run python -c 'from importlib.metadata import version; print(version("Pillow"))')
    if [[ $today < 2027-01-08 && $pillow == 13.0.0 ]]; then
      site=$(uv run python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')
      refs=$(grep -rlE --include='*.py' 'ImageMath|_imagingmath' app "$site")
      if [[ $refs != "$site/PIL/ImageMath.py" ]]; then
        printf 'ImageMath references outside the scope of the Pillow exception:\n%s\n' "$refs" >&2
        exit 1
      fi
      set -- --ignore-vuln CVE-2026-137940
    fi
    uv run --with pip-audit pip-audit "$@"

# (Scope is `.`, not `app tests`: alembic/ is lint-clean too. mypy covers the whole app tree; it
# went in at zero errors – fix the types, never narrow the path. After a pass it is skipped on the
# same tree – scripts/tree-stamp.sh.)
# Backend format, lint and type checks – no database needed.
[group('Quality')]
ci-backend-static:
    scripts/tree-stamp.sh ci-backend-static just _ci-backend-static

# The steps of `ci-backend-static`: they read nothing but the tree.
_ci-backend-static:
    cd backend && uv run ruff format --check .
    cd backend && uv run ruff check .
    cd backend && uv run mypy app

# (CI's «Static analysis» job. Today's findings are the baseline, so it fails only on new ones:
# backend/vulture_whitelist.py and [tool.deptry] in backend/pyproject.toml. jscpd fails when the
# share of duplicated lines goes above `threshold` in .jscpd.json or backend/.jscpd.json. The
# baseline guard fails a commit that loosens a ratchet or baseline beside other changes, and
# scripts/check_comments.py refuses new comments that tell history. Both read the commits of the
# branch, so they run every time. The steps in `_ci-static-analysis` read nothing
# but the tree: after a pass they are skipped on the same tree – scripts/tree-stamp.sh.)
# Baselines loosened outside their own commit, history in new comments, duplicates (jscpd), dead backend code (vulture), backend deps (deptry).
[group('Quality')]
ci-static-analysis:
    node scripts/baseline-guard.mjs
    python3 scripts/check_comments.py
    scripts/tree-stamp.sh ci-static-analysis just _ci-static-analysis

# The steps of `ci-static-analysis` that read nothing but the tree.
_ci-static-analysis:
    pnpm exec jscpd .
    cd backend && uv run vulture
    cd backend && uv run deptry .
    cd backend && ../node_modules/.bin/jscpd .

# (A throwaway database on the test Postgres, migrated to head, compared with the models'
# metadata, dropped again — your dev data is never touched.)
# Check that the migrated schema matches the models (alembic check).
[group('Quality')]
schema-check:
    @just _on-test-db _schema

# (A column, index or constraint declared on one side only fails here instead of in the next
# autogenerated migration. Fix the MODEL to match what the deployed migrations built; never
# rewrite an old migration.)
# The migrated schema must equal the models: migrate DATABASE_URL to head, then `alembic check`.
_schema:
    cd backend && uv run alembic upgrade head && uv run alembic check

# (One database per invocation: concurrent worktrees must not drop each other's xdist databases.
# The server is the tests' own, in memory – docker-compose.dev.yml · db-test.)
# Run `just <recipe> [args]` with DATABASE_URL on a fresh database on the test Postgres, dropped after.
[positional-arguments]
_on-test-db *args:
    #!/usr/bin/env bash
    set -euo pipefail
    compose() { docker compose -f docker-compose.dev.yml "$@"; }
    # again when it fails: of two worktrees that create it at the same moment, one is refused
    compose up -d --wait --no-recreate db-test || compose up -d --wait --no-recreate db-test
    db="kpfront_test_$$"
    compose exec -T db-test createdb -U kpfront "$db"
    trap 'compose exec -T db-test dropdb -U kpfront "$db"' EXIT
    DATABASE_URL="postgresql+asyncpg://kpfront:kpfront@localhost:5435/$db" just "$@"

# (Extra args go to pytest: `just test-backend -n 0 -x tests/test_x.py`.)
# Backend tests on Postgres, the way CI runs them (not the SQLite fallback).
[group('Quality')]
[positional-arguments]
test-backend *args:
    @just _on-test-db _pytest "$@"

# (pytest-xdist: each worker gets its own database, kpfront_test_gw0 … (backend/tests/conftest.py),
# and builds the schema once. `auto` is one per core, at most 12; an idle worker takes tests from a
# busy one. Neither is in addopts, so a plain `uv run pytest` stays serial. `--durations` in the
# gates keeps the slowest tests in sight – one slow test holds up a whole worker.)
# pytest against the database in DATABASE_URL.
[positional-arguments]
_pytest *args:
    cd backend && uv run pytest -q -n auto --dist worksteal "$@"

# (Scope is CI's: `.`, not `app tests` — alembic/ is lint-clean too, and code CI checks but you
# don't is code that breaks on push rather than on save. Includes the format check.)
# Lint both stacks (eslint + ruff).
[group('Quality')]
lint:
    pnpm lint
    cd backend && uv run ruff format --check .
    cd backend && uv run ruff check .

# (knip runs in `ci-frontend`, the rest in `ci-static-analysis`.)
# Dead code, unused dependencies and duplicates: knip, jscpd, vulture, deptry.
[group('Quality')]
lint-dead: ci-static-analysis
    pnpm knip

# (A first look, not a gate: pytest gets no DATABASE_URL here, so it may run on in-memory SQLite,
# where the Postgres-only test modules skip. `just ci` before you push.)
# Test both stacks (vitest + pytest).
[group('Quality')]
test:
    pnpm test
    cd backend && uv run pytest -q -n auto --dist worksteal

# (Vitest's own dependency graph: a test runs when it imports — directly or not — a file that
# differs from origin/main, committed or not. The backend has no such graph; `--lf` reruns what
# failed last, `just test-backend` runs the whole suite in about a minute. A first look, not a
# gate: `just ci` before you push. When `--lf` selects no test (exit 5, e.g. nothing failed last), the recipe
# says so instead of passing silently, and names the single-file Postgres run.)
# Only the frontend tests your branch can have affected, then the backend tests that failed last.
[group('Quality')]
test-changed:
    #!/usr/bin/env bash
    set -euo pipefail
    pnpm exec vitest run --changed origin/main
    cd backend
    status=0
    uv run pytest -q --lf --lfnf=none || status=$?
    [ "$status" -eq 5 ] || exit "$status"
    echo "Backend: no tests selected – no backend test ran."
    echo "To prove a backend change on Postgres, run its test file, for example:"
    echo "  just test-backend -n 0 -x tests/test_capture.py"

# (For agents that share one machine: one heavy job at a time. Waits up to 9 min for the lock and
# retries an attempt only when it segfaulted – exit 139, or a crash line in its output, because
# `pnpm exec` turns a crashed node into exit 1 (this box crashes node at random). Every attempt is
# appended to one log under tmp/gate/; the tail is printed. Runs in the foreground; never send it
# to the background. `ci-static` and its three gates are asked first, without the lock: when each
# gate passed on this tree already, nothing heavy is left to run and no lock is taken.)
# Run a heavy recipe under the shared lock – `just gate ci`, `just gate visual -g trupps`.
[group('Quality')]
[positional-arguments]
gate recipe *args:
    #!/usr/bin/env bash
    set -uo pipefail
    mkdir -p tmp/gate
    log=$(mktemp "tmp/gate/$1-$(date +%H%M%S)-XXXX.log") || exit 1
    attempt=
    trap 'rm -f "$attempt"' EXIT
    # These four recipes do their heavy steps behind a tree stamp, and nothing else that is heavy.
    # So they are asked first, without the lock: `TREE_STAMP=probe` runs no such step and stops at
    # the first one that has no stamp for this tree (scripts/tree-stamp.sh). Their steps without a
    # stamp (ci-scope, the audit, the baseline guard) are light and run here as in every run, so a
    # pass includes them. A pass means that nothing heavy is left, and a wait for the lock would be
    # for nothing. Every other result goes on to the lock and the full run, also a light step that
    # failed: only the full run tries again after a crashed node. A heavy step without a stamp
    # does not belong in these four.
    # Only a recipe that stands alone is asked: `just` takes more words as more recipes
    # (`just gate ci-backend-static build`), and those would run without the lock.
    case "$1" in ci-static | ci-frontend | ci-backend-static | ci-static-analysis)
      if [ $# -eq 1 ] && [ "${TREE_STAMP:-on}" = on ] && TREE_STAMP=probe just "$1" >"$log" 2>&1; then
        tail -n 40 "$log"
        echo "gate: $1 took no lock: no gate has to run on this tree – full log: $log"
        exit 0
      fi
      : >"$log" ;;
    esac
    # Hold the lock on fd 9 for all attempts; the recipe gets fd 9 closed, so a daemon it starts
    # (a stack's server) cannot keep the lock after the gate ends.
    exec 9>/tmp/kp-front-heavy.lock || exit 1
    SECONDS=0
    flock -E 75 -w 540 9
    lock=$?
    if [ "$lock" -eq 75 ]; then
      echo "gate: the heavy lock stayed busy for 9 min – try again later"
      exit 75
    elif [ "$lock" -ne 0 ]; then
      echo "gate: could not take the heavy lock (flock exit $lock)"
      exit "$lock"
    fi
    # The wait for the lock, apart from the question above and the run: bash counts SECONDS from
    # the line that set it to 0.
    echo "gate: waited $SECONDS s for the heavy lock"
    # The crash lines of pnpm (it pads the code with thin spaces), bash («<script>: line N: <pid>
    # Segmentation fault») and just, anchored – not output that merely quotes them.
    crashed='^[^A-Za-z]*ERR_PNPM_[A-Z_]+[^A-Za-z]+Command was killed with SIGSEGV \(Segmentation fault\)|^[^ ]+: line [0-9]+: +[0-9]+ Segmentation fault|^error: [Rr]ecipe `[^`]+` failed with exit code 139$'
    for try in 1 2 3; do
      # A fresh file per attempt: a helper left over from a crashed attempt cannot write into the next.
      rm -f "$attempt"
      attempt=$(mktemp) || exit 1
      just "$@" >"$attempt" 2>&1 9>&-
      rc=$?
      if ! cat "$attempt" >>"$log"; then
        echo "gate: could not write $log – this attempt's output:"
        tail -n 40 "$attempt"
        exit "$rc"
      fi
      [ "$rc" -eq 139 ] || { [ "$rc" -ne 0 ] && grep -qE "$crashed" "$attempt"; } || break
      [ "$try" -lt 3 ] && echo "gate: $1 segfaulted (try $try/3), retrying" | tee -a "$log"
    done
    tail -n 40 "$log"
    echo "gate: $1 exit $rc – full log: $log"
    exit "$rc"

# (A measurement, not a gate — prints a report. Presets live in src/lib/fatIncident.ts; see
# docs/testing/fat-incident.md for what the numbers mean and the last recorded run.)
# How the pure hot paths scale with incident size (vitest bench over the fat-incident presets).
[group('Quality')]
bench:
    pnpm bench

# (Throwaway Postgres + built app per preset; never touches the dev database.)
# Play a large/long Einsatz into a real backend and open it on a throttled browser.
[group('Quality')]
fat-perf *presets:
    bash scripts/fat-perf.sh {{presets}}

# (Throwaway Postgres + built app; never touches the dev database. CI's «Performance» job runs the
# same journeys and fails on a regression — docs/testing/perf-journeys.md.)
# Walk the performance journeys and compare them against e2e/perf/baseline.json.
[group('Quality')]
perf *args:
    bash scripts/perf-journeys.sh {{args}}

# (Several runs make the steadier baseline: times take the median of their walks, the rest their
# best, over walks of one kind of runner — docs/testing/perf-journeys.md.)
# Accept the numbers of one or several CI runs as the new baseline (an intended change, or a gain to defend).
[group('Quality')]
perf-accept +run-ids:
    rm -rf tmp/perf-accept
    for id in {{run-ids}}; do gh run download "$id" -n perf-results -D "tmp/perf-accept/$id"; done
    PERF_SOURCE="CI run {{run-ids}}" node scripts/perf-report.mjs --update $(ls -d tmp/perf-accept/*/run*)
    rm -rf tmp/perf-accept

# (Throwaway Postgres + built app; never touches the dev database. CI's «Visual» job shoots the
# same states and fails on a changed pixel — docs/testing/visual-regression.md.)
# Shoot the screenshot regression states and compare them against e2e/visual/baseline/.
[group('Quality')]
visual *args:
    bash scripts/visual.sh {{args}}

# (A red «Visual» job or a «Visual baselines» run. A deliberate change of the look only — commit
# the pictures on their own, saying why; never to turn the check green.)
# Take a CI run's new pictures as the screenshot baselines.
[group('Quality')]
visual-accept run-id:
    rm -rf tmp/visual-accept && gh run download {{run-id}} -n visual-results -D tmp/visual-accept
    actual=$(find tmp/visual-accept -type d -name actual | head -1); \
      test -n "$actual" || { echo "run {{run-id}} has no new pictures"; exit 1; }; \
      cp "$actual"/*.png e2e/visual/baseline/
    rm -rf tmp/visual-accept
    git status --short e2e/visual/baseline

# Type-check the frontend, the e2e specs, the build configs and the sync harness without emitting.
[group('Quality')]
check:
    pnpm exec tsc --noEmit
    pnpm exec tsc -p tsconfig.e2e.json
    pnpm exec tsc -p tsconfig.node.json
    pnpm exec tsc -p tsconfig.sim.json

# (Read-only unless `--apply`. «Finished» = merged into origin/main, or its PR merged; a PR
# closed unmerged only with `--closed`. `--apply` removes only what is clean (no change, no
# untracked file, no ignored file outside the caches like node_modules), pushed, idle for 24 h,
# and not a running process's cwd. `--keep 'p8-*'` protects a name; `--all` also lists what is
# still in progress. Works on any repo — run it from a kp-rueck checkout too:
# `python3 ../kp-front/scripts/wt_prune.py`.)
# List finished worktrees and local branches — `--apply` removes the clean ones.
[group('Development')]
wt-prune *args:
    python3 scripts/wt_prune.py {{args}}

# --- Build & release  (tag a green main commit — see CHANGELOG.md) ------------

# Type-check + production build (output: dist/).
[group('Release')]
build:
    pnpm build

# (No type-check: `ci-frontend` already runs `pnpm build`, which type-checks. Use it for a
# throwaway stack or shots after an edit, not as proof that the change compiles.)
# Production build without the type-check, for local stacks (output: dist/).
[group('Development')]
build-stack:
    pnpm exec vite build

# (Runs `config-schema` too, so the two committed contracts can never drift apart — a pytest
# fails on either of them being stale. The frontend's types are generated from the same file:
# src/lib/api/schema.d.ts, which src/lib/api/schema.test.ts keeps fresh.)
# Dump the OpenAPI schema to docs/openapi.json (committed API contract) and its TS types.
[group('Release')]
openapi: config-schema
    cd backend && uv run python -m app.dump_openapi ../docs/openapi.json
    pnpm openapi:types

# (The same JSON Schema `admin_config schema` prints. Committed because an agent or a station
# writing a config file should not need a Python toolchain to read the contract first.)
# Dump the deployment-config JSON Schema to docs/config.schema.json.
[group('Release')]
config-schema:
    cd backend && uv run python -m app.admin_config schema > ../docs/config.schema.json

# (The board-template/1 contract a station writes its Tafel pages against — docs/board-templates.md.
# A pytest fails when the committed file and app/board_templates.py drift.)
# Dump the board-template JSON Schema to docs/board-template.schema.json.
[group('Release')]
board-template-schema:
    cd backend && uv run python -m app.admin_board_templates schema > ../docs/board-template.schema.json

# Regenerate the committed roster-snapshot + station-index contracts (schemas + examples). Run it in the same
# change that touches app/roster_snapshot.py, then update the checksums recorded in
# tests/test_roster_snapshot_contract.py AND in the kp-rueck copy. See docs/CONFIGURATION.md §4c.
[group('Release')]
roster-schema:
    cd backend && uv run python -m app.roster_snapshot schema > ../docs/roster-snapshot.schema.json
    cd backend && uv run python -m app.roster_snapshot outcome-schema > ../docs/roster-snapshot-outcome.schema.json
    cd backend && uv run python -m app.roster_snapshot example > roster.snapshot.example.json
    cd backend && uv run python -m app.station_index schema > ../docs/station-index.schema.json
    cd backend && uv run python -m app.station_index example > ../docs/station-index.example.json
    @shasum -a 256 docs/roster-snapshot.schema.json docs/roster-snapshot-outcome.schema.json

# (Needs no install — uvx fetches git-cliff. Add --tag vX.Y.Z to head it with a version.)
# Draft release notes from the commits since the last tag — a STARTING POINT: curate into CHANGELOG.md.
[group('Release')]
changelog:
    uvx git-cliff --unreleased

# Bump every version file + open the CHANGELOG section. Touches no git state — review the diff.
[group('Release')]
release version:
    python3 scripts/release.py {{version}}

# (Then: git push --follow-tags → CI gate → GHCR image + GitHub Release.)
# Commit the version bump and tag it. Stages ONLY the release files (this tree carries WIP).
[group('Release')]
release-tag version:
    git add package.json backend/pyproject.toml backend/uv.lock backend/app/config.py docs/openapi.json CHANGELOG.md
    git commit -m "chore(release): v{{version}}"
    git tag -a v{{version}} -m "v{{version}}"
    @echo "\033[1;32m✓ Tagged v{{version}}. Push with: git push --follow-tags\033[0m"

# --- Deployment config  (config-as-code — see docs/CONFIGURATION.md) ----------

# Pull the LIVE station config off a Railway deployment into a local file.
#
# ⚠️ The whole reason this exists: developing against the shipped defaults does not feel like
# the app the Wehr uses. Their Mittel catalogue, their Gruppen, their symbol lists and their
# Module are what make a screen look right or wrong, and a bug like «Stk» without a dot only
# shows up against real data.
#
# Read-only — it never writes to the deployment. `railway run` does NOT work for this: the
# DATABASE_URL it injects is the INTERNAL hostname and does not resolve from a laptop, so the
# public TCP proxy is read off the Postgres service instead.
#
# Pull a live deployment's config to a local file (read-only; via Railway's public Postgres proxy).
[group('Deployment config')]
config-pull out="backend/private/live.config.json" service="Postgres":
    @DB=$(railway variables --service {{service}} --kv | grep '^DATABASE_PUBLIC_URL=' | cut -d= -f2-); \
    test -n "$DB" || { echo "No DATABASE_PUBLIC_URL on service {{service}} — is the project linked?"; exit 1; }; \
    cd backend && DATABASE_URL="$DB" uv run python -m app.admin_config show > "{{absolute_path(out)}}"
    @echo "\033[1;32m✓ Live config → {{out}}\033[0m  (load it into your local DB with: just config-load {{out}})"

# Print a fully-populated example deployment config (starting point — copy & edit).
[group('Deployment config')]
config-example:
    cd backend && uv run python -m app.admin_config example

# Validate a config file (no DB needed).
[group('Deployment config')]
config-validate file:
    cd backend && uv run python -m app.admin_config validate "{{absolute_path(file)}}"

# Diff a config file against the deployment's stored config (needs DATABASE_URL).
[group('Deployment config')]
config-diff file:
    cd backend && uv run python -m app.admin_config diff "{{absolute_path(file)}}"

# ── load vs push ──────────────────────────────────────────────────────────────
# All five admin CLIs have both verbs and they are NOT interchangeable: `load` writes the
# database in DATABASE_URL plus this machine's storage (local dev, demo-reset), `push` goes
# through a running deployment's admin API so the server writes its own volume (a live
# station, from a workstation). Reach for `push` against anything real. Both take --dry-run:
# `just config-push file.json --dry-run`. Full comparison: docs/CONFIGURATION.md §9a.

# Load a config file into the deployment (needs DATABASE_URL).
[group('Deployment config')]
config-load file:
    cd backend && uv run python -m app.admin_config load "{{absolute_path(file)}}"

# Publish a config file to a RUNNING deployment via its API (KP_BASE_URL + KP_ADMIN_SECRET).
[group('Deployment config')]
config-push file *args:
    cd backend && uv run python -m app.admin_config push "{{absolute_path(file)}}" {{args}}

# Load a reference-geodata manifest (hydrants, WMS layers, …) into the deployment (DATABASE_URL).
[group('Deployment config')]
geodata-load file:
    cd backend && uv run python -m app.admin_geodata load "{{absolute_path(file)}}"

# Publish a reference-geodata manifest to a RUNNING deployment via its API.
[group('Deployment config')]
geodata-push file *args:
    cd backend && uv run python -m app.admin_geodata push "{{absolute_path(file)}}" {{args}}

# Load an object-plans manifest (Einsatzobjekte + Modul-PDFs) into the deployment (DATABASE_URL).
[group('Deployment config')]
objects-load file:
    cd backend && uv run python -m app.admin_objects load "{{absolute_path(file)}}"

# Publish an object-plans manifest (+ the PDFs) to a RUNNING deployment via its API.
[group('Deployment config')]
objects-push file *args:
    cd backend && uv run python -m app.admin_objects push "{{absolute_path(file)}}" {{args}}

# Read the § markers of a plan PDF: one line per tag + the floor pack and map fit they propose.
# Writes nothing – the dry run a plan author checks an Affinity export with.
[group('Deployment config')]
plan-markers file:
    cd backend && uv run python -m app.plan_markers "{{absolute_path(file)}}"

# Load a checklist-templates manifest (+ diagram assets) into the deployment (DATABASE_URL).
[group('Deployment config')]
checklists-load file:
    cd backend && uv run python -m app.admin_checklists load "{{absolute_path(file)}}"

# Publish a checklist-templates manifest (+ diagram assets) to a RUNNING deployment via its API.
[group('Deployment config')]
checklists-push file *args:
    cd backend && uv run python -m app.admin_checklists push "{{absolute_path(file)}}" {{args}}

# Load a board-templates manifest (the Tafel's pages, board-template/1) into the deployment (DATABASE_URL).
[group('Deployment config')]
board-templates-load file *args:
    cd backend && uv run python -m app.admin_board_templates load "{{absolute_path(file)}}" {{args}}

# Publish a board-templates manifest to a RUNNING deployment via its API (--prune deletes the rest).
[group('Deployment config')]
board-templates-push file *args:
    cd backend && uv run python -m app.admin_board_templates push "{{absolute_path(file)}}" {{args}}

# (Slot is one of: logo | reportLogo | favicon | iconPng192 | iconPng512 – the last two are the
# installed PWA's home-screen icons and must be square PNGs of exactly that edge (or a larger
# square, up to 4×). Branding is the odd one out among the five CLIs – it has no
# schema/example/validate, because the payload is an image, not a document.)
# Load a branding asset into the deployment (DATABASE_URL + its blob store).
[group('Deployment config')]
branding-load slot file:
    cd backend && uv run python -m app.admin_branding load {{slot}} "{{absolute_path(file)}}"

# Publish a branding asset (logo | reportLogo | favicon | iconPng192 | iconPng512) to a RUNNING deployment.
[group('Deployment config')]
branding-push slot file *args:
    cd backend && uv run python -m app.admin_branding push {{slot}} "{{absolute_path(file)}}" {{args}}

# --- Symbol tooling ----------------------------------------------------------

# Run a symbol tool: just tool <script.py> [args...]
[group('Tools')]
tool script *args:
    cd tools && uv run python {{script}} {{args}}

# Copy the web assets and register the pinned plugins on both tablet platforms.
native-sync:
    pnpm android:web
    pnpm exec cap sync android
    pnpm ios:web
    pnpm exec cap sync ios

# Open the iPhone and iPad project in Xcode (macOS).
native-open-ios:
    pnpm ios:web
    pnpm exec cap sync ios
    pnpm exec cap open ios

# Build a locally installable Android debug APK.
native-apk: (_android "assembleDebug")

# Build the Play Store bundle and the same build as an APK, signed with the upload key.
native-release: (_android "test" "lintRelease" "bundleRelease" "assembleRelease")
    python3 scripts/check-android-release.py

# (macOS with Xcode 26, signed in to the team's Apple account; KP_APPLE_TEAM = its ten characters.
# Nothing is uploaded: docs/native-release.md says how.)
# Build the App Store version of the iPhone and iPad app, signed: ios/build/release/App.ipa.
native-release-ios: _ios-release-ready _ios-archive
    xcodebuild -exportArchive -archivePath ios/build/KPFront.xcarchive -exportPath ios/build/release \
        -exportOptionsPlist ios/App/ExportOptions.plist -allowProvisioningUpdates
    python3 scripts/check-ios-release.py ios/build/release/App.ipa

_ios-release-ready:
    @[ -n "${KP_APPLE_TEAM:-}" ] || { echo 'KP_APPLE_TEAM missing: the ten characters of the Apple team.' >&2; exit 1; }
    @[ -z "$(git status --porcelain)" ] || { echo 'Commit first: a store version needs its source.' >&2; exit 1; }

# Release build for real devices. Without KP_APPLE_TEAM it is not signed (the CI job does that).
_ios-archive:
    #!/usr/bin/env bash
    set -euo pipefail
    pnpm ios:web
    pnpm exec cap sync ios
    signing=(CODE_SIGNING_ALLOWED=NO)
    if [ -n "${KP_APPLE_TEAM:-}" ]; then signing=(DEVELOPMENT_TEAM="$KP_APPLE_TEAM" -allowProvisioningUpdates); fi
    rm -rf ios/build/KPFront.xcarchive ios/build/release
    xcodebuild archive -quiet -project ios/App/App.xcodeproj -scheme App -destination 'generic/platform=iOS' \
        -archivePath ios/build/KPFront.xcarchive "${signing[@]}"
    python3 scripts/check-ios-release.py ios/build/KPFront.xcarchive

_android *tasks:
    #!/usr/bin/env bash
    set -euo pipefail
    if [[ ! -d "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" && ! -f android/local.properties ]]; then
        echo 'Android SDK missing. Set ANDROID_HOME or sdk.dir in android/local.properties.' >&2
        exit 1
    fi
    pnpm android:web
    pnpm exec cap sync android
    cd android
    ./gradlew {{tasks}}
