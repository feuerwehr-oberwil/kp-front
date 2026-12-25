// The coverage provider of the unit suite: V8's own (vitest.config.ts · test.coverage), with one
// difference in the main process. The workers count and report as Vitest has them do.
//
// It adds the reports up 50 at a time. There is one per test file, and Vitest adds each to the
// sum of all before it, which goes through the whole sum again every time: 42 s after the last
// test for about 900 reports, 2 s in batches (25.12.2026).
import { createRequire } from 'node:module'
import v8 from '@vitest/coverage-v8'
import type { V8CoverageProvider } from '@vitest/coverage-v8/dist/provider.js'
import type { CoverageProviderModule } from 'vitest/node'

type ReadReports = Parameters<V8CoverageProvider['readCoverageFiles']>[0]
/** What V8 counted; `startOffset`: the code Vitest puts in front of a module. */
type Report = { result: { url: string; startOffset?: number }[] }

const BATCH = 50

// what V8's provider adds up with, found from there: it is no package of ours
const { mergeProcessCovs } = createRequire(import.meta.resolve('@vitest/coverage-v8'))('@bcoe/v8-coverage') as { mergeProcessCovs(reports: Report[]): Report }

/** One report for many. The library drops `startOffset`, as Vitest notes where it puts it back. */
function sumOf(reports: Report[]): Report {
  const offsets = new Map(reports.flatMap(({ result }) => result.map(({ url, startOffset }) => [url, startOffset])))
  const sum = mergeProcessCovs(reports)
  for (const script of sum.result) script.startOffset = offsets.get(script.url)
  return sum
}

export default {
  ...v8,
  async getProvider() {
    const { V8CoverageProvider } = await import('@vitest/coverage-v8/dist/provider.js')
    class UnitCoverage extends V8CoverageProvider {
      override readCoverageFiles({ onFileRead, onFinished, onDebug }: ReadReports) {
        let batch: Report[] = []
        const addUp = () => {
          if (batch.length > 0) onFileRead(sumOf(batch))
          batch = []
        }
        return super.readCoverageFiles({
          onDebug,
          onFileRead: (report: Report) => { if (batch.push(report) === BATCH) addUp() },
          onFinished: (project, environment) => { addUp(); return onFinished(project, environment) },
        })
      }
    }
    return new UnitCoverage()
  },
} satisfies CoverageProviderModule
