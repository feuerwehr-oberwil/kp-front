# Contributing to KP Front

KP Front is an **Einsatzführungs-app for frontline fire-service command** – a tablet-first
situation map, plan whiteboard, live documentation, and offline-capable record. Thanks for
considering a contribution.

The project is licensed under the **GNU Affero General Public License v3.0 or later**
(`AGPL-3.0-or-later`, see [`LICENSE`](LICENSE)). By contributing, you agree that your
contributions are licensed under AGPL-3.0-or-later.

By contributing, you also allow the maintainers to distribute your contribution as part of KP Front
through app stores (such as the Apple App Store and Google Play), even if the store's terms add
restrictions that the AGPL would not allow. You keep your rights, and the code stays open.

Please also read our [Code of Conduct](CODE_OF_CONDUCT.md).

## Sign your commits (DCO)

Every commit needs a `Signed-off-by` line. Add it automatically with `-s`:

```bash
git commit -s -m "fix: …"     # appends: Signed-off-by: Your Name <you@example.com>
```

That line is your statement that you wrote the patch, or otherwise have the right to submit it
under this project's licence – the [Developer Certificate of Origin
1.1](https://developercertificate.org/). Nothing is signed away and no copyright is transferred:
you keep the rights to your work, and it stays under AGPL-3.0-or-later like the rest of the
codebase.

We use the DCO rather than a Contributor Licence Agreement on purpose. A CLA would let the
maintainer relicense contributed code – for a closed hosted tier, say – and this project's
promise to the fire departments running it is that **what we operate is what you can operate**.
Shared copyright is what keeps that promise enforceable rather than voluntary.

Forgot the sign-off? `git commit --amend -s` for the last commit, or
`git rebase --signoff <base>` for a series, then force-push the branch.

## Dev setup

The fastest path uses the [`just`](https://github.com/casey/just) task runner (`just` with no
argument lists every recipe):

```bash
just setup          # install frontend + backend deps
just demo-load      # optional: synthetic Musterdorf data + crew (no incident)
just demo-off       # required after demo-load — the dataset's demoMode blocks new incidents
just dev            # dev Postgres (Docker, :5434) + backend (:8001) + frontend (:5188)
                    # open http://localhost:5188 — an http:// origin, not file://
just ci             # the gate before every push: the checks CI runs for what your branch changes
```

Or drive the tools directly:

**Frontend** (React 19 + TypeScript, Vite 8, MapLibre GL, Workbox/PWA, Vitest) – uses
[pnpm](https://pnpm.io/). Use Node 24 LTS (at least 24.15.0); the supported Node ranges
are recorded in `package.json`:

```bash
pnpm install
pnpm dev     # Vite dev server on http://localhost:5188 (use an http:// origin, not file://).
             # Standalone by default; VITE_API_PROXY=http://localhost:8001 points /api at a
             # local backend (what `just dev` sets for you).
pnpm build   # tsc --noEmit + vite build
pnpm test    # vitest
pnpm lint    # eslint, warnings held per rule to scripts/eslint-baseline.json
```

CI runs the unit tests once, with coverage (`pnpm test:coverage`), and fails below the floor in
`scripts/coverage-floor.json`. When your change raises coverage, `pnpm coverage:raise` lifts the
floor (it never lowers it); commit the file.

**Backend** (FastAPI + PostgreSQL, Alembic) – Python managed with [uv](https://docs.astral.sh/uv/).
See [`backend/README.md`](backend/README.md) for setup, migrations, and the admin CLIs, and
[`docs/API.md`](docs/API.md) for the HTTP API.

**Many branches at once.** Work in a worktree per branch, always started from `origin/main`
(`git fetch && git worktree add ../kp-front-wt/<name> -b <branch> origin/main`). `just doctor`
warns when the checkout you are in is far behind origin/main; `just wt-prune` lists the worktrees
and local branches whose work is merged, with age and dirty state, and `just wt-prune --apply`
removes the clean ones (never one with uncommitted or local-only files). Scratch scripts are
named `.x-*` and git ignores them anywhere — keep them out of `site/`, which is published.

For self-hosting (Postgres + the backend serving the SPA same-origin), use the bundled
docker-compose stack – see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

## The 3am tenet (the design bar)

Every feature is judged against one rule: the operator is an **infrequent expert, under
stress, possibly in the dark and offline, who must use this correctly at 3am after six months
without practice.** So: **recognition over recall, right defaults over configuration, nothing
that can't be undone.** Concretely:

- Undo/redo (or confirm-with-undo) on every mutable surface – add undo for new mutations.
- In-context empty states that teach what a surface is for.
- Consistent controls/gestures across surfaces – Lage ↔ Plan parity is a review criterion.
- Place-don't-configure: lean on presets and sensible defaults.
- Touch targets ≥44px (primary actions ~48–56px), interactive text ≥12.5px.
- For any generated calculation, show source, timestamp, and editable assumptions, and label
  estimates as *Planungshilfe / Schätzung*.

See [`AGENTS.md`](AGENTS.md) for what every change needs and the `docs/` topic pages it points
to for the full conventions; they are the source of truth and should be kept current when a
convention changes.

## Conventions

- **Replace files in place** – no `_v2` / `-new` / `-fixed` variants.
- **Match the surrounding code's style** and naming. Comments say what holds now and why. They tell no
  history (dates, PR numbers, «used to»): `scripts/check_comments.py` refuses it in new lines.
- **Domain language is German** (Lage, Atemschutz, Trupp, Einsatz, Verlauf, …) – keep terms
  accurate. All user-facing strings live in `appConfig.copy.*`; never hard-code UI text in a
  component – add a key and reference it.
- **Theming:** use tokens / `color-mix(in srgb, var(--accent) N%, …)`, never a frozen `rgba()`
  of the accent – that breaks day/night and per-station accent theming.
- `just hooks` (once per clone) makes every push run `just ci-static` – lint, types, build,
  Ruff, mypy and the static analysis, not the test suites – so **run `just ci` before pushing**. `just lint` and `just test` are no gate: they skip mypy and the
  build, and `just test` can run the backend on in-memory SQLite, where Postgres-only test
  modules skip. A `pre-commit` hook in your own hook folder for all repositories
  (`git config --global core.hooksPath`) still runs on every commit. See [local validation](docs/testing/ci.md).
- **Some files are shared with KP Rück by copy** – the telemetry sanitiser, the alarm keyword
  vocabulary, the roster-snapshot contract and reader, the station index, the alarm intake
  corpus, the loading snail and the shared check itself.
  [`shared/MANIFEST.json`](shared/MANIFEST.json) is the authoritative list; changing one is a
  two-repository change on equally named branches, step by step in
  [`shared/README.md`](shared/README.md). CI's «Shared files match KP Rück» fails otherwise.

## Pull requests

- Keep PRs **small and focused** – one coherent change.
- Describe **what** changed and **why**; include screenshots for UI changes.
- Run `just ci` first – the checks CI runs for what your branch changes.
- CodeRabbit reviews a pull request once, when it opens. The comment `@coderabbitai review`
  starts another review ([`.coderabbit.yaml`](.coderabbit.yaml)).
- There is **no per-file license-header requirement**, but new files must be compatible with
  AGPL-3.0-or-later.

## Dependency and build-input updates

Dependabot checks pnpm, Python, GitHub Actions and Docker monthly: minor and patch bumps come as
one PR per ecosystem (all Actions bumps as one PR), other majors alone. GitHub Actions are pinned
to full commit SHAs and Docker build/runtime inputs to manifest digests; keep the readable release
tag in the adjacent comment or image name. Review the upstream release, let Dependabot update the
pin, then run the normal CI gate. Do not replace a digest with a mutable major tag to make an
update easier.

`pnpm audit --prod --audit-level high` and `pip-audit` are blocking. If an upstream advisory has
no fix and production must continue, any exception must name exactly one advisory beside the
command, explain why this app is not exposed, and carry a review/expiry date. Do not make the
whole audit advisory again. The gitleaks CLI image used inside `docker run` is the one manual pin:
resolve its current manifest digest with `docker buildx imagetools inspect` and review/update it
with other CI-tool bumps. Remote files fetched by the Dockerfile keep an explicit SHA-256; verify
new bytes before changing that checksum.

## Releases (maintainers)

**Releases are for other stations, not for us.** Prod + demo deploy continuously from `main`;
a `v*` tag exists so a self-hoster can pull a known image. Other stations run **published
images**, not `main`, so a tag is a promise. A release is a label on a `main` commit CI already
proved green – never a rushed cut.

**When: once a month, and at once for a fix that a station must not wait for** (a security fix, a
lost alarm, a wrong Atemschutz clock, a lost record). The monthly one is cut in the first week, from
a `main` that has been live here for at least two days without a new fault. No change since the last
tag means no release. Whoever merges a change that a station notices adds its line to
`[Unreleased]` in the same PR; then the notes are already there on the day of the cut.

```bash
just changelog            # draft notes from the commits since the last tag
#                           → curate them into CHANGELOG.md's [Unreleased] section
just release 0.3.0        # bump the six version/lock/contract/changelog files
just release-tag 0.3.0    # commit only those six files + annotated tag
git push --follow-tags    # → CI gate → GHCR image → GitHub Release
```

`just release` bumps the version in `package.json`, `backend/pyproject.toml` and
`backend/app/config.py` (plus `backend/uv.lock` and `docs/openapi.json`) and opens the CHANGELOG
section; a pytest fails if those three ever drift. `git push --follow-tags` runs the CI gate and
publishes `ghcr.io/feuerwehr-oberwil/kp-front:{X.Y.Z,X.Y,latest}` plus a GitHub Release whose
body is the committed CHANGELOG section. `docker-compose.yml` **pulls** that image by default
(`KP_FRONT_TAG`); building from source is the commented path.

Pick the number by **what the update costs the operator**, not by how much code moved:
PATCH = fixes only, MINOR = features with automatic migrations, MAJOR = operator action
required. The table at the top of [`CHANGELOG.md`](CHANGELOG.md) is the contract – with its one
0.x exception: while we are 0.x, operator action bumps MINOR and leads the Upgrade notes.

Write the notes for a station commander deciding whether to update tonight – not for the
person who wrote the diff.

## Never commit private / station data

Per-station deployment data is **not** part of this repo and must never be committed:

- Station config files live in `backend/private/` (gitignored) and are loaded via the
  `admin_config` CLI.
- Reference geodata (hydrants, Leitungskataster, canton WMS) lives in a **private data repo**
  and is loaded via `admin_geodata` – never bundled here.
- Host secrets (`SECRET_KEY`, `ADMIN_SECRET`, `DATABASE_URL`) live in environment variables;
  integration credentials live either there or encrypted in the deployment database via
  `/admin` (the environment wins). None belongs in the repo.

Keep deployment data, rosters, and any personal/operational data out of the repository.
