import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import coverage from './unit-coverage.ts'
import { unitWorkers } from './unit-pool.ts'

// Real runs of the unit suite's own config (vitest.config.ts), on small files in fixtures/.
const dir = mkdtempSync(join(tmpdir(), 'unit-pool-'))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })
const json = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))

/** `vitest run` on one of the fixture folders: exit code and output. */
async function vitest(fixtures, ...args) {
  const child = spawn('node_modules/.bin/vitest', ['run', '--config', `scripts/fixtures/${fixtures}/vitest.config.ts`, ...args])
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk })
  const code = await new Promise((done) => { child.on('close', done) })
  return { code, output }
}

describe.concurrent('a warm worker', () => {
  /** Per test file: its state, its failures and the process it ran in. */
  async function files(name, ...args) {
    await vitest('unit-worker', '--reporter=json', `--outputFile=${join(dir, name)}`, ...args)
    return json(name).testResults.map(({ name: path, status, assertionResults }) => ({
      file: `${path.split('/').pop().replace('.fixture.ts', '')} ${status}`,
      pid: assertionResults.find(({ meta }) => meta.pid)?.meta.pid,
      failures: assertionResults.flatMap(({ failureMessages }) => failureMessages),
    })).sort((a, b) => a.file.localeCompare(b.file))
  }

  // what a file looks for, and what it leaves behind: fixtures/unit-worker/dirt.ts
  it('gives each file a clean start in the process of the one before it', async () => {
    const [dom1, dom2, node1, node2] = await files('clean', '--maxWorkers=1', '--exclude=**/hung.fixture.ts')
    expect([dom1, dom2, node1, node2].flatMap(({ failures }) => failures)).toEqual([])
    // a hook that throws fails the file, not one of its tests
    expect([dom1, dom2, node1, node2].map(({ file }) => file)).toEqual(['dom1 passed', 'dom2 passed', 'node1 passed', 'node2 passed'])
    expect(dom1.pid).toBe(dom2.pid)
    expect(node1.pid).toBe(node2.pid)
  }, 60_000)

  it('takes no further file after a failure', async () => {
    const [dom1, dom2, hung] = await files('hung', '--maxWorkers=2', 'dom', 'hung')
    expect([dom1.file, dom2.file, hung.file]).toEqual(['dom1 passed', 'dom2 passed', 'hung failed'])
    expect([dom1.pid, dom2.pid]).not.toContain(hung.pid)
  }, 60_000)
})

it.each([
  ['CI', { cpus: 4, freeGb: 14, load: 1 }, 4],
  ['a quiet workstation', { cpus: 16, freeGb: 20, load: 3 }, 12],
  ['one with other work', { cpus: 16, freeGb: 20, load: 8.4 }, 7],
  ['a busy one', { cpus: 16, freeGb: 20, load: 40 }, 4],
  ['one short of memory', { cpus: 16, freeGb: 7.5, load: 3 }, 3],
  ['half of a quiet one', { cpus: 32, freeGb: 20, load: 3, share: 16 }, 12],
  ['half of one with other work', { cpus: 32, freeGb: 20, load: 21, share: 16 }, 11],
])('workers on %s', (_, { cpus, freeGb, load, share }, workers) => { expect(unitWorkers(cpus, freeGb, load, share)).toBe(workers) })

describe.concurrent('coverage', () => {
  const covered = (name, ...args) => vitest('unit-coverage', '--coverage', `--coverage.reportsDirectory=${join(dir, name)}`, '--maxWorkers=2', ...args)
  const shard = (i) => covered(`shard${i}`, `--shard=${i}/2`, '--reporter=blob', `--outputFile=${join(dir, 'reports', `blob-${i}.json`)}`)
  let whole, shards, merged, gap

  beforeAll(async () => {
    [whole, ...shards] = await Promise.all([covered('whole'), shard(1), shard(2)])
    mkdirSync(join(dir, 'half'))
    copyFileSync(join(dir, 'reports', 'blob-1.json'), join(dir, 'half', 'blob-1.json'));
    [merged, gap] = await Promise.all([covered('merged', `--mergeReports=${join(dir, 'reports')}`), covered('gap', `--mergeReports=${join(dir, 'half')}`)])
  }, 60_000)

  it('of the shards adds up to the coverage of one run, with the file no test loads', () => {
    expect(json('whole/coverage-summary.json').total.functions).toMatchObject({ total: 3, covered: 2 })
    expect(json('merged/coverage-summary.json')).toEqual(json('whole/coverage-summary.json'))
  })

  it('fails below the floor for the whole suite, not for a shard', () => {
    const below = 'does not meet global threshold'
    expect(shards.map(({ code }) => code)).toEqual([0, 0])
    expect([whole.code, merged.code]).toEqual([1, 1])
    expect([whole.output, merged.output]).toEqual([expect.stringContaining(below), expect.stringContaining(below)])
  })

  it('is refused when a shard is missing', () => {
    expect(gap.code).toBe(1)
    expect(gap.output).toContain('not one run of the whole suite')
  })

  it('adds the reports up in batches, not one by one', async () => {
    const provider = await coverage.getProvider()
    // the reports of 120 test files that all ran the same function once, as Vitest leaves them
    const report = { result: [{ url: 'file:///a.ts', startOffset: 7, functions: [{ functionName: 'a', isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: 9, count: 1 }] }] }] }
    const file = join(dir, 'one-report.json')
    writeFileSync(file, JSON.stringify(report))
    Object.assign(provider, {
      ctx: { getProjectByName: () => 'unit' }, options: { processingConcurrency: 8 }, pendingPromises: [],
      coverageFiles: new Map([['unit', { ssr: Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`${i}.test.ts`, file])) }]]),
    })
    const sums = []
    let finished
    await provider.readCoverageFiles({
      onDebug: { enabled: false },
      onFileRead: ({ result: [{ startOffset, functions }] }) => { sums.push([startOffset, functions[0].ranges[0].count]) },
      onFinished: async () => { finished = sums.length },
    })
    expect(sums).toEqual([[7, 50], [7, 50], [7, 20]])
    expect(finished).toBe(3) // the last batch is in before Vitest converts the sum
  })
})
