#!/usr/bin/env node
// Bundle budget (08.10.2026): the chunks that decide how fast the app starts — and how much a
// tablet re-downloads after every deploy — may not grow unnoticed.
//
// Gzipped size of each entry below against scripts/bundle-baseline.json; fails when one grew by
// more than its budget (default 5 %). An entry that measures nothing fails too, and so does a
// one-file entry that matches twice: the naming changed and this check has to follow it, not pass
// by measuring nothing.
//
//   entry      the script index.html loads — on every route, before anything paints
//   App        the incident workspace (lazy, but it IS the app on an Einsatz)
//   maplibre   its own chunk on purpose (vite.config.ts · codeSplitting); a stray import that
//              pulled it back into the entry shows here and in the entry
//   maplibreWorker  MapLibre 6's tile worker, its own precached asset (lib/maplibreWorker)
//   pdfWorker  pdf.js' worker, the biggest file in the build
//   css        the stylesheet index.html loads
//   preload    the SUM of every chunk index.html modulepreloads (appConfig with the German copy,
//              the shared vendor chunks): loaded on every start beside the entry. One sum, not one
//              entry per chunk – the bundler re-cuts and renames these small shared chunks freely
//   precache   the SUM of every file the service worker precaches (sw.js · precacheAndRoute):
//              what a fresh install downloads (an update re-fetches only the files that changed)
//
// Run after `pnpm build` (CI does): `node scripts/check-bundle-size.mjs [distDir]`.
// `--update` writes today's sizes as the new baseline — for a growth the change deliberately
// buys, in its own commit with the reason, like a perf baseline (`just perf-accept`). An entry
// that SHRANK passes; lowering the baseline then is welcome, not required.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'

/**
 * Measures a build: `{ sizes, failures }`, sizes keyed by entry name with the files (relative to
 * `dist`) and their summed raw and gzip bytes. `failures` names each entry that matched no file,
 * or more than one where it watches one file.
 */
export function measure(dist) {
  const assets = readdirSync(join(dist, 'assets'))
  const html = readFileSync(join(dist, 'index.html'), 'utf-8')
  const fromHtml = (re) => [...html.matchAll(re)].map((m) => m[1].replace(/^\//, ''))
  const byPrefix = (prefix, ext) => assets
    .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(ext) && !f.slice(prefix.length + 1, -ext.length).includes('.'))
    .map((f) => `assets/${f}`)
  const sw = existsSync(join(dist, 'sw.js')) ? readFileSync(join(dist, 'sw.js'), 'utf-8') : ''

  // `one`: exactly one file; `sum`: one or more files, summed.
  const ENTRIES = {
    entry: { one: () => fromHtml(/<script[^>]+src="(\/?assets\/[^"]+\.js)"/g) },
    App: { one: () => byPrefix('App', '.js') },
    // MapLibre 6 also emits its tile worker as `maplibre-gl-worker-<hash>.js` (lib/maplibreWorker),
    // which the bare prefix would match too: the library chunk is the one that is not the worker.
    maplibre: { one: () => byPrefix('maplibre', '.js').filter((f) => !f.startsWith('assets/maplibre-gl-worker-')) },
    maplibreWorker: { one: () => byPrefix('maplibre-gl-worker', '.js') },
    pdfWorker: { one: () => byPrefix('pdfWorkerEntry', '.js') },
    css: { one: () => fromHtml(/<link[^>]+rel="stylesheet"[^>]+href="(\/?assets\/[^"]+\.css)"/g) },
    preload: { sum: () => fromHtml(/<link[^>]+rel="modulepreload"[^>]+href="(\/?assets\/[^"]+\.js)"/g) },
    precache: { sum: () => [...sw.matchAll(/\burl:"([^"]+)"/g)].map((m) => m[1]) },
  }

  const failures = []
  const sizes = {}
  for (const [name, { one, sum }] of Object.entries(ENTRIES)) {
    const files = (one ?? sum)()
    if (one ? files.length !== 1 : files.length === 0) {
      failures.push(`${name}: expected ${one ? 'exactly one file' : 'at least one file'}, found ${files.length} (${files.join(', ') || 'none'}) — the naming changed; update ENTRIES in this script`)
      continue
    }
    const bytes = files.map((f) => readFileSync(join(dist, f)))
    sizes[name] = {
      files,
      raw: bytes.reduce((n, b) => n + b.length, 0),
      gzip: bytes.reduce((n, b) => n + gzipSync(b).length, 0),
    }
  }
  return { sizes, failures }
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`
const shown = (s) => (s.files.length === 1 ? s.files[0] : `${s.files.length} files`)

function main(argv) {
  const update = argv.includes('--update')
  const dist = resolve(argv.find((a) => !a.startsWith('--')) ?? 'dist')
  const BASELINE = resolve(import.meta.dirname, 'bundle-baseline.json')

  if (!existsSync(join(dist, 'index.html'))) {
    console.error(`check-bundle-size: no build at ${dist} — run \`pnpm build\` first`)
    process.exit(1)
  }
  const { sizes, failures } = measure(dist)
  const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf-8')) : { budgetPercent: 5, chunks: {} }

  if (update) {
    if (failures.length) { failures.forEach((f) => console.error(`✗ ${f}`)); process.exit(1) }
    const chunks = Object.fromEntries(Object.entries(sizes).map(([n, s]) => [n, { gzip: s.gzip, raw: s.raw, ...(baseline.chunks[n]?.budgetPercent ? { budgetPercent: baseline.chunks[n].budgetPercent } : {}) }]))
    writeFileSync(BASELINE, JSON.stringify({ ...baseline, chunks }, null, 2) + '\n')
    console.log('scripts/bundle-baseline.json updated:')
    for (const [n, s] of Object.entries(sizes)) console.log(`  ${n.padEnd(10)} ${kb(s.gzip).padStart(10)} gzip  (${kb(s.raw)} raw)`)
    process.exit(0)
  }

  console.log(`bundle sizes (gzip) against scripts/bundle-baseline.json, budget +${baseline.budgetPercent} % unless set per entry:`)
  for (const [name, s] of Object.entries(sizes)) {
    const base = baseline.chunks[name]
    if (!base) {
      failures.push(`${name}: not in scripts/bundle-baseline.json — add it with \`node scripts/check-bundle-size.mjs --update\``)
      continue
    }
    const budget = base.budgetPercent ?? baseline.budgetPercent
    const delta = ((s.gzip - base.gzip) / base.gzip) * 100
    const sign = delta >= 0 ? '+' : '−'
    console.log(`  ${name.padEnd(10)} ${kb(s.gzip).padStart(10)}  ${sign}${Math.abs(delta).toFixed(1).padStart(5)} %  (baseline ${kb(base.gzip)}, ${shown(s)})`)
    if (delta > budget) {
      failures.push(`${name} grew ${delta.toFixed(1)} % (${kb(base.gzip)} → ${kb(s.gzip)} gzip), budget ${budget} %. ` +
        'Find what came in (an import that pulled a library into this chunk?), or — if the change buys it on purpose — ' +
        '`pnpm build && node scripts/check-bundle-size.mjs --update` in its own commit, with the reason.')
    }
  }

  if (failures.length) {
    for (const f of failures) console.error(`✗ ${f}`)
    process.exit(1)
  }
  console.log('✓ within budget')
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2))
