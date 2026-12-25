#!/usr/bin/env node
// No shipped script may hold a regex lookbehind: Safari reads `(?<=…)` and `(?<!…)` from 16.4, and
// the app's floor is 15.4 (vite.config.ts · build.target). The bundler does not refuse one, it
// turns the literal into `RegExp("…")`, which then throws on the iPad when the line runs. Node
// knows lookbehind, so no unit test goes red; this reads the built files, libraries included.
//
// Run after `pnpm build` (CI does): `node scripts/check-browser-syntax.mjs [distDir]`.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const LOOKBEHIND = /\(\?<[=!]/g

/** Every lookbehind in the scripts and pages under `dist`: `file: …the code around it…`. */
export function lookbehinds(dist) {
  return readdirSync(dist, { recursive: true }).map(String).filter((f) => /\.(?:m?js|html)$/.test(f)).sort().flatMap((f) => {
    const code = readFileSync(join(dist, f), 'utf-8')
    return [...code.matchAll(LOOKBEHIND)].map((m) => `${f}: …${code.slice(Math.max(0, m.index - 60), m.index + 40)}…`)
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const found = lookbehinds(process.argv[2] ?? 'dist')
  if (found.length) {
    console.error(`Regex lookbehind in the build – it throws on Safari/iPadOS before 16.4:\n  ${found.join('\n  ')}`)
    process.exit(1)
  }
  console.log('browser syntax: no regex lookbehind in the build')
}
