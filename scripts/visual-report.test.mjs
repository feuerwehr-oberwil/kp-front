import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'

let dir
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'visual-report-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

/** One state per result, through the script as CI calls it: a report per stack, `null` = never written. */
const verdict = (...stacks) => {
  let n = 0
  const reports = stacks.map((results, s) => {
    const path = join(dir, `report-${s}.json`)
    const specs = results?.map((r) => ({ title: `state-${n++}`, tests: [{ projectName: 'visual', results: [{ attachments: [], errors: [], ...r }] }] }))
    if (specs) writeFileSync(path, JSON.stringify({ suites: [{ specs }] }))
    else rmSync(path, { force: true })
    return path
  })
  const run = spawnSync(process.execPath, ['scripts/visual-report.mjs', ...reports, dir], { encoding: 'utf8' })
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

it('puts the states of every stack into one table', () => {
  const picture = join(dir, 'shot.png')
  writeFileSync(picture, Buffer.alloc(32))
  const { code, table } = verdict([{ status: 'passed' }], [{ status: 'failed', attachments: [{ name: 'state-1-actual.png', path: picture }], errors: [{ message: 'Expected an image 10px by 10px, received 10px by 12px.' }] }])
  expect(code).toBe(0)
  expect(table).toMatch(/state-0` \| ✅ same[^]*state-1` \| ❌ changed size/)
  expect(existsSync(join(dir, 'actual', 'state-1.png'))).toBe(true)
})

it('fails when a stack or a state was not shot', () => {
  const same = { status: 'passed' }
  expect(verdict([same], [same]).code).toBe(0)
  const { code, table } = verdict([same], null)
  expect(code).toBe(4)
  expect(table).toContain('No Playwright report from every stack')
  expect(verdict(null, null).code).toBe(4)

  const path = join(dir, 'broken-off.json')
  writeFileSync(path, JSON.stringify({ suites: [{ specs: [{ title: 'lage-phone', tests: [{ projectName: 'visual', results: [] }] }] }] }))
  const run = spawnSync(process.execPath, ['scripts/visual-report.mjs', path, dir], { encoding: 'utf8' })
  expect([run.status, run.stdout]).toEqual([4, expect.stringContaining('`lage-phone` | 💥 not shot')])

  writeFileSync(path, '{"suites": [')
  expect(spawnSync(process.execPath, ['scripts/visual-report.mjs', path, dir]).status).not.toBe(0)
})

it('fails for a state that broke before its picture, not for one that is only new', () => {
  const { code, table } = verdict([{ status: 'passed' }, { status: 'timedOut', errors: [{ message: 'Test timeout of 30000ms exceeded.' }] }])
  expect(code).toBe(4)
  expect(table).toContain('`state-1` | 💥 broke before the shot: Test timeout of 30000ms exceeded.')
  expect(verdict([{ status: 'failed', errors: [{ message: "A snapshot doesn't exist at state-0.png, writing actual." }] }]).code).toBe(0)
})

it('says so when one of the stacks shot nothing, and still counts an error of the other', () => {
  const { code, table } = verdict(null, [{ status: 'failed', attachments: [{ name: 'client-errors.json' }], errors: [{ message: 'boom' }] }])
  expect(code).toBe(3)
  expect(table).toContain('No Playwright report from every stack')
})
