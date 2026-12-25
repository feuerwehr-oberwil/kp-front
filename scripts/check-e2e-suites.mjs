#!/usr/bin/env node
// CI's browser suites (e2e/suites.ts) must cover every ordinary Playwright case exactly once,
// newly added specs/projects included, and ci.yml must give each suite exactly one stack. The same
// for the performance journeys and their parts, except that every part opens with the calibration and the
// cold start. And no job of ci.yml may be skipped because another one failed, nor pass because a part of
// it never ran.
// Discovery only: no browser, database or application is started.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { JOURNEY_PARTS, SUITES } from '../e2e/suites.ts'

const run = promisify(execFile)
const dedicated = new Set(['perf', 'journeys', 'visual'])
/** The cases Playwright lists with `selection` (E2E_SUITE or PERF_PART) set: the ordinary ones, or
 *  those of one dedicated project. */
async function discover(selection = {}, project) {
  const env = { ...process.env }
  delete env.E2E_SUITE
  delete env.PERF_PART
  Object.assign(env, selection)
  const { stdout } = await run('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json'], {
    env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  })
  const cases = []
  function visit(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests) {
        if (project ? test.projectName === project : !dedicated.has(test.projectName)) cases.push(JSON.stringify([
          test.projectName, spec.file, spec.line, spec.column, spec.title,
        ]))
      }
    }
    for (const child of group.suites ?? []) visit(child)
  }
  visit(JSON.parse(stdout))
  return cases
}

const names = Object.keys(SUITES)
const parts = Object.keys(JOURNEY_PARTS)
// First alone: it compiles every spec into Playwright's cache. Seventeen at once on an empty cache read
// each other's half-written source maps, and one test was found on two lines (25.12.2026).
const expected = await discover()
const [journeys, perSuite, perPart] = await Promise.all([
  discover({}, 'journeys'),
  Promise.all(names.map((name) => discover({ E2E_SUITE: name }))),
  Promise.all(parts.map((name) => discover({ PERF_PART: name }, 'journeys'))),
])

assert(expected.length > 0, 'No ordinary browser tests discovered')
perSuite.forEach((cases, i) => {
  assert(cases.length > 0, `Empty browser suite: ${names[i]}`)
  console.log(`${names[i]}: ${cases.length} discovered cases`)
})
const actual = perSuite.flat()
assert.equal(new Set(actual).size, actual.length, 'A browser case appears in multiple suites')
assert.deepEqual(actual.sort(), expected.sort(), 'The CI suites omit or invent browser cases')

const isOpening = (name) => /calibration:|cold start:/.test(name)
const opening = journeys.filter(isOpening).sort()
assert.equal(opening.length, 2, 'The journeys need exactly one calibration and one cold start')
perPart.forEach((cases, i) => assert.deepEqual(cases.filter(isOpening).sort(), opening, `Journey part without the calibration or the cold start: ${parts[i]}`))
const walked = perPart.flat().filter((name) => !isOpening(name))
assert.deepEqual(walked.sort(), journeys.filter((name) => !isOpening(name)).sort(), 'The journey parts must hold every journey exactly once')

// the workflow's side: `stacks: <suite> [<suite> …]` per matrix entry of `e2e`, `part: [ … ]` of `perf-walk`
const workflow = readFileSync('.github/workflows/ci.yml', 'utf8')
const jobs = new Map(workflow.slice(workflow.indexOf('\njobs:\n')).split(/^(?= {2}[\w-]+:$)/m).slice(1).map((text) => [text.match(/[\w-]+/)[0], text]))
const job = (id) => jobs.get(id) ?? ''
const booted = [...job('e2e').matchAll(/^\s+- stacks: (.+)$/gm)].flatMap(([, list]) => list.trim().split(/\s+/))
assert.deepEqual(booted.sort(), names.sort(), 'ci.yml · e2e must name every suite of e2e/suites.ts exactly once')
const measured = job('perf-walk').match(/^\s+part: \[(.+)\]$/m)?.[1].split(',').map((name) => name.trim()) ?? []
assert.deepEqual(measured.sort(), parts.sort(), 'ci.yml · perf-walk must name every part of e2e/suites.ts exactly once')
// GitHub has reported a matrix as passed although one of its jobs never got a runner: each part leaves an
// output of its own, and the job that sums them up asks for every one (`frontend` and `perf` count the
// parts' files instead)
const parted = [['e2e', 'image', 'spa', [...job('e2e').matchAll(/^\s+- stacks: /gm)].length], ['backend-tests', 'backend', 'part', job('backend-tests').match(/^\s+part: \[(.+)\]$/m)?.[1].split(',').length]]
for (const [matrix, sum, name, count] of parted) {
  const wanted = Array.from({ length: count }, (_, i) => `${name}-${i}`)
  const given = [...job(matrix).matchAll(new RegExp(`^ {6}(${name}-\\d+): `, 'gm'))].map(([, output]) => output)
  const asked = [...job(sum).matchAll(new RegExp(`needs\\.${matrix}\\.outputs\\.(${name}-\\d+)`, 'g'))].map(([, output]) => output)
  assert.deepEqual([given, asked], [wanted, wanted], `ci.yml · ${matrix} has ${count} parts: each needs its output there, and ${sum} must ask for it`)
}
// GitHub skips a job when one it needs failed, and branch protection counts a skipped check as passed
const skippable = [...jobs].filter(([, text]) => /^ {4}needs:/m.test(text) && !/^ {4}if: (always\(\)|\$\{\{ !cancelled\(\) \}\})/m.test(text)).map(([id]) => id)
assert.deepEqual(skippable, [], 'ci.yml · a job with `needs` must run after a failure too: `if: always()` or `if: ${{ !cancelled() }}`')

console.log(`All ${expected.length} ordinary browser cases and ${journeys.length - 1} journeys are assigned exactly once, and ci.yml runs every suite and part`)
