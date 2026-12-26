// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerMeldeleisteHost } from './meldeleisteHost'
import { placeStrip, useStripPlace, useToastPlace } from './stripPlace'

/** a strip whose layout is a table: its width and height per place, and the width its title needs */
function strip(o: { row: number; hang: number; below?: number; height: number; needs?: number }) {
  const bar = document.createElement('div')
  bar.getBoundingClientRect = () => ({ right: 1023 }) as DOMRect
  const el = document.createElement('div')
  el.innerHTML = '<span class="ml-title">Atemschutz überfällig</span>'
  const width = () => (el.dataset.beside === 'row' ? o.row : el.dataset.beside === 'hang' ? o.hang : o.below ?? 860)
  Object.defineProperties(el, {
    offsetWidth: { get: width }, offsetHeight: { get: () => o.height }, offsetTop: { get: () => (el.dataset.beside ? 16 : 92) },
  })
  Object.defineProperties(el.firstElementChild!, {
    scrollWidth: { get: () => Math.max(width(), o.needs ?? 0) }, clientWidth: { get: width },
  })
  return { el, bar }
}
const place = (o: Parameters<typeof strip>[0], refused: { row?: number; hang?: number } = {}) => {
  const { el, bar } = strip(o)
  const res = placeStrip(el, bar, refused)
  expect(el.dataset.beside ?? null).toBe(res.place)
  return res.place
}

describe('placeStrip', () => {
  it('stands beside the bar, whatever is open below, while nothing hangs', () => {
    expect(place({ row: 756, hang: 300, height: 56 })).toBe('row')
  })
  it('hangs its further rows only where the lane is free of the panel at the right', () => {
    expect(place({ row: 756, hang: 756, height: 110 })).toBe('hang')
    expect(place({ row: 756, hang: 380, height: 110 })).toBeNull()
  })
  it('goes under the bar when a wide bar leaves too little room', () => {
    expect(place({ row: 500, hang: 500, height: 56 })).toBeNull()
  })
  it('never cuts words that are whole under the bar', () => {
    expect(place({ row: 756, hang: 756, height: 56, needs: 800 })).toBeNull()
    // cut there as well: beside the bar is no loss
    expect(place({ row: 756, hang: 756, height: 56, needs: 900 })).toBe('row')
  })
  it('does not come back for a few pixels', () => {
    expect(place({ row: 565, hang: 565, height: 56 }, { row: 555, hang: 555 })).toBeNull()
    expect(place({ row: 580, hang: 580, height: 56 }, { row: 555, hang: 555 })).toBe('row')
  })
  it('hangs again when a panel closes, though the first row is as wide as before', () => {
    const shut = strip({ row: 756, hang: 380, height: 110 })
    const { refused } = placeStrip(shut.el, shut.bar, {})
    expect(place({ row: 756, hang: 756, height: 110 }, refused)).toBe('hang')
  })
  it('beside a page it stands over the Karte, over its panels where they leave no room, never over the page', () => {
    document.documentElement.dataset.splitLane = ''
    const pane = document.body.appendChild(document.createElement('div'))
    pane.className = 'map-pane'
    pane.getBoundingClientRect = () => ({ left: 1720 }) as DOMRect
    const { el, bar } = strip({ row: 500, hang: 400, height: 110, needs: 900 })
    expect(placeStrip(el, bar, {}).place).toBe('over')
    expect(el.style.getPropertyValue('--ml-x')).toBe('1736px')
    pane.remove()
    delete document.documentElement.dataset.splitLane
  })
})

describe('beside the Karte home’s alarm card', () => {
  it('stands in the top row, clear of the card', () => {
    const card = document.body.appendChild(document.createElement('section'))
    card.dataset.alarmNudge = 'red'
    card.getBoundingClientRect = () => ({ right: 1100 }) as DOMRect
    const { el, bar } = strip({ row: 756, hang: 756, height: 110 })
    expect(placeStrip(el, bar, {}).place).toBe('hang')
    expect(el.style.getPropertyValue('--ml-x')).toBe('1112px')
    card.remove()
  })
})

describe('useToastPlace', () => {
  const toaster = (width: number) => {
    const { el, bar } = strip({ row: 0, hang: 0, below: width, height: 54 })
    bar.className = 'topbar'
    Object.defineProperty(bar, 'offsetWidth', { value: 1007 })
    const app = document.createElement('div')
    app.append(bar)
    const free = registerMeldeleisteHost(app)
    const hook = renderHook(({ on }) => useToastPlace(on, { current: el }), { initialProps: { on: true } })
    return { el, hook, free }
  }
  it('starts the toasts right of the bar, and lets go of them again', () => {
    const { el, hook, free } = toaster(860)
    expect([el.dataset.beside, el.style.getPropertyValue('--ml-x')]).toEqual(['', '1035px'])
    hook.rerender({ on: false })
    expect([el.dataset.beside, el.style.getPropertyValue('--ml-x')]).toEqual([undefined, ''])
    free?.()
  })
  it('leaves them under the bar where the row has no room', () => {
    const { el, free } = toaster(400)
    expect(el.dataset.beside).toBeUndefined()
    free?.()
  })
})

describe('useStripPlace while the split view’s edge moves', () => {
  afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); delete document.documentElement.dataset.splitLane; delete document.documentElement.dataset.splitLive })

  /** the strip hanging over the Karte beside a page, with a drag of the edge under way */
  function dragging(o: Parameters<typeof strip>[0]) {
    const seen: ((entries: unknown[]) => void)[] = []
    vi.stubGlobal('ResizeObserver', class { constructor(cb: (entries: unknown[]) => void) { seen.push(cb) } observe() {} disconnect() {} })
    const root = document.documentElement
    root.dataset.splitLane = ''
    const { el, bar } = strip(o)
    bar.className = 'topbar'
    const pane = document.createElement('div')
    pane.className = 'map-pane'
    pane.getBoundingClientRect = () => ({ left: 1280 }) as DOMRect
    document.body.append(bar, el, pane)
    renderHook(() => useStripPlace(true, { current: el }, document.body, 'Alarm'))
    root.dataset.splitLive = ''
    return { el, resized: () => seen.forEach((cb) => cb([{ target: el }])) }
  }

  it('leaves its place as soon as that gets too narrow, not only at the end', () => {
    const o = { row: 700, hang: 700, below: 760, height: 110 }
    const { el, resized } = dragging(o)
    expect(el.dataset.beside).toBe('hang')
    o.row = o.hang = 600; resized()
    expect(el.dataset.beside).toBe('hang')
    o.row = o.hang = 540; resized()
    expect(el.dataset.beside).toBe('over')
  })
  it('…or cuts words that were whole there', () => {
    const o = { row: 756, hang: 756, below: 860, height: 56, needs: 740 }
    const { el, resized } = dragging(o)
    expect(el.dataset.beside).toBe('row')
    o.row = o.hang = 700; resized()
    expect(el.dataset.beside).toBe('over')
  })
  it('stands as on a page alone from the first step of the way there', async () => {
    const o = { row: 756, hang: 540, height: 110 }
    const { el } = dragging(o)
    expect(el.dataset.beside).toBe('over')
    o.height = 56 // the Trupps board folds the rows into one
    delete document.documentElement.dataset.splitLane
    await Promise.resolve() // the observer's turn, before the next paint
    expect([el.dataset.beside, el.style.getPropertyValue('--ml-x')]).toEqual(['row', '1035px'])
  })
})
