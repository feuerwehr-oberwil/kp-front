# CI and local validation

CI keeps the production-container, browser, visual, performance, coverage and security gates.
Independent work runs alongside other checks; browser suites may share a runner and its image,
never a database or fake fleet. Workflow definitions live in `.github/workflows/ci.yml`.

## Fast local feedback

Use `just dev` for the running application, `just test-changed` while editing, and `just ci`
before pushing a complete change. `test-changed` only reruns the backend's previously failed
tests; a green result does not mean the backend suite passed.

`just ci` runs only the stacks the branch can affect. `scripts/ci-scope.mjs` compares every
change against the merge base with `origin/main` (committed, staged, unstaged, untracked) and
prints which stack runs and the file that pulled it in:

- A stack runs for its own files (`backend/` and `docker-compose.dev.yml` for the backend;
  `src/`, `public/`, `site/`, `e2e/`, `tools/`, `scripts/`, `sim/` and the root frontend configs for
  the frontend), and for any file its code or tests read by path – the backend tests read
  `src/data/boardTemplates`, `src/lib/prefs.ts`, `CHANGELOG.md` and `package.json`, the frontend
  tests read backend JSON and Python. Comments and docstrings don't count, nor does a path in
  the middle of a string.
- The `justfile`, `shared/` and the shell/Python scripts in `scripts/` run both stacks.
- Docs, examples and CI workflows run neither stack unless a test reads them.

