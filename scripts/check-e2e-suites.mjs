#!/usr/bin/env node
// CI's browser suites (e2e/suites.ts) must cover every ordinary Playwright case exactly once,
// newly added specs/projects included, and ci.yml must give each suite exactly one stack.
// Discovery only: no browser, database or application is started.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { SUITES } from '../e2e/suites.ts'

const run = promisify(execFile)
const dedicated = new Set(['perf', 'journeys', 'visual'])
/** The ordinary cases Playwright lists, with E2E_SUITE set to `suite` if there is one. */
async function discover(suite) {
  const env = { ...process.env }
  delete env.E2E_SUITE
  if (suite) env.E2E_SUITE = suite
  const { stdout } = await run('pnpm', ['exec', 'playwright', 'test', '--list', '--reporter=json'], {
    env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024,
  })
  const cases = []
  function visit(group) {
    for (const spec of group.specs ?? []) {
      for (const test of spec.tests) {
        if (!dedicated.has(test.projectName)) cases.push(JSON.stringify([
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
// First alone: it compiles every spec into Playwright's cache. Seventeen at once on an empty cache read
// each other's half-written source maps, and one test was found on two lines (25.12.2026).
const expected = await discover()
const perSuite = await Promise.all(names.map((name) => discover(name)))

assert(expected.length > 0, 'No ordinary browser tests discovered')
perSuite.forEach((cases, i) => {
  assert(cases.length > 0, `Empty browser suite: ${names[i]}`)
  console.log(`${names[i]}: ${cases.length} discovered cases`)
})
const actual = perSuite.flat()
assert.equal(new Set(actual).size, actual.length, 'A browser case appears in multiple suites')
assert.deepEqual(actual.sort(), expected.sort(), 'The CI suites omit or invent browser cases')

// the workflow's side: `stacks: <suite> [<suite> …]` per matrix entry of `e2e`
const workflow = readFileSync('.github/workflows/ci.yml', 'utf8')
const jobs = new Map(workflow.slice(workflow.indexOf('\njobs:\n')).split(/^(?= {2}[\w-]+:$)/m).slice(1).map((text) => [text.match(/[\w-]+/)[0], text]))
const job = (id) => jobs.get(id) ?? ''
const booted = [...job('e2e').matchAll(/^\s+- stacks: (.+)$/gm)].flatMap(([, list]) => list.trim().split(/\s+/))
assert.deepEqual(booted.sort(), names.sort(), 'ci.yml · e2e must name every suite of e2e/suites.ts exactly once')
console.log(`All ${expected.length} ordinary browser cases are assigned exactly once, and ci.yml runs every suite`)
