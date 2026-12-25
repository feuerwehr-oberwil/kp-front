import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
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
  ['one with other work', { cpus: 16, freeGb: 20, load: 16.4 }, 7],
  ['a busy one', { cpus: 16, freeGb: 20, load: 40 }, 4],
  ['one short of memory', { cpus: 16, freeGb: 7.5, load: 3 }, 3],
])('workers on %s', (_, { cpus, freeGb, load }, workers) => { expect(unitWorkers(cpus, freeGb, load)).toBe(workers) })