GitHub CI still runs every gate on every PR, so a wrong skip turns the PR red, never main.
CI's Frontend, Backend and Static analysis jobs call the recipes below, after the job's own setup,
so a check added to a recipe runs on both sides. (CI runs the parts of `ci-unit` and
`ci-backend-checks` on several runners – [below](#why-a-run-takes-as-long-as-it-does).) Each side keeps its
own Postgres: CI a service container, `just ci-backend` a throwaway database on the tests'
own server.
`just ci-all` forces everything (it requires just 1.56 or later); its five dependencies run
in parallel, and `just ci-no-backend` runs all but the backend:

- `just ci-frontend`: lint (the app, the e2e specs, the build configs and `scripts/`),
  browser-spec types and inventory, build-config types (`tsconfig.node.json`: `vite.config.ts`,
  `vitest.config.ts` and its pool, `vitest.mutation.config.ts`), the types of the sync harness
  (`tsconfig.sim.json`: `sim/`), the app types and the production build, hidden sourcemaps,
  bundle/site checks, vulnerability and license audits. Lint, the app types, the other types and
  the build run side by side.
- `just ci-lint-typed`: the type-aware lint of `src/` (`pnpm lint:typed`, `eslint.typed.config.js`),
  today one rule, `no-floating-promises`. CI's Frontend job runs it beside `ci-frontend`. It is not
  part of `ci-frontend`, so the pre-push hook skips it: with the untyped rules in one process eslint
  ran out of heap (26.11.2026).
- `just ci-unit`: the whole frontend suite with its unchanged global coverage floor. It starts as
  many workers as the machine has room for (`scripts/unit-pool.ts` · `unitWorkers`: three quarters
  of the CPUs, fewer on a busy machine, all of them on a runner with four); `just ci-unit 4` sets
  the number. `ci-all` runs four, so it can coexist with TypeScript and pytest, and `ci-no-backend`
  eight. How the suite runs, and in parts on several machines: [below](#the-unit-suite). The plain
  tests of the sync harness (`sim/repro/`) are part of it. The merge properties, the engine
  simulator and its campaign are long by design and run by hand only
  ([`sim/README.md`](../../sim/README.md)).
- `just ci-backend`: migration/model drift, PostgreSQL tests, Ruff, mypy and dependency audits
  (`just ci-backend-checks` – CI's «Backend» job – on a throwaway database).
- `just ci-static-analysis`: history in new comments (`scripts/check_comments.py`), duplicates (jscpd),
  dead backend code (vulture), unused and missing backend dependencies (deptry) – CI's «Static analysis» job. A backend-only branch runs it too.

`ci-frontend` audits the production dependencies (`pnpm audit --prod --audit-level high`). The
audit of the whole tree at moderate, dev tooling included, runs daily in «Upstream APIs (daily)»
(`.github/workflows/upstream-apis.yml`, job «Dependency audit (full tree)»): a red run opens the
`dependency-audit` issue, the next green daily run closes it. In the required check it turned main and
every PR red with no code change (17.11., 01.12. and 03.12.2026).

`just _audit-backend` runs `pip-audit`. Through 7 January 2027 UTC it ignores only
[CVE-2026-137940](https://github.com/python-pillow/Pillow/security/advisories/GHSA-rr9w-vmjp-9cg9)
on Pillow 13.0.0. During that exception, the check fails if a Python source file in the app
or its installed dependencies mentions `ImageMath` or `_imagingmath` outside Pillow's own
`ImageMath.py`. A different Pillow version or the start of 8 January restores the full audit.

### A static gate runs once per tree

`ci-frontend`, `ci-backend-static` and `ci-static-analysis` run the steps that read nothing but
the tree through `scripts/tree-stamp.sh`. After a pass it leaves a stamp under `tmp/stamps/`. The
key is the path and the content of every file git tracks, and of every file it would track, as
they are on disk. The next run on the same tree prints that it skips these steps. This holds for
each recipe that runs these gates (`just ci`, `just ci-all`, `just ci-static`) and for the
pre-push hook. An edit, a new file, a changed lockfile or a rebase that changes a file gives a new
key. A commit, a push, another branch name or a rebase that leaves every file as it is does not.
A failed run leaves no stamp, and neither does a run during which the tree changed. A stamp is
good for 7 days.

- What reads more than the tree runs every time: `scripts/ci-scope.mjs` (the base of the branch),
  the baseline guard (the commits of the branch) and `pnpm audit` (the advisory database).
- Not in the key: what git ignores (installed packages, build output, a local `.env`), the tools
  on the machine and the variables of the shell. After a change there with no tracked change, run
  with `TREE_STAMP=off` in front of the recipe (`TREE_STAMP=off just ci-static`) until it passes:
  such a run skips no gate, and a gate that fails loses its stamp. A skipped gate builds nothing,
  so `dist/` stays as the last build left it.
- With `CI` set, every step runs and no stamp is written: a check can be stricter there.
- `TREE_STAMP=probe` asks only: a gate with a stamp for this tree is skipped as always, and a
  recipe stops (exit 3) at the first gate that would run. The steps that run every time (above)
  run in a probe too. `just gate` asks this way before it waits for the lock – see
  [below](#several-agents-on-one-machine).
- The pre-push hook uses a stamp only when nothing is uncommitted. A stamp speaks for the working
  tree, and a push sends commits. With a tracked change or a file git would track, every gate runs.
  The same holds when the index hides a file from `git status` (assume-unchanged, skip-worktree).
- The test suites have no stamp: it would hide a flaky test. GitHub CI skips nothing.

Use `just --jobs 1 ci-all` on a memory-constrained machine or to diagnose a timing-sensitive
test.
TypeScript's incremental cache lives under `node_modules/.cache/typescript/`, with distinct app
and browser-spec files. It is disposable and confined to the checkout; delete that directory
to force a cold typecheck. Changed source/configuration still invalidates the relevant checks.

For targeted backend checks, `just test-backend -n 0 -x tests/test_example.py` uses a database
named for that invocation, with a separate database per xdist worker. Parallel worktrees must
not create/drop a shared `kpfront_test_gwN`. The parent test database is removed on exit; the
test fixtures own worker cleanup. Development data is never the test target: the databases live on a
server of their own (`docker-compose.dev.yml` · `db-test`, `127.0.0.1:5435`), in memory, which the
recipes start. `docker compose -f docker-compose.dev.yml --profile test rm -sf db-test` removes it.

`just ci-backend-tests 1/2` runs one part of the backend suite against `DATABASE_URL`: every second
test, so the parts take the same time and nobody keeps a list (`backend/tests/parts.py`). What keeps
the suite fast, and what a new test must not do: [`backend/README.md`](../../backend/README.md) › Tests.

Local PostgreSQL containers (development, performance and visual checks) publish their ports
on `127.0.0.1` only. Their public test credentials must not expose a database to the LAN.

### Several agents on one machine

- Run every heavy recipe through `just gate <recipe> [args]` (for example `just gate ci`). It
  holds `/tmp/kp-front-heavy.lock`, so only one heavy job runs at a time, and waits up to 9 min
  for it. Its first line says how long it waited («gate: waited 12 s for the heavy lock»).
- `just gate ci-static`, and `just gate` with one of its three gates (`ci-frontend`,
  `ci-backend-static`, `ci-static-analysis`), asks the tree stamps first. When each gate passed on
  this tree already, nothing heavy is left: it takes no lock and says so («gate: ci-static took no
  lock»). So run `just gate ci-static` before a push. With nothing uncommitted, the push hook then
  skips every gate. The light steps that run every time (`scripts/ci-scope.mjs`, the baseline
  guard, `pnpm audit`) run in that question, without the lock. When one of them fails there,
  `gate` goes on to the lock, and the full run gives the result.
- `gate` retries a recipe (up to 3 attempts) only when it segfaulted: exit 139, or a failure whose
  output shows a segfault (`pnpm exec` reports a crashed node as exit 1). Every other failure is
  a real result: read the log tail it prints and fix the cause.
- Run `gate` in the foreground. A gate in the background makes you poll its log.
- Build once per change. When `just ci` selects the frontend gate, it already type-checks and
  builds, so do not run `just check` or `just build` before it. For frontend validation on a
  backend-only branch, run `just gate ci-frontend`.
- For a throwaway stack or shots after a later edit, `just build-stack` builds without the
  type-check. Then `VISUAL_SKIP_BUILD=1 just gate visual` reuses that `dist/`; drop the variable
  when `dist/` is older than the source.
- Before/after screenshots for a review: CI's «Visual» job shoots the states in
  `e2e/screens.visual.ts` on every PR, so add a state there instead of shooting by hand. For an
  existing state the committed baseline is the «before». A new state has no baseline: shoot it
  once on the base revision if the review needs a pair.

## Mutation testing

`pnpm test:mutation` runs Stryker against eleven critical frontend modules and their dedicated
Vitest suites: workspace merging, workspace sync, the media queue, the audit outbox and event
scope, the undo timeline, the server clock, sync alerts, Atemschutz calculations, alarm
delivery and device alarm readiness. JSON equality and serialized work left the list on
26.11.2026 (97 % and 100 % in the audit below: nothing left to learn). The source list in
`stryker.config.json` and test list in `vitest.mutation.config.ts` define the scope; this is not
an application-wide or backend score.

The runner changes copied source inside `.x-stryker-tmp`, never the working files. Four workers
use Vitest's test-level coverage to select tests. Static mutants and every mutation operator
remain enabled. No dashboard upload is configured. HTML and JSON reports are local under
`reports/mutation/`; incremental results live at `reports/stryker-incremental.json`. Both
locations are ignored by git. The explicit plugin entry is required for pnpm's isolated layout;
Vitest transpiles the mutated TypeScript, and `just check` still checks the real source.

Keep test selection in Vitest. Stryker 10.1.1's `testFiles` option passes file filters through
the runtime-activation path even for static mutants, activating them after module constants
were initialized. This produced false survivors for an empty merge policy and deleted clock
cache prefixes. `pnpm test:mutation:smoke` exercises the real runner against the clock's
`SW_CACHED_API_PREFIXES` declaration: the array deletion and both prefix changes must all be
`Killed` by assertions. Timeouts do not pass this canary. Run it after a runner/Vitest upgrade
or changing test selection.

Use `pnpm test:mutation --force` for an independent cold run. An ordinary rerun recomputes
coverage and reuses only unchanged outcomes; record the reuse count with published results.
Force a cold run when changing test selection or runner settings. To focus an investigation,
pass `--mutate src/lib/undoTimeline.ts`; it replaces the source list, so a focused score is not
comparable with the eleven-module score. Keep the source and test selections identical for a
before/after comparison. Review `Survived` and `NoCoverage` mutants as missing-test candidates;
`Timeout` and `RuntimeError` need separate inspection and do not prove an assertion detected the
fault. Equivalent changes can survive correct tests: record the reason instead of asserting
private implementation details or suppressing mutation operators to improve the score.

This is a quality check separate from the existing coverage floor and the eight required PR
checks. It runs by hand, and every Monday in «Mutation testing (weekly)»
(`.github/workflows/mutation.yml`, also Actions → Run workflow): a cold run whose per-module
table lands in the job summary and whose HTML report is an artifact; it gates no merge. Each
module has its own floor in `scripts/mutation-floor.json`: its measured score, rounded down.
`scripts/mutation-floor.mjs` writes the table and turns the run red when a module falls under
its floor. A floor only goes up: raise it when a run measures the module higher, in its own
commit; never lower it to make a run pass (the baseline guard holds that). A module new to the
scope gets its floor from its first run. Run `just ci` before pushing as usual.

One floor of 78 % over the whole scope held until workspace sync and the media queue joined it
on 26.11.2026: the run of 30.11.2026 (job 141902628516, a cold run at `8d1754137`) scored
73.85 % and stayed red with no module worse than before. Its scores are the floors:

| Module | Score | Floor |
| --- | ---: | ---: |
| `api/workspaceSync.ts` | 61.53% | 61 |
| `mergeWorkspace.ts` | 66.80% | 66 |
| `auditEventStore.ts` | 72.41% | 72 |
| `mediaQueue.ts` | 82.32% | 82 |
| `atemschutz.ts` | 82.41% | 82 |
| `alarm.ts` | 82.99% | 82 |
| `serverClock.ts` | 87.31% | 87 |
| `undoTimeline.ts` | 87.78% | 87 |
| `alarmReadiness.ts` | 97.71% | 97 |
| `syncAlert.ts` | 98.63% | 98 |
| `eventScope.ts` | 100.00% | 100 |
| all | 73.85% | – |

### Audit on 2026-10-28

Stryker 10.1.1, Vitest 4.1.12 and Node 22.23.1; baseline application/tests at `c09054e8`,
with the runner configuration above. Both sides use the same eleven source/test selections,
with no ignored operators or static mutants. The baseline ran cold; the final result follows
a cold after-run and two incremental refinements (2,900 and 3,003 unchanged results reused).
The focused suites grew from 325 to 417 tests. The undo fix removes two mutation sites.

| Outcome | Before | After |
| --- | ---: | ---: |
| Generated mutants | 3,135 | 3,133 |
| Killed by tests | 2,069 | 2,459 |
| Timeout | 28 | 29 |
| Survived | 680 | 511 |
| No coverage in the selected suites | 357 | 134 |
| Runtime error | 1 | 0 |
| Stryker score | 66.91% | 79.41% |

Stryker's score includes timeouts and excludes runtime errors; the counts above keep those
distinct from test kills. This is a 12.50 percentage-point improvement, with 390 additional
test-killed mutations. These measurements do not claim a backend or application-wide score.

| Module | Before | After |
| --- | ---: | ---: |
| Alarm delivery | 24.72% | 83.90% |
| Device alarm readiness | 83.25% | 97.54% |
| Atemschutz calculations | 73.80% | 80.82% |
| Audit outbox | 63.12% | 74.70% |
| Event scope and observation IDs | 90.24% | 100.00% |
| JSON equality | 87.76% | 96.94% |
| Workspace merge | 58.62% | 63.59% |
| Serialized work | 100.00% | 100.00% |
| Server clock | 76.69% | 87.31% |
| Sync alerts | 93.15% | 98.63% |
| Undo timeline | 78.31% | 87.78% |

New cases cover alarm cadence, connected audio nodes and non-overlapping pips, mute/wake-lock
lifecycle, permission and notification fallback, readiness expiry and storage corruption,
UTF-8 beacon limits, delayed audit acknowledgements/refusals after ownership changes, automatic
retries, stable leading-zero event hashes, array-like JSON objects, duplicate crew IDs,
pressure/timestamp pairing, exact clock boundaries, duplicate offline timers and grouped undo.
The grouped-undo case failed on the baseline: after a group lost all but one part, its toast
dropper could not remove the recorded step, leaving the action available to undo twice.

The remaining 511 survivors and 134 uncovered sites are retained in the report and denominator.
Priorities for another pass are the merge's board-form removal/restoration and signature paths,
and audit hydration/promotion/durability races. Existing broader suites such as
`boardPassengers.test.ts` and `reportSignature.test.ts` cover some paths outside this selected
measurement; inspect those before adding redundant tests. Audio fallback and chime-envelope
cases also remain. Not every survivor is a missing assertion: sequence counters changed from
increment to decrement still invalidate equality tokens, an extra comparison of two absent
array slots remains equal, and several optional-array fallbacks cannot run after hydration.
Type-only tripwires can survive too: Vitest transpiles mutants without a TypeScript checker.
No such cases were suppressed to improve the score.

## Restore drill (weekly)

«Restore drill (weekly)» (`.github/workflows/restore-drill.yml`) runs every Monday, on a PR that
touches the backup path, `docker-compose.yml` or a migration, and by hand from Actions. It fills a
deployment with the example data, one Einsatz and a photo, takes a backup with `scripts/backup.sh`,
puts it back into a second, freshly installed deployment with `scripts/restore.sh`, and compares
every row of every table and every file's checksum (`.github/scripts/drill-inventory.sh`). Then the
copy starts, takes the PIN and shows the photo. It gates no merge; a red scheduled run opens the
`restore-drill` issue, the next green one closes it.

## The unit suite

`vitest.config.ts` runs the test files in **warm workers** (since 25.12.2026): a worker process
takes one file after the other instead of ending after each. Starting a process, jsdom and React
again for every one of 895 files was more than half of the bill. Between two files the worker
clears the timers, closes the jsdom window, evaluates our own modules again and puts the globals
and `process.env` back (`scripts/unit-worker.ts` lists it; `scripts/unit-pool.test.mjs` proves it
with files that leave all of that dirty). So a test file still starts clean, with two things to know:

- **Module state of a package stays**, except for the packages named in `server.deps.inline`. A
  package whose state a test can change belongs into that list.
- **React prints some warnings once per process.** Assert «no React warning» only for one that it
  repeats, such as two equal keys.

A file that fails ends its worker, so a test that hangs does not take the next file with it. Only with
`--maxWorkers=1` one worker takes all files, whatever fails. A test counts as hung after 15 s, not
Vitest's 5 s: the workers keep every CPU busy, and the slowest tests need 3 s of one.
When a test behaves differently in the suite than alone:

- `pnpm test --pool=forks --isolate <file>` runs it in a process of its own, as Vitest does by default.
- `pnpm test --sequence.seed=7` runs the files in another order, the same one for the same number;
  with `--sequence.shuffle` the tests inside each file change their order too.

**In parts, on several machines.** `just ci-unit-shard 1/3` runs a third of the files, by estimated
work, and writes `.vitest-reports/`; `just ci-unit-merge` needs that folder from all shards, from the
same commit at the same path. It adds up the coverage, checks the floor and writes
`coverage/coverage-summary.json`. It refuses reports that are not the whole suite: a test file that
ran in no shard, or in two. A shard alone checks no floor.

**Coverage** is V8's. `scripts/unit-coverage.ts` adds the reports of the test files up 50 at a time
instead of one by one, which took 42 s after the last test. The files that no test loads count as
uncovered, as before.

## Tests, ratchets and holds

Moved here from AGENTS.md on 2026-10-18, wording unchanged.

**Tests** are Vitest, colocated as `*.test.ts(x)`: pure `src/lib` logic in the default node
environment, and component and hook tests in jsdom (a `@vitest-environment jsdom` line at the
top of the file – about half of the files); the backend uses pytest. `just hooks` (once per
clone) points git at `.githooks/`, whose pre-push hook runs `just ci-static` (the deterministic gates; the suites flake under load on a shared box and stay `just ci`'s and CI's); `git push --no-verify`
skips it for a 3am hotfix. The clone's `.githooks/` wins over a hook folder you set for all your
repositories (`git config --global core.hooksPath`): its pre-commit hook passes each commit on to
that folder's `pre-commit` (a secret scan, for example), and the folder's other hooks do not run in
this clone. Each worktree runs the `.githooks/` of the branch it is on: on a branch from before that
pre-commit hook, a commit skips your own hook until the branch is rebased on main. `just hooks`
does not switch a clone while it has such a worktree. `just ci` also runs the coverage floor, the bundle budget,
audits, licenses, the static analysis and `just schema-check` (a throwaway Postgres migrated to
head, then `alembic check` against the models); image, secrets, shared files, e2e, visual and perf
stay CI's.

- **Corrections become checks.** The house eslint plugin `scripts/eslint-kp.mjs` (rule tests
  beside it) holds what owner corrections taught: no raw `useEffect`/`useLayoutEffect` or timer
  (`setTimeout`, `setInterval`, `requestAnimationFrame`, `requestIdleCallback`) in product code
  outside `src/lib`, no screen text written into JSX, and a `-- reason` on every `eslint-disable`.
  A rule starts as a ratcheted warning and becomes an error in `eslint.config.js` once its count
  reaches 0 (screen text since 22.11.2026, like the `src/lib/incidents` and `src/lib/overlays`
  import doors and the `crypto.randomUUID` ban).
- **Ratchets only go down.** The eslint warnings per rule and what `eslint-disable` directives
  silence per rule (`scripts/eslint-baseline.json`, `rules` and `silenced`; `pnpm lint` fails when
  a count goes up, or down without `pnpm lint:update` – a non-null `!` outside the tests counts as
  a warning; the type-aware rules the same way in `scripts/eslint-typed-baseline.json`, `pnpm
  lint:typed` and `pnpm lint:typed:update`), the style-debt
  baseline (`src/styles/styleDebt.baseline.json`,
  [`ui-conventions.md`](../ui-conventions.md#tokens-the-cascade-and-the-scales); a count that went
  down is only a console note there, and in `controlDebt.test.ts`), the dead-code findings
  (`pnpm knip`: unused files, exports, types and dependencies per kind against
  `scripts/knip-baseline.json`, config `knip.json`; an export used only in its own file does not
  count, a count that went down is a note, `node scripts/knip-ratchet.mjs --update` lowers it)
  and the vitest
  coverage floor are lowered (the floor raised) when you fix something and never moved the other
  way to pass. The gzipped entry, App, maplibre, pdf-worker and CSS chunks have a +5 % budget
  against `scripts/bundle-baseline.json` (`scripts/check-bundle-size.mjs`, CI), and so do two
  sums: `preload`, every chunk `index.html` modulepreloads (loaded on every start beside the
  entry), and `precache`, every file the service worker precaches (what a fresh install
  downloads; an update comes as a patch, `app/app_patches.py`). Each file is gzipped on its own (level 6, `zlib` default). A deliberate growth is an
  `--update` in its own commit, with the reason.
- **No regex lookbehind in the build** (`scripts/check-browser-syntax.mjs`, CI, after `pnpm build`):
  Safari reads it from 16.4 and the browser floor is 15.4. It reads the built files, so a library's
  regex counts too, and Node knows the syntax, so no unit test can see it.
- **The baseline guard holds that rule** (`scripts/baseline-guard.mjs`, first step of
  `just ci-static-analysis`). For every commit since the merge base with `origin/main` it compares
  the limits each baseline file sets with the commit's parent's: the eslint, knip and style-debt
  counts, each chunk's bundle limit (size plus budget), the coverage floor, both jscpd thresholds,
  each perf metric's limit (value plus tolerance, on every runner speed the gate scales to),
  jscpd's `minTokens`, `minLines` and `maxLines`, Stryker's `break` floor (unset since the
  per-module floors) and each module's mutation floor. A loosened limit
  fails when the same commit changes any other file; tightening always passes, and so does a new
  baseline file. A new rule's first count is a raise too: commit it on its own. A merge commit may
  take either parent's limit, but none looser than every parent has – a conflict in a baseline is
  not the place to raise it. A bundle chunk that leaves the baseline is a retired chunk, not a
  raise.
  `controlDebt.test.ts` keeps its baseline in TypeScript and is not covered.
- **Dead code and duplicates beyond knip** (`just ci-static-analysis`, part of `just ci` and the
  required «Static analysis» check; `just lint-dead` adds knip): jscpd fails when the share of
  duplicated lines goes above `threshold` in `.jscpd.json` (frontend, 1 %) or `backend/.jscpd.json`
  (0.5 %). vulture (`[tool.vulture]` in `backend/pyproject.toml`, confidence 60) fails on a name
  that is neither used nor in `backend/vulture_whitelist.py`, and deptry on an unused or missing
  backend dependency. The baselines are of 25.11.2026: fix a new finding, or add it to the whitelist under its reason.
  Never raise a threshold to pass.
- **`jsdom` is held on 30.0.x** (`~30.0.1`, Dependabot ignores everything from 30.1.0): since
  30.1 its blob URLs cannot read the Node `Blob` Vitest supplies, so maplibre-gl fails at import
  and MapView, mapTwist and the IncidentWorkspace harness stop loading. MapLibre 6 did not fix
  it: jsdom 31.0.0 on maplibre-gl 6.14 still fails that way, plus five `JournalComposer` cases
  (#557, 08.11.2026). Lift it with a jsdom release that passes the whole suite, in a PR that also
  removes the Dependabot rule – never by mocking MapLibre away in those tests.
- **CLI subprocess tests run outside `backend/`**: pydantic reads `.env` from the cwd, so a
  station's `backend/.env` would leak into them (`tests/test_admin_cli_output.py` · `_run`).
- **e2e** runs on the production image in CI ([`e2e/README.md`](../../e2e/README.md)). ⚠️
  **Every e2e test fails when the app reports a client error or a render storm** (`e2e/guard.ts`,
  24.09.2026). A spec imports `test` from `e2e/helpers`, never from `@playwright/test` (eslint
  enforces it). A report a test provokes on purpose is listed with `expectedClientErrors`;
  nothing turns the guard off.
- **The look is checked, advisory.** CI's «Visual» job shoots sixteen frozen states and compares them with
  `e2e/visual/baseline/` (`maxDiffPixels: 20`); since 15.11.2026 a difference is a warning with
  the pictures attached, not a red check (an error the app reports in a state is one). A changed pixel you did not mean is still a regression;
  a look you changed on purpose gets new baselines from CI (`just visual-accept <run-id>`) in its
  own commit, saying why – never to turn the check green, never shot on a laptop
  ([`visual-regression.md`](visual-regression.md)).
- **Performance is gated too.** CI's «Performance» job walks real user journeys on the busiest
  Einsatz on record and fails on regressions against `e2e/perf/baseline.json`; a red check
  blocks the merge like a failing test (except on a Dependabot PR, where it only reports), and a baseline is never accepted (nor a tolerance
  loosened) to turn it green. The rules for an agent are in
  [`perf-journeys.md`](perf-journeys.md#the-gate-is-part-of-done); read it before adding or
  changing a journey.
- **Large / long incidents and performance** are measured, not guessed:
  [`fat-incident.md`](fat-incident.md), [`perf-journeys.md`](perf-journeys.md).
- **Field crash reports** are one `kpfront.clienterror` log line; hidden sourcemaps turn their
  stacks back into source ([`SOURCEMAPS.md`](../SOURCEMAPS.md)).
- For interactive changes a unit test can't cover, use `/code-review` on the diff and `/verify`
  to drive the real app.

## What runs in GitHub

**Verification before prod (the CI gate).** Prod deploys from `main`, so a red `main` reaches
the field: develop on a branch, push, let `ci.yml` go **fully green**, *then* merge – never merge
a red branch. **The gate is server-enforced:** branch protection on `main` requires the eight
checks below to pass before a merge – *Performance (user journeys vs baseline)* since
13.10.2026. `enforce_admins` is **off** on purpose, so a 3am hotfix can still bypass it – that is
the only intended bypass, not a routine one.

The required checks retain their names, so branch protection needs no migration:

| Required check | Execution |
| --- | --- |
| Frontend (tsc + build) | Requires the static checks and every part of the unit suite, then merges the parts and holds the one global coverage floor. |
| Backend (ruff + alembic + pytest) | Requires «Backend static» (Ruff, mypy, migrations/schema check, audits) and the suite's two parts, each with a locked Python install and a real PostgreSQL of its own. |
| Image (hadolint + build + smoke) | Requires hadolint, the whole Dockerfile built from end to end, the same SPA files in it as in the image the browsers drove, and all twelve isolated browser suites. They drive every e2e spec against the production container except the journeys and screenshots – among them the white-screen smoke (`e2e/smoke.spec.ts`) and the field scenario of the Übung on 23.09.2026 (`e2e/field-scenario.spec.ts`: a parked vehicle sending GPS, a coupled Leitung, a tapped Trupp, and then three devices on one login). |
| Visual (screenshots vs baseline) | Two stacks of its own, half of the states on each; unchanged screenshot thresholds. Advisory: a difference warns and uploads the pictures; a failed stack or an error the app reports in a state fails it. |
| Performance (user journeys vs baseline) | Requires the three walks, each alone on a runner with its own stack and calibration, and judges their numbers in one report; unchanged journeys, confirmation and budgets. Reports without failing on a Dependabot PR. |
| Secrets (gitleaks) | Scans the tracked tree. On a pull request it also scans the commits of that pull request, so a secret that one commit adds and a later one removes is found. |
| Shared files match KP Rück | Compares the shared manifest against the paired/default sibling branch. |
| Static analysis (jscpd + vulture + deptry) | `just ci-static-analysis`: duplicates in both stacks, dead backend code, unused and missing backend dependencies. |

The aggregate checks (Frontend, Backend, Image, Performance) run even after a dependency fails and
accept only `success` from every child. A failed, skipped or cancelled child cannot make the
required check green.

### Why a run takes as long as it does

A run takes about 4 minutes when it has the runners to itself and 5 to 6 when it shares them; until
25.12.2026 it was 12–17. Only the four aggregates and three short checks wait for another job, so the
slowest single job sets the time. Seconds per job on two runs of 25.12.2026 – the same job differs by
a third from one runner to the next:

| Job | Jobs | Seconds each |
| --- | --- | --- |
| Browser tests (two suites) | 6 | 131–206 |
| Visual, Performance walk | 1 + 3 | 148–186 |
| Backend tests | 2 | 93–129 |
| Frontend unit tests | 3 | 75–118 |
| Frontend static | 1 | 76–136, up to 249 with a cold lint cache |
| Dockerfile | 1 | 57–81; 196–212 after a change to the SPA or the Dockerfile |
| Shared files, then Secrets, Static analysis, Backend static | 1, then 3 | 10, then 25–48 |
| Frontend (merges the unit parts) | 1, at the end | 27–38 |

A browser job spends 60 s of that on its setup, so more runners with fewer suites help little from
here. When a part grows, look at the browser suites and the walks first: they set the time of the run.

- **At most 20 jobs run at once** on the organisation's plan, all repositories and workflows together,
  about in the order they were created. A run starts 18 and CodeQL two, so they fit alone. With a
  second pull request at the same time, or the native builds, jobs wait: such a run took 296–339 s.
  Before you add a job, put the work beside other work on a runner.
- **The short checks do not take a place from a long job.** «Secrets», «Static analysis» and «Backend
  static» start when «Shared files» ends, after 10 s. ⚠️ Each has `if: !cancelled()`: without it a red
  «Shared files» would skip them, and GitHub counts a skipped required check as passed.
- **When a part grows**, move work, do not add workers to a stack: a browser suite's specs are in
  `e2e/suites.ts` with their seconds, the journeys' parts below them, the unit and backend parts are
  the `matrix` of their job.
- **Several stacks on one runner** (`.github/scripts/stacks.sh`): each suite has a compose project of
  its own – database, volumes, app, fake fleet, one browser worker – and shares the image and the
  processors. ⚠️ Not «Performance»: it measures time, so nothing runs beside a walk.
- Those runners keep Docker's storage in memory: unpacking the image takes 8 s there and 20 s on the
  runner's disk. «Performance» keeps the disk, as its baseline was measured.

### The image

Every browser job builds the production image itself, in ~35 s beside its other setup
(`.github/scripts/image.sh`):

1. The Dockerfile's `runtime` stage. The system packages and Python dependencies under it (stage
   `runtime-deps`, ~420 of 445 MB) come from the Actions cache (`image-base-…`, keyed on the Dockerfile and
   `uv.lock`), so a run asks no apt mirror. Without an entry the job installs them (+20 s), and the job
   `dockerfile` stores one for the next run.
2. At the same time the SPA on the runner (`.github/actions/spa`), without the type check, which
   «Frontend» does.
3. The Dockerfile's last stage over both: the built SPA takes the place of the `frontend` stage
   (a named build context).

One job that builds the image for all was tried first (25.12.2026): the browser jobs waited 75 s for it
and then took 15–35 s to load what it had built.

The Dockerfile's own `frontend` stage is what Railway and a station build. The job `dockerfile` builds
the whole file on every run, boots the result and smokes it (health, seed, login), and «Image» fails
when its SPA files differ from the ones any of the browser runners drove (`scripts/spa-fingerprint.mjs`;
only the build stamp may differ).

That job reads the layer cache (scope `ci-amd64`) and writes it on `main` only: a layer with
`node_modules` is ~400 MB of the repository's 10 GB. Release builds read it too. The standalone workflows
(«Visual baselines», «Restore drill») build the whole Dockerfile through the same composite action. PR
code receives no registry-write token.

The frontend Docker stage copies only its actual inputs: source, public assets, package/lock
files, TypeScript/Vite config and `index.html`. Add a copy when introducing another build-time
input: without it «Image» goes red, because the runner builds the SPA from the whole checkout and the
Dockerfile only from its copies. CI stamps the full revision in its image
label and runtime via `RUNTIME_GIT_SHA`, leaving the frontend's existing test-build stamp alone.
Source/release builds still stamp their full revision in both stages, so changing that revision
also rebuilds their SPA. Python dependencies are installed as the runtime
user so copying a new SPA does not recursively re-own the entire virtualenv.

## Browser suite selection

`e2e/suites.ts` names the suites and what is in each, split by measured time. Set
`E2E_SUITE=<suite>` only against a disposable stack configured like CI's. With no value, local
project selection is unchanged. Do not set it for journeys or screenshots: those retain their
separate projects and measurement environments (`PERF_PART` picks a part of the journeys). A new
spec goes to `core` by itself.

Run `node scripts/check-e2e-suites.mjs` after changing project/spec selection (it is part of
`just ci-frontend`). It discovers the real Playwright inventory, including new files/projects,
without launching a browser or app, and rejects empty suites, duplicate cases or missing cases, the
same for the journeys, and a suite or a part that `ci.yml` does not run exactly once.

A part that never ran must not pass. GitHub has reported a matrix as passed although one of its jobs
never got a runner, so each check that sums parts up asks for every one: «Backend» and «Image» for an
output per part (the script above holds their number), «Frontend» for every part's result file,
«Performance» for every number of the baseline (`perf-report.mjs --complete`), «Visual» for a report of
each stack with every state in it.

Every browser job (the suites, Performance, Visual, «Visual baselines») installs its
browsers through `.github/actions/playwright-browsers`: `~/.cache/ms-playwright` comes from the
Actions cache, keyed on the runner image, the Playwright version and the browser list. So do the
apt packages it needs, fonts included, keyed on the runner image's version too: a hit installs the same
files without asking a mirror. The CDN download was what stalled jobs into their 10-minute
timeout (seven of sixteen runs re-run by hand in October 2026); a Playwright bump starts one cold
run per key. The action reads the release from the runner’s `/etc/os-release`. The Actions
expression for `env.ImageOS` yielded an empty key component on 2026-11-17.

These jobs run on a **pinned** image (`ubuntu-24.04`), not `ubuntu-latest`: Playwright builds its
browsers per Ubuntu release and the visual baselines are shot on this one. On 2026-11-12
`ubuntu-latest` moved to 26.04, the cache handed its 24.04 WebKit to the new image, it could not
start (`libicudata.so.74`), and every recovery run failed without a line of the diff being at
fault. Move the pin in its own PR, in all four jobs at once, and expect one cold run per key.

Before it fetches system packages, the action selects the official Ubuntu archive and security
mirrors when the runner lists the archive. It drops the higher-priority Azure and regional EC2
entries in that case. Both have trickled packages without tripping apt's stall timeout. Recovery
spent 477 seconds downloading 119 MB on 2026-10-27
([runner-images #14823](https://github.com/actions/runner-images/issues/14823)), and a workspace
job spent 474 seconds downloading 32 MB on 2026-11-17. With a custom mirror list that has no
official archive, the runner keeps its configured sources.

Every suite retains the client-error/render-storm guard, the field scenario's no-retry policy,
and the browser's own observation windows. The other specs get one retry in CI; a test that
needed it is named in the job summary and as a warning on the run («Flaky tests», from
Playwright's JSON report) – fix it then, a flake and a regression look the same once it is red. Parallelize by isolated stacks, not additional
workers mutating one shared incident or fleet.

## Measure the delivery path

Measure PR push to mergeable, merge to server readiness, and client update activation separately.
Sum job execution times across all attempts when estimating paid compute; do not count a
workflow's queue, human waiting, or later manual rerun delay as runner execution. Public standard
GitHub runners are free, while a paid provider may normalize minutes by machine size.

Compare warm and cold image paths, artifact export/download/load, browser installation, tests
and cache export separately. A shared producer saves repeated builds but introduces transfer
and a dependency edge; retain it based on complete-workflow measurements. Job timeouts bound
hangs and leave room for cold builds, rather than dropping checks to enforce a target duration.

This workflow does not change Railway's deployment trigger, main branch protection, service
worker update activation, or the release publication policy. A verified production deployment
gate and promotion by tested image digest remain separate deployment changes.
