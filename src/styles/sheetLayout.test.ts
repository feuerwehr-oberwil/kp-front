// @vitest-environment jsdom
import { beforeAll, expect, it } from 'vitest'
import { addStyles, appStylesheets } from '../test/dom.test-utils'

beforeAll(() => { addStyles(...appStylesheets()) })

it('settings groups share the sheet inset without a card border', () => {
  document.body.innerHTML = '<div class="set-sheet"><section class="set-group"><div class="set-card"><div class="set-row"></div><div class="set-row"></div></div><div class="list-card"></div></section></div>'
  const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
  expect(style('.set-card').borderTopWidth).not.toBe('1px')
  expect(style('.list-card').boxShadow).toBe('none')
  expect(style('.set-row').paddingRight).toBe('4px')
})

it('elapsed time ends at the menu action gap and the exercise badge takes the trailing edge', () => {
  document.body.innerHTML = '<button class="ip-menu-row"><span class="ip-menu-when"></span><span class="ip-menu-rowmain"><span class="ip-menu-titleline"><span class="ip-menu-title"></span><span class="ip-badge ip-badge-exercise"></span></span></span></button><button class="ip-menu-act"></button>'
  const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
  expect(style('.ip-menu-row').gap).toBe(style('.ip-menu-act').gap)
  expect(style('.ip-menu-when').textAlign).toBe('end')
  expect(style('.ip-badge').marginInlineStart).toBe('auto')
})

it('aligns the Gerettete stepper including its clear button to the row end', () => {
  document.body.innerHTML = '<div class="rz-count"><span>Personen</span><span class="step"><button class="step-clear"></button></span></div>'
  expect(getComputedStyle(document.querySelector('.rz-count .step')!).justifySelf).toBe('end')
  // the ✕ is a framed key like «−» / «+», its frame on the row end (owner, 06.12.2026)
  const clear = getComputedStyle(document.querySelector('.rz-count .step-clear')!)
  expect(clear.borderTopStyle).toBe('solid')
  expect(clear.borderTopWidth).toBe('1px')
  expect(clear.marginRight).toMatch(/^0(px)?$/)
})

it('puts «Keine» under the Gerettete steppers at the row end, without the key-column inset', () => {
  document.body.innerHTML = '<div class="rz-none rz-none-trail"><button class="ip-btn">Keine</button></div>'
  const trail = getComputedStyle(document.querySelector('.rz-none-trail')!)
  expect(trail.justifyContent).toBe('flex-end')
  expect(trail.paddingLeft).toMatch(/^0(px)?$/)
})
