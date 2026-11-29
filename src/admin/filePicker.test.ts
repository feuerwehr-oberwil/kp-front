// Every admin file input stays RENDERED (02-base · `.file-picker`): iOS Safari opens no file
// chooser for an input that is `display: none`, so `input.click()` from the button beside it is a
// silent no-op on the iPad the Kommandant fills /admin in with (UI sweep 29.11.2026).
import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

/** the opening tag of every `<input … type="file" …>` in a module */
const fileInputs = (src: string) => [...src.matchAll(/<input\b[^>]*?type="file"[^>]*>/gs)].map(m => m[0])

it('hides no admin file input with display: none or `hidden`', () => {
  const files = globSync('src/admin/**/*.tsx').filter(f => !f.endsWith('.test.tsx'))
  const offenders = files.flatMap(f => fileInputs(readFileSync(f, 'utf8'))
    .filter(tag => /display:\s*'none'|\shidden[\s=/>]/.test(tag)).map(tag => `${f}: ${tag.slice(0, 80)}`))
  expect(files.some(f => fileInputs(readFileSync(f, 'utf8')).length)).toBe(true)
  expect(offenders).toEqual([])
})
