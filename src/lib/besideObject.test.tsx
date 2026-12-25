// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { CtxShell } from '../components/SheetGrip'
import { spotBeside } from './besideObject'

const free = { left: 100, top: 88, right: 3330, bottom: 1340 }
const size = { w: 360, h: 600 }
const box = (left: number, top: number, w = 100, h = 100) => ({ left, top, right: left + w, bottom: top + h })

test('it stands right of the object, its head level with it', () => {
  expect(spotBeside({ object: box(1500, 400), tap: null, size, free })).toEqual({ left: 1616, top: 410, beside: 'object' })
})

test('near the right edge it goes to the other side, near the foot it stands higher', () => {
  expect(spotBeside({ object: box(3150, 1200), tap: null, size, free })).toEqual({ left: 2774, top: 740, beside: 'object' })
})

test('it starts below a message strip it would cross', () => {
  const strip = { left: 1000, top: 88, right: 2000, bottom: 160 }
  expect(spotBeside({ object: box(1500, 90), tap: null, size, free, blocked: [strip] })?.top).toBe(170)
  expect(spotBeside({ object: box(2500, 90), tap: null, size, free, blocked: [strip] })?.top).toBe(100)
})

test('moving out of the way it takes the side that moves it least', () => {
  expect(spotBeside({ object: box(1700, 400), tap: null, size, free, from: 1500 })?.left).toBe(1324)
})

test('a long hose is edited at the tap, not past its far end; no room at all leaves it alone', () => {
  const hose = { left: 300, top: 300, right: 3000, bottom: 700 }
  expect(spotBeside({ object: hose, tap: { x: 1500, y: 500 }, size, free })).toEqual({ left: 1564, top: 460, beside: 'tap' })
  expect(spotBeside({ object: hose, tap: null, size, free: { ...free, right: 3100 } })).toBeNull()
})

// ── the editor on screen: jsdom has no layout, so the marker says where it is ──
let at = box(1500, 400)
const wide = (matches: boolean) => vi.stubGlobal('matchMedia', () => ({ matches, addEventListener: () => {}, removeEventListener: () => {} }))
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('innerWidth', 3440); vi.stubGlobal('innerHeight', 1440)
  at = box(1500, 400)
  const marker = document.createElement('div')
  marker.className = 'marker sel'
  marker.getBoundingClientRect = () => ({ ...at, width: 100, height: 100 }) as DOMRect
  document.body.append(marker)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(360)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return parseFloat(this.style.left) || 2978 })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) { return parseFloat(this.style.top) || 88 })
})
afterEach(() => { cleanup(); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const open = () => {
  const el = render(<CtxShell onClose={() => {}}><p>Lüfter</p></CtxShell>).container.querySelector<HTMLElement>('.ctx')!
  el.getBoundingClientRect = () => ({ ...box(parseFloat(el.style.left), parseFloat(el.style.top), 360, 600), width: 360, height: 600 }) as DOMRect
  return el
}
const rest = () => act(() => { vi.advanceTimersByTime(800) })

test('it stands still while the Karte moves, and gives way once the object rests under it', () => {
  wide(true)
  const el = open()
  expect(el.style.left).toBe('1616px')
  at = box(1200, 400); rest()
  expect(el.style.left).toBe('1616px')
  window.dispatchEvent(new Event('pointerdown'))
  at = box(1700, 400); rest()
  expect(el.style.left).toBe('1616px')
  window.dispatchEvent(new Event('pointerup')); rest()
  expect(el.style.left).toBe('1816px')
})

test('a drawing whose grips render after the editor is still not covered', () => {
  wide(true)
  const map = document.createElement('div')
  map.className = 'maplibregl-map'
  document.body.append(map)
  const marker = document.querySelector('.marker')!
  marker.remove()
  map.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 1550, clientY: 450 }))
  window.dispatchEvent(new Event('pointerup'))
  const el = open()
  expect(el.style.left).toBe('1614px')
  document.body.append(marker)
  at = box(1400, 400, 300, 100); rest()
  expect(el.style.left).toBe('1716px')
})

test('below the wide screens the editor keeps its lane', () => {
  wide(false)
  const el = open()
  expect(el.hasAttribute('data-near')).toBe(false)
  expect(el.style.left).toBe('')
})
