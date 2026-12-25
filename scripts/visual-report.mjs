#!/usr/bin/env node
// The screenshot regression tests' verdict, for people (docs/testing/visual-regression.md).
//
//   node scripts/visual-report.mjs <playwright-json-report> [<report> …] <out-dir>
//
// Reads Playwright's JSON report of the `visual` project (one per stack: CI shoots on two) and
//   - prints a Markdown table (one row per state: same / changed by N px / no baseline / broke) —
//     CI appends it to the job summary;
//   - copies every state's NEW picture to <out-dir>/actual/<state>.png, and the diff images to
//     <out-dir>/diff/<state>.png. `just visual-accept <run-id>` takes <out-dir>/actual from the
//     run's artifact into e2e/visual/baseline/ — the same layout visual-baselines.yml uploads;
//   - exits 3 when the app reported a client error in a state (e2e/guard.ts attaches it), 4 when a
//     state was not shot or a stack left no report, else 0: a changed picture is advisory, an error
//     in the app and a picture nobody took fail the check (ci.yml · visual).
//
// No dependencies: the report is JSON, and a PNG's size sits at a fixed offset of its header.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'

const reportPaths = process.argv.slice(2)
const outDir = reportPaths.pop()
if (!reportPaths.length || !outDir) {
  console.error('usage: node scripts/visual-report.mjs <playwright-json-report> [<report> …] <out-dir>')
  process.exit(2)
}

const lines = ['### Screenshots vs `e2e/visual/baseline/`', '']
const suitesOf = reportPaths.map((path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).suites ?? [] : []))
let incomplete = suitesOf.some((suites) => !suites.length)
if (incomplete) {
  lines.push('> [!WARNING]', '> No Playwright report from every stack: a run broke before any state was shot. See the job log.', '')
}
const suites = suitesOf.flat()

/** width × height of a PNG, from its IHDR chunk */
function pngArea(path) {
  const b = readFileSync(path)
  return b.readUInt32BE(16) * b.readUInt32BE(20)
}

function* tests(suite) {
  for (const spec of suite.specs ?? []) for (const t of spec.tests ?? []) yield { title: spec.title, test: t }
  for (const child of suite.suites ?? []) yield* tests(child)
}

const rows = []
for (const suite of suites) {
  for (const { title, test } of tests(suite)) {
    if (test.projectName !== 'visual') continue
    const result = test.results.at(-1)
    if (!result) { incomplete = true; rows.push({ title, verdict: '💥 not shot', ok: false }); continue }
    const attach = (suffix) => result.attachments.find((a) => a.path && a.name.endsWith(suffix))?.path
    const actual = attach('-actual.png')
    const diff = attach('-diff.png')
    if (actual) { mkdirSync(join(outDir, 'actual'), { recursive: true }); copyFileSync(actual, join(outDir, 'actual', `${title}.png`)) }
    if (diff) { mkdirSync(join(outDir, 'diff'), { recursive: true }); copyFileSync(diff, join(outDir, 'diff', `${title}.png`)) }
    const clientErrors = result.status !== 'passed' && result.attachments.some((a) => a.name === 'client-errors.json')
    const message = stripVTControlCharacters((result.errors ?? []).map((e) => e.message ?? '').join('\n'))
    let verdict
    if (result.status === 'skipped') verdict = '⏭️ skipped'
    else if (result.status === 'passed') verdict = '✅ same'
    else if (clientErrors) verdict = `💥 the app reported an error: ${(message.split('\n').find((l) => l.includes('First, on')) ?? 'see client-errors.json').replace(/^.*First, on/, 'on').replaceAll('|', '\\|').slice(0, 200)}`
    else if (/snapshot doesn't exist/i.test(message)) verdict = '🆕 no baseline yet'
    else {
      const px = message.match(/(\d+) pixels \(ratio/)
      if (px && actual) verdict = `❌ changed: ${px[1]} px (${(100 * Number(px[1]) / pngArea(actual)).toFixed(2)} %)`
      else if (/Expected an image \d+px by \d+px/.test(message)) verdict = '❌ changed size'
      else {
        verdict = `💥 broke before the shot: ${(message.split('\n').find((l) => l.trim()) ?? result.status).trim().slice(0, 120)}`
        if (!actual) incomplete = true
      }
    }
    rows.push({ title, verdict, ok: result.status === 'passed' || result.status === 'skipped', clientErrors })
  }
}

rows.sort((a, b) => (a.title < b.title ? -1 : 1))
lines.push('| State | Result |', '| --- | --- |', ...rows.map((r) => `| \`${r.title}\` | ${r.verdict} |`))
if (rows.some((r) => !r.ok)) {
  lines.push(
    '',
    'Expected, actual and diff pictures are in the run\'s **visual-results** artifact (`diff/` marks every changed pixel; ',
    'the Playwright report in it has a slider). **Unintended:** fix the change. **Intended:** `just visual-accept <run-id>` ',
    'and commit the new baselines on their own, saying why — never to turn this check green ',
    '([docs/testing/visual-regression.md](docs/testing/visual-regression.md)).',
  )
}
console.log(lines.join('\n'))
if (rows.some((r) => r.clientErrors)) process.exitCode = 3
else if (incomplete) process.exitCode = 4
