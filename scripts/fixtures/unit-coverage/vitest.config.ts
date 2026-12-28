// The unit suite's own config and coverage floor, on the files beside this one (scripts/unit-pool.test.mjs).
import { defineConfig } from 'vitest/config'
import unit from '../../../vitest.config.ts'

const here = 'scripts/fixtures/unit-coverage'
export default defineConfig((env) => {
  const config = unit(env)
  return { ...config, test: {
    ...config.test,
    include: [`${here}/*.fixture.ts`],
    coverage: { ...config.test.coverage, include: [`${here}/{parts,untested}.ts`] },
  } }
})
