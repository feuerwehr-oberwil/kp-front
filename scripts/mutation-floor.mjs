#!/usr/bin/env node
// The mutation floor per module (.github/workflows/mutation.yml, after the Stryker run):
// `node scripts/mutation-floor.mjs [mutation.json] [floor.json]` prints the per-module table as
// Markdown for the job summary and exits 1 when a module scores under its floor in
// scripts/mutation-floor.json. The floor only goes up (docs/testing/ci.md · «Mutation testing»).
// The score is Stryker's own: killed + timeout over every mutant that could have been detected
// (ignored mutants and runtime/compile errors are outside it).
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const tally = (mutants) => {
  const n = (...statuses) => mutants.filter((m) => statuses.includes(m.status)).length
  const row = { killed: n('Killed'), timeout: n('Timeout'), survived: n('Survived'), noCoverage: n('NoCoverage'), errors: n('RuntimeError', 'CompileError') }
  const valid = row.killed + row.timeout + row.survived + row.noCoverage
  return { ...row, score: valid ? (100 * (row.killed + row.timeout)) / valid : NaN }
}

/**
 * Each module of a Stryker JSON report with its score and floor, lowest score first, and the
 * floors that do not hold: a module under its floor, or a floored module the report has no score
 * for (left the scope, renamed, or only errors). A module without a floor has none yet.
 */
export function checkFloors(report, floors) {
  const modules = Object.entries(report.files)
    .map(([file, { mutants }]) => ({ file, floor: floors[file], ...tally(mutants) }))
    .sort((a, b) => a.score - b.score)
  const score = new Map(modules.map((m) => [m.file, m.score]))
  const below = Object.entries(floors)
    .filter(([file, floor]) => !(score.get(file) >= floor))
    .map(([file, floor]) => ({ file, floor, score: score.get(file) ?? NaN }))
  return { modules, total: tally(Object.values(report.files).flatMap((f) => f.mutants)), below }
}

const pct = (v) => (v === undefined || Number.isNaN(v) ? '–' : `${v.toFixed(2)} %`)
const line = (name, t) => `| ${name} | ${pct(t.score)} | ${t.floor === undefined ? '–' : `${t.floor} %`} | ${t.killed} | ${t.timeout} | ${t.survived} | ${t.noCoverage} | ${t.errors} |`

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [report = 'reports/mutation/mutation.json', floorFile = 'scripts/mutation-floor.json'] = process.argv.slice(2)
  const { modules, total, below } = checkFloors(JSON.parse(readFileSync(report, 'utf8')), JSON.parse(readFileSync(floorFile, 'utf8')).floor)
  console.log([
    '### Mutation testing (Stryker)',
    '',
    `Score **${pct(total.score)}** – lowest module first. ${below.length ? `**Under its floor or not measured: ${below.map((m) => `\`${m.file}\``).join(', ')}.**` : 'Every module holds its floor.'}`,
    '',
    '| Module | Score | Floor | Killed | Timeout | Survived | No coverage | Errors |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...modules.map((m) => line(`\`${m.file}\``, m)),
    line('**all**', { ...total, floor: undefined }),
  ].join('\n'))
  if (below.length) process.exit(1)
}
