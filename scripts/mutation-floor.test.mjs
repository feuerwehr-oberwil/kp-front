import { describe, expect, it } from 'vitest'
import { checkFloors } from './mutation-floor.mjs'

const mutants = (...statuses) => ({ mutants: statuses.map((status) => ({ status })) })

describe('mutation floor per module', () => {
  it('fails only the module under its own floor', () => {
    const report = {
      files: {
        // 3 of 4 detected (a timeout counts), the runtime error is outside the score: 75 %
        'src/lib/weak.ts': mutants('Killed', 'Timeout', 'Killed', 'Survived', 'RuntimeError'),
        // 1 of 2: 50 %, far under the other module's floor but at its own
        'src/lib/low.ts': mutants('Killed', 'NoCoverage'),
        'src/lib/new.ts': mutants('Survived'),
      },
    }
    const { below, total } = checkFloors(report, { 'src/lib/weak.ts': 76, 'src/lib/low.ts': 50 })
    expect(below.map((m) => [m.file, m.score])).toEqual([['src/lib/weak.ts', 75]])
    expect(total.score).toBeCloseTo((100 * 4) / 7)
  })

  it('fails a floored module the report has no score for', () => {
    const report = { files: { 'src/lib/broken.ts': mutants('CompileError') } }
    const { below } = checkFloors(report, { 'src/lib/broken.ts': 50, 'src/lib/gone.ts': 50 })
    expect(below.map((m) => m.file)).toEqual(['src/lib/broken.ts', 'src/lib/gone.ts'])
  })
})
