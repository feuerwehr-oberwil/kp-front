// @vitest-environment jsdom
// The view bar's hairline stands before the first zoom button whatever stands before it: while the
// compass menu is open, Base UI puts a focus guard (a <span>) on each side of its trigger, and a
// rule that asked for «a button before it» dropped the line and the gap for as long as the menu
// stood (25.12.2026).
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('sets off the first zoom button, with the compass menu closed and open', () => {
  const css = readFileSync('src/styles/07-toolrail.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/^(\.view-bar .*\.vrail-zoom.*?)(::before)? \{ (margin-left|content)/gm)].map((m) => m[1])
  expect(rules).toHaveLength(2) // the gap and the line
  const zoom = '<button class="vrail-nbtn vrail-zoom" id="in"></button><button class="vrail-nbtn vrail-zoom" id="out"></button>'
  const compass = '<button class="vrail-nbtn vrail-views"></button>'
  for (const before of [compass, `<span></span>${compass}<span></span>`]) {
    document.body.innerHTML = `<div class="view-bar">${before}${zoom}</div>`
    for (const rule of rules) expect([...document.querySelectorAll(rule)].map((e) => e.id)).toEqual(['in'])
  }
})
