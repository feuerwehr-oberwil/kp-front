// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { addStyles, appStylesheets } from '../test/dom.test-utils'
import { CtxShell } from '../components/SheetGrip'
import { spotBeside, surfaceSettled, useBoardSettled } from './besideObject'

const box = (left: number, top: number, w = 100, h = 100) => ({ left, top, right: left + w, bottom: top + h })
const free = { left: 100, top: 88, right: 3330, bottom: 1340 }
const size = { w: 360, h: 600 }

test('right of the object while that fits, else left, and clear of the message strip', () => {
  expect(spotBeside({ object: box(1500, 400), size, free })).toEqual({ left: 1616, top: 410 })
  expect(spotBeside({ object: box(3150, 1200), size, free })).toEqual({ left: 2774, top: 740 })
  expect(spotBeside({ object: box(1500, 90), size, free, blocked: [box(1000, 92, 1000, 70)] })).toEqual({ left: 1616, top: 172 })
  // a Form as wide as the screen has no free side
  expect(spotBeside({ object: box(300, 300, 2800, 400), size, free })).toBeNull()
})

// ── the editor on screen: jsdom has no layout, so the marker says where it is ──
let at = box(1500, 400)
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
  vi.stubGlobal('innerWidth', 3440); vi.stubGlobal('innerHeight', 1440)
  at = box(1500, 400)
  const marker = document.createElement('div')
  marker.className = 'marker sel'
  marker.getBoundingClientRect = () => ({ ...at, width: 100, height: 100 }) as DOMRect
  document.body.append(marker)
  const near = (el: HTMLElement, p: string) => ('near' in el.dataset ? parseFloat(el.style.getPropertyValue(p)) : NaN)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(360)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return near(this, '--near-x') || 2978 })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return near(this, '--near-y') || 88 })
})
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

test('it stands still while the surface moves, and gives way once that rests with the object under it', () => {
  const el = render(<CtxShell beside onClose={() => {}}><p>Lüfter</p></CtxShell>).container.querySelector<HTMLElement>('.ctx')!
  const x = () => el.style.getPropertyValue('--near-x')
  const settle = () => { surfaceSettled(); act(() => { vi.advanceTimersByTime(50) }) }
  expect(x()).toBe('1616px')
  at = box(1700, 400); act(() => { vi.advanceTimersByTime(5000) })
  expect(x()).toBe('1616px')
  settle()
  expect(x()).toBe('1816px')
  at = box(1200, 400); settle() // not covered: it stays
  expect(x()).toBe('1816px')
  // a plan's wheel rests when no step follows, but never under a finger
  const down = new Map([[1, {}]])
  const board = renderHook(({ s }) => useBoardSettled({ current: down }, s, { x: 0, y: 0 }), { initialProps: { s: 1 } })
  at = box(1900, 400); board.rerender({ s: 2 }); act(() => { vi.advanceTimersByTime(400) })
  expect(x()).toBe('1816px')
  down.clear(); board.rerender({ s: 3 }); act(() => { vi.advanceTimersByTime(400) })
  expect(x()).toBe('2016px')
  // the pane itself changed (the split view's edge): back to its object
  at = box(1200, 400); act(() => { surfaceSettled(true); vi.advanceTimersByTime(50) })
  expect(x()).toBe('1316px')
})

test('of an object drawn on two storeys, the copy on screen counts', () => {
  const above = document.createElement('div')
  above.className = 'marker sel'
  above.getBoundingClientRect = () => ({ ...box(1500, -900), width: 100, height: 100 }) as DOMRect
  document.body.prepend(above)
  const el = render(<CtxShell beside onClose={() => {}}><p>Lüfter</p></CtxShell>).container.querySelector<HTMLElement>('.ctx')!
  expect(el.style.getPropertyValue('--near-x')).toBe('1616px')
})

test('the next editor still hears a narrowed window after the last one closed', () => {
  const shell = (label: string) => render(<CtxShell beside onClose={() => {}}><p>{label}</p></CtxShell>)
  const note = shell('Notiz')
  const el = shell('Lüfter').container.querySelector<HTMLElement>('.ctx')!
  note.unmount()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
  act(() => { window.dispatchEvent(new Event('resize')); vi.advanceTimersByTime(50) })
  expect(el.dataset.near).toBeUndefined()
})

test('the soft keyboard lifts its foot without a window resize, and the field in hand is left alone', () => {
  const keys = Object.assign(new EventTarget(), { overlaysContent: true, boundingRect: { height: 0 } })
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { virtualKeyboard: keys }))
  const el = render(<CtxShell beside onClose={() => {}}><input defaultValue="Lüfter Nord" /></CtxShell>).container.querySelector<HTMLElement>('.ctx')!
  const field = el.querySelector('input')!
  field.focus(); field.setSelectionRange(3, 3)
  keys.boundingRect.height = 420
  act(() => { keys.dispatchEvent(new Event('geometrychange')); vi.advanceTimersByTime(50) })
  expect(el.style.getPropertyValue('--kb-inset')).toBe('420px')
  expect([document.activeElement, field.value, field.selectionStart]).toEqual([field, 'Lüfter Nord', 3])
  // jsdom applies no @media: the rule that reads it
  const sheets = addStyles(...appStylesheets())
  const near = sheets.flatMap((s) => [...s.cssRules]).flatMap((r) => (r instanceof CSSMediaRule ? [...r.cssRules] : []))
    .find((r): r is CSSStyleRule => r instanceof CSSStyleRule && r.selectorText === ':root .ctx[data-near]')
  for (const s of sheets) s.ownerNode?.remove()
  expect(near?.style.top).toMatch(/--near-foot.*--near-h/s)
  expect(near?.style.getPropertyValue('--near-foot')).toContain('--kb-inset')
})

test('beside a page it stays on its own side of the edge', () => {
  document.documentElement.dataset.splitMap = ''
  at = box(1100, 400) // near the edge at 1040: no room on its left …
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockReturnValue(1200) // … and the lane ends at 1560
  const { container } = render(<CtxShell beside onClose={() => {}}><p>Lüfter</p></CtxShell>, { container: Object.assign(document.body.appendChild(document.createElement('div')), {
    className: 'map-pane', getBoundingClientRect: () => ({ left: 1040, top: 0, right: 3440, bottom: 1440 }) as DOMRect }) })
  expect(container.querySelector<HTMLElement>('.ctx')!.dataset.near).toBeUndefined()
  delete document.documentElement.dataset.splitMap
})
