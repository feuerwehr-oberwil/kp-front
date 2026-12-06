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

it('group and vehicle time values align to the end of their Rapport fields', () => {
  document.body.innerHTML = '<label class="rz-row"><span class="rz-name"></span><span class="timefield"><button class="timefield-trigger dt"></button></span></label>'
  expect(getComputedStyle(document.querySelector('button')!).textAlign).toBe('end')
})
