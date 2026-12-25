// The unit suite's own config, on the fixtures beside this file (scripts/unit-pool.test.mjs).
import { defineConfig } from 'vitest/config'
import unit from '../../../vitest.config.ts'

export default defineConfig((env) => {
  const config = unit(env)
  return { ...config, test: { ...config.test, include: ['scripts/fixtures/unit-worker/*.fixture.ts'] } }
})
