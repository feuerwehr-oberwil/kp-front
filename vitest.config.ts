// The unit suite: `pnpm test`, `just ci-unit`. Vitest reads this file and not vite.config.ts, whose
// plugins, aliases and defines it takes over. On its own, because the pool needs
// `vitest/node`, and `vite dev` and `vite build` should not load the test runner to start.
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'
import { unitWorkers, warmForks, WarmSequencer } from './scripts/unit-pool.ts'

export default defineConfig((env) => ({
  ...viteConfig(env),
  test: {
    // Fast, dependency-light unit tests for pure lib code. jsdom only where a test needs
    // the DOM (the hook test); most run in the default node environment.
    environment: 'node',
    // sim/repro: the plain tests of the sync harness. Its long parts (the merge properties, the
    // engine simulator) have a config of their own and stay outside this suite (sim/README.md).
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'scripts/**/*.test.mjs', 'sim/repro/**/*.test.ts'],
    // jsdom files start with a matchMedia that matches no query (the file says why)
    setupFiles: ['src/test/jsdom.setup.ts'],
    // Worker processes that stay, each file still on a clean start: scripts/unit-pool.ts.
    // `isolate: false` is what lets a worker take the next file; the cleaning is unit-worker.ts.
    pool: warmForks,
    isolate: false,
    sequence: { sequencer: WarmSequencer },
    maxWorkers: unitWorkers(),
    // When a test counts as hung. Every CPU has a worker, so a test that needs 3 s alone (it draws a PDF)
    // passes Vitest's 5 s on a slow runner. No measure of speed: a test that is one says so itself.
    testTimeout: 15_000,
    // Packages with state a test can change are evaluated for each file, like our own modules: the
    // databases of fake-indexeddb, the platform Capacitor saw when it was imported, Base UI's idea
    // of the browser and its open layers. pdf.js, because its legacy build adds missing functions to
    // the globals while it loads: the worker takes them back after the file, and the next one needs them.
    // The coverage provider is loaded by Node itself: Vite's runner has no `import.meta.resolve`,
    // and in a merge of shards, which starts with their module lists, it takes every module of the
    // project for loaded already.
    server: { deps: { inline: [/fake-indexeddb/, /@capacitor\//, /@base-ui\//, /pdfjs-dist/], external: [/scripts\/unit-coverage\.ts/] } },
    // Coverage: CI measures the whole suite ONCE (`just ci-unit`, or its shards and
    // `just ci-unit-merge`) and fails below the floor in scripts/coverage-floor.json. The floor only
    // goes up – `pnpm coverage:raise` after a run lifts it to what was measured (minus half a point
    // of slack, so an unrelated refactor does not trip it) and never lowers it. Components count
    // too: a surface without a test should show as a gap, not be outside the measurement.
    coverage: {
      provider: 'custom',
      customProviderModule: './scripts/unit-coverage.ts', // V8's, added up in batches
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.{ts,tsx}', 'src/**/*.setup.tsx', 'src/**/*.bench.ts', 'src/**/*.d.ts'],
      reporter: ['text-summary', 'json-summary'],
      thresholds: JSON.parse(readFileSync(new URL('./scripts/coverage-floor.json', import.meta.url), 'utf-8')).floor,
    },
  },
}))
