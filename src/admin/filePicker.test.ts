// Every admin file input stays RENDERED: iOS Safari opens no file chooser for an input that is
// `display: none`, so `input.click()` from the button beside it is a silent no-op on the iPad the
// Kommandant fills /admin in with (UI sweep 29.11.2026). An input opened by a button wears
// 02-base · `.file-picker`, out of the tab order and the accessibility tree – the button is the
// control. (`.adm-file-hidden` / `.adm-brand-file` are the other rendered shape: clipped in place.)
import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

/** the opening tag of every `<input … type="file" …>` in the admin's modules */
const fileInputs = () => globSync('src/admin/**/*.tsx').filter(f => !f.endsWith('.test.tsx'))
  .flatMap(f => [...readFileSync(f, 'utf8').matchAll(/<input\b[^>]*?type="file"[^>]*>/gs)].map(m => ({ f, tag: m[0] })))

it('renders every admin file input: .file-picker (tabIndex -1, aria-hidden) or the clipped admin class', () => {
  const inputs = fileInputs()
  expect(inputs.length).toBeGreaterThanOrEqual(10)
  const bad = inputs.filter(({ tag }) => /display:\s*['"]none['"]|\shidden[\s=/>]/.test(tag)
    || !(/className="(adm-file-hidden|adm-brand-file)"/.test(tag)
      || (/className="file-picker"/.test(tag) && /tabIndex=\{-1\}/.test(tag) && /\saria-hidden[\s/>]/.test(tag))))
  expect(bad.map(({ f, tag }) => `${f}: ${tag.replace(/\s+/g, ' ').slice(0, 90)}`)).toEqual([])
})
