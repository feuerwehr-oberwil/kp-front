import { describe, expect, it } from 'vitest'
import { offlineSummary, setupStep } from './offlineSummary'
import type { snapshot } from './planSync'

const plan: ReturnType<typeof snapshot> = { phase: 'complete', reason: 'manifest', held: 3, count: 3, total: 3, bytes: 100, last: 1 }
const area = { count: 4, total: 4, bytes: 1000, last: 1 }
const sources = [
  { key: 'catalogue', required: true, lamp: 'device' },
  { key: 'weather', required: false, lamp: 'online' },
] as const

describe('offline readiness headline', () => {
  it.each([
    ['complete', 'manifest', 3, 'ready'], ['failed', 'manifest', 3, 'ready'],
    ['running', 'manifest', 2, 'plans'], ['folder', 'manifest', 0, 'plans'], ['failed', 'file', 2, 'failed'],
  ] as const)('uses the available files for %s / %s / %i', (phase, reason, count, issue) => {
    expect(offlineSummary({ ...plan, phase, reason, held: count }, area, sources).issue).toBe(issue)
  })
  it('requires cached tiles and configured registers, and tolerates an offline refresh failure', () => {
    expect(offlineSummary(plan, { ...area, phase: 'failed' }, sources).ready).toBe(true)
    expect(offlineSummary(plan, { ...area, count: 1 }, sources).issue).toBe('map')
    expect(offlineSummary(plan, area, [{ key: 'address', required: true, lamp: 'part' }]).issue).toBe('registers')
  })
})
it.each([
  [false, false, false, 1], [true, false, true, 2], [true, true, false, 3], [true, true, true, 4],
] as const)('selects the first unfinished setup step (%s, %s, %s)', (folder, data, alarm, step) => {
  expect(setupStep(folder, data, alarm)).toBe(step)
})
