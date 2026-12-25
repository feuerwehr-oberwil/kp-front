// The coverage provider of the unit suite: V8's own (vitest.config.ts · test.coverage), with two
// differences in the main process. The workers count and report as Vitest has them do.
//
// 1. It adds the reports up 50 at a time. There is one per test file, and Vitest adds each to the
//    sum of all before it, which goes through the whole sum again every time: 42 s after the last
//    test for about 900 reports, 2 s in batches (25.12.2026).
// 2. A shard measures only the files its tests loaded, and prints no percentage: the floor is for
//    the whole suite. `just ci-unit-merge` adds the shards up, and once the files no test loads –
//    never forget those: they are what keeps an untested surface visible as a gap, and without them
//    the percentages would go UP. It also refuses a merge that is not the whole suite.
import { createRequire } from 'node:module'
import v8 from '@vitest/coverage-v8'
import type { V8CoverageProvider } from '@vitest/coverage-v8/dist/provider.js'
import type { CoverageProviderModule, ReportContext } from 'vitest/node'

type CoverageMap = ReturnType<V8CoverageProvider['createCoverageMap']>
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

      override generateCoverage({ allTestsRun }: ReportContext) {
        return super.generateCoverage({ allTestsRun: allTestsRun && !this.ctx.config.shard })
      }

      override async reportCoverage(map: unknown, context: ReportContext) {
        if (this.ctx.config.shard) return this.cleanAfterRun()
        return super.reportCoverage(map, context)
      }

      override async mergeReports(shards: CoverageMap[]) {
        const ran = (this.ctx.state.blobs?.files ?? []).map(({ filepath }) => filepath).sort()
        const suite = (await this.ctx.globTestSpecifications()).map(({ moduleId }) => moduleId).sort()
        if (ran.join() !== suite.join()) {
          throw new Error(`.vitest-reports/ is not one run of the whole suite: ${ran.length} test files (${new Set(ran).size} different), the suite has ${suite.length}. Is a shard missing, or one left from another split?`)
        }
        const all = this.createCoverageMap()
        for (const shard of shards) all.merge(shard)
        // Vitest gives every module the shards knew of an empty text here, also one that a loaded file
        // only names (mocked, or a lazy import): without this, such a file counts as «nothing to cover»
        for (const { vite } of this.ctx.projects) for (const { moduleGraph } of Object.values(vite.environments)) moduleGraph.invalidateAll()
        // a private method upstream: the same step a run without shards takes at its end
        const { getCoverageMapForUncoveredFiles: untested } = this as unknown as { getCoverageMapForUncoveredFiles(tested: string[]): Promise<CoverageMap> }
        all.merge(await untested.call(this, all.files()))
        await this.generateReports(all, true)
      }
    }
    return new UnitCoverage()
  },
} satisfies CoverageProviderModule
