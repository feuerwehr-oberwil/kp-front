import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'visual-report-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** One state per result, through the script as CI calls it. */
const verdict = (results) => {
  const specs = results.map((r, i) => ({ title: `state-${i}`, tests: [{ projectName: 'visual', results: [{ attachments: [], errors: [], ...r }] }] }))
  writeFileSync(join(dir, 'report.json'), JSON.stringify({ suites: [{ specs }] }))
  const run = spawnSync(process.execPath, ['scripts/visual-report.mjs', join(dir, 'report.json'), dir], { encoding: 'utf8' })
  return { code: run.status, table: run.stdout }
}

it('keeps a changed picture advisory', () => {
  const { code, table } = verdict([{ status: 'passed' }, { status: 'failed', errors: [{ message: 'Expected an image 10px by 10px, received 10px by 12px.' }] }])
  expect(code).toBe(0)
  expect(table).toContain('changed size')
})

it('fails for an error the app reported, and names it', () => {
  const { code, table } = verdict([{
    status: 'failed',
    attachments: [{ name: 'client-errors.json' }],
    errors: [{ message: 'The app reported 1 client error(s) / render storm(s) during this test. First, on lage-phone via client-error: boom' }],
  }])
  expect(code).toBe(3)
  expect(table).toContain('the app reported an error: on lage-phone via client-error: boom')
})
