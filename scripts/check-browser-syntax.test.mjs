import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { lookbehinds } from './check-browser-syntax.mjs'

it('names each lookbehind in a built script, as a literal or as a string, and passes lookahead and named groups', () => {
  const dist = mkdtempSync(join(tmpdir(), 'kp-syntax-'))
  mkdirSync(join(dist, 'assets'))
  writeFileSync(join(dist, 'assets', 'a.js'), 'x.split(RegExp(`\\\\n|(?<=[.;!?])\\\\s+`))')
  writeFileSync(join(dist, 'sw.mjs'), 'x.replace(/(?<!a)b/g, "")')
  writeFileSync(join(dist, 'ok.js'), 'x.match(/(?<year>\\d+)(?=a)(?!b)/)')
  expect(lookbehinds(dist).map((l) => l.split(':')[0])).toEqual(['assets/a.js', 'sw.mjs'])
})
