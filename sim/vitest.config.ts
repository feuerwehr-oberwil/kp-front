// Vitest config for the long parts of the harness under sim/: the merge properties and the engine
// simulator (sim/README.md). The app's own suite (vitest.config.ts) runs the plain tests of
// sim/repro/ only. This config includes sim/ and nothing else:
//   pnpm exec vitest run --config sim/vitest.config.ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['sim/**/*.test.ts'],
    // the test process may talk to loopback only (proved by sim/netblock.test.ts)
    setupFiles: ['sim/netblock.ts'],
    // a run takes minutes and must leave room for other work: two workers at most
    maxWorkers: 2,
    // a property with 10,000 examples and a simulator campaign are long by design
    testTimeout: 3_600_000,
    hookTimeout: 120_000,
  },
})
