// @vitest-environment jsdom
// The Gebäude's storeys side by side on a very wide screen (lib/floorArrangement): what lands in the
// second column belongs to that storey, in the same coordinates the stack stores.
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { BoardAnno, BuildingDoc, PlanDocument } from '../types'
import type { SymbolsApi } from '../lib/useSymbols'
import { VERY_WIDE_QUERY } from '../lib/breakpoints'
import { Whiteboard } from './Whiteboard'
import { saveHiddenFloors } from '../lib/floorPrefs'
import { floorSections } from '../lib/whiteboard'

const wide = vi.hoisted(() => ({ on: true, tell: new Set<() => void>() }))
class RO { observe() {} unobserve() {} disconnect() {} }
beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO
  const el = Element.prototype as unknown as Record<string, unknown>
  el.setPointerCapture ??= () => {}
  el.releasePointerCapture ??= () => {}
  el.hasPointerCapture ??= () => false
  window.matchMedia = ((q: string) => ({
    get matches() { return wide.on && q === VERY_WIDE_QUERY }, media: q, onchange: null,
    addEventListener: (_: string, f: () => void) => wide.tell.add(f), removeEventListener: (_: string, f: () => void) => wide.tell.delete(f), dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 3000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 1300 })
  // jsdom lays out nothing: the board says the size its style gives it, at the origin
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const w = parseFloat(this.style?.width) || 0, h = parseFloat(this.style?.height) || 0
    return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON: () => '' }
  }
})
afterEach(() => { cleanup(); localStorage.clear(); wide.on = true })

const sym: SymbolsApi = { ready: false, error: false, reload: () => {}, order: [], symbols: [], byName: {} }
const gebaeude: PlanDocument = { id: 'gebaeude', code: 'Gebäude', title: 'Gebäude', subtitle: '', imageUrl: '', orientation: 'portrait', icon: 'floors', floorStack: true }
const building: BuildingDoc = { ring: [[0, 0], [1, 0], [1, 1], [0, 1]], ringAspect: 1, floors: [0, 1, 2, 3] }

/** the board with its document: every write comes back, as in the app */
type Focus = Parameters<typeof Whiteboard>[0]['focus']
function Board({ first, seen, focus = null, onUnfolded }: { first: BoardAnno[]; seen: (list: BoardAnno[]) => void; focus?: Focus; onUnfolded?: () => void }) {
  const [annos, setAnnos] = useState(first)
  return <Whiteboard
    plans={[gebaeude]} activeId="gebaeude" annos={annos} onChange={(list) => { setAnnos(list); seen(list) }}
    building={building} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
    sym={sym} incidentId="e" onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={focus} onUnfolded={onUnfolded} />
}
const mount = (annos: BoardAnno[]) => {
  const onChange = vi.fn<(list: BoardAnno[]) => void>()
  const { container } = render(<Board first={annos} seen={onChange} />)
  const tilesNow = () => [...container.querySelectorAll<HTMLElement>('.wb-floor')].map((t) => (
    { x: parseFloat(t.style.left), y: parseFloat(t.style.top), w: parseFloat(t.style.width), h: parseFloat(t.style.height) }))
  return { container, onChange, tiles: tilesNow(), tilesNow }
}
type Tile = ReturnType<typeof mount>['tiles'][number]
type Spot = { clientX: number; clientY: number }
const on = (t: Tile, x: number, y: number): Spot => ({ clientX: t.x + t.w * x, clientY: t.y + t.h * y })
const mouse = { pointerType: 'mouse', isPrimary: true, pointerId: 1, button: 0, buttons: 1 }
const press = (el: Element, at: Spot) => act(() => { fireEvent.pointerDown(el, { ...mouse, ...at }) })
/** the pressed node, or the board once a storey change drew it anew – as the browser hands it on */
const held = (el: Element) => (el.isConnected ? el : document.querySelector('.wb-canvas')!)
const move = (el: Element, at: Spot) => act(() => { fireEvent.pointerMove(held(el), { ...mouse, ...at }) })
const letGo = (el: Element, at: Spot) => act(() => { fireEvent.pointerUp(held(el), { ...mouse, ...at }) })
const drag = (el: Element, from: Spot, ...via: Spot[]) => {
  press(el, from); move(el, { clientX: from.clientX + 12, clientY: from.clientY })
  via.forEach((at) => move(el, at)); letGo(el, via[via.length - 1])
}
const button = (c: Element, name: string) => [...c.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name)!
const arm = (c: Element, ...names: string[]) => names.forEach((n) => act(() => { fireEvent.click(button(c, n)) }))
const ink = (c: Element) => c.querySelector('.wb-ink')!

describe('the Gebäude side by side', () => {
  it('stands in columns only on a very wide screen', () => {
    expect(new Set(mount([]).tiles.map((t) => t.x)).size).toBeGreaterThan(1)
    cleanup(); wide.on = false
    expect(new Set(mount([]).tiles.map((t) => t.x)).size).toBe(1)
    wide.on = true
  })

  it('a note dragged to the second column is on the storey there, at the spot it was let go', () => {
    const { container, onChange, tiles: [top, second] } = mount([{ id: 'n', kind: 'text', x: 0.5, y: 0.5, floor: 3, text: 'Notiz' }])
    drag(container.querySelector('.wb-anno')!, on(top, 0.5, 0.5), on(second, 0.75, 0.25))
    const written = onChange.mock.lastCall![0][0]
    expect(written.floor).toBe(2)
    expect(written.x).toBeCloseTo(0.75, 2)
    expect(written.y).toBeCloseTo(0.25, 2)
  })

  it('a straight stroke over two storeys is a line on each, up to the edge it crosses', () => {
    const { container, onChange, tiles: [top, second] } = mount([])
    arm(container, 'Linie')
    drag(ink(container), on(top, 0.6, 0.5), on(top, 0.8, 0.5), on(second, 0.2, 0.5), on(second, 0.4, 0.5))
    const line = onChange.mock.lastCall![0][0]
    const [a, b, ...rest] = floorSections(line.pts!, line.floor)
    expect(rest).toEqual([])
    expect([a, b].map((run) => run.map(([x, , f]) => [Math.round(x * 100) / 100, f]))).toEqual([[[0.6, 3], [1, 3]], [[0, 2], [0.4, 2]]])
  })

  it('in the plain stack a straight stroke is a line on every storey it crosses, also on one a quick finger jumped', () => {
    wide.on = false
    const { container, onChange, tiles: [top, , third] } = mount([])
    arm(container, 'Linie')
    drag(ink(container), on(top, 0.5, 0.5), on(third, 0.5, 0.5))
    const line = onChange.mock.lastCall![0][0]
    expect(floorSections(line.pts!, line.floor).map((run) => [run[0], run[run.length - 1]].map(([, y, f]) => [f, Math.round(y * 100) / 100])))
      .toEqual([[[3, 0.5], [3, 1]], [[2, 0], [2, 1]], [[1, 0], [1, 0.5]]])
    expect(line.storeyEdges).toBe(true)
    arm(container, 'Linie')
    drag(ink(container), on(top, 0.2, 0.5), on(top, 0.8, 0.5))
    expect(onChange.mock.lastCall![0].find((a) => a.id !== line.id)).not.toHaveProperty('storeyEdges')
  })

  it('a stroke that shows on one storey only ends there, and one that shows on none is not saved', () => {
    const { container, onChange, tiles: [top, second] } = mount([])
    const edge = [on(top, 0.998, 0.5), on(second, 0.002, 0.5)]
    arm(container, 'Linie')
    press(ink(container), edge[0]); move(ink(container), edge[1]); letGo(ink(container), edge[1])
    expect(onChange).not.toHaveBeenCalled()
    drag(ink(container), on(top, 0.6, 0.5), on(top, 0.8, 0.5), edge[1])
    const line = onChange.mock.lastCall![0][0]
    expect(line.pts!.map(([x, , f]) => [x.toFixed(2), f])).toEqual([['0.60', 3], ['1.00', 3]])
  })

  it('a Trupp set on a free hose end of an older line joins it on the storey it is drawn on', () => {
    // its points carry no storey of their own: they stand on the line's
    const old: BoardAnno = { id: 'o', kind: 'draw', floor: 3, pts: [[0.2, 0.5], [0.6, 0.5]] }
    const { container, onChange, tiles: [top] } = mount([old, { id: 't', kind: 'resource', text: 'Muster', truppId: 'tr', x: 0.3, y: 0.8, floor: 3 }])
    drag(container.querySelector('.wb-anno')!, on(top, 0.3, 0.8), on(top, 0.6, 0.5))
    expect(onChange.mock.lastCall![0].find((a) => a.id === 'o')!.endAttachment?.target).toEqual({ kind: 'object', id: 't' })
  })

  it('a docked hose end takes another hose on the storey it is drawn on, not on its stored one', () => {
    const { container, onChange, tiles: [top] } = mount([
      { id: 's', kind: 'symbol', symbol: 'VKF Feuer', x: 0.6, y: 0.5, floor: 3 },
      { id: 'o', kind: 'draw', floor: 3, pts: [[0.6, 0.1, 3], [0.6, 0.4, 2]], endAttachment: { target: { kind: 'object', id: 's' }, routing: 'direct' } },
      { id: 'l', kind: 'draw', floor: 3, pts: [[0.1, 0.8, 3], [0.3, 0.8, 3]] },
    ])
    const hit = [...container.querySelectorAll('polyline')].filter((p) => p.getAttribute('stroke') === 'transparent').pop()!
    drag(hit, on(top, 0.2, 0.8), on(top, 0.2, 0.8))
    const grip = [...container.querySelectorAll('.wb-vertex')].pop()!
    const end = container.querySelectorAll('polyline')[0].getAttribute('points')!.trim().split(/\s+/).pop()!.split(',').map(Number)
    const at = { clientX: end[0], clientY: end[1] }
    press(grip, on(top, 0.3, 0.8)); move(grip, on(top, 0.4, 0.7)); move(grip, at); letGo(grip, at)
    expect(onChange.mock.lastCall![0].find((a) => a.id === 'l')!.endAttachment?.target.kind).toBe('line')
  })

  it('a hose end coupled to an older hose stands on the storey that hose is drawn on', () => {
    const { container, tiles: [, second] } = mount([
      { id: 'o', kind: 'draw', floor: 2, pts: [[0.2, 0.5], [0.6, 0.5]] },
      { id: 'l', kind: 'draw', floor: 3, pts: [[0.1, 0.8, 3], [0.9, 0.8, 3], [0.2, 0.8, 2], [0.4, 0.7, 2]], endAttachment: { target: { kind: 'line', id: 'o', endpoint: 'end' }, routing: 'direct' } },
    ])
    const spots = [...container.querySelectorAll('polyline[stroke="transparent"]')].flatMap((p) => p.getAttribute('points')!.trim().split(/\s+/).map((q) => q.split(',').map(Number)))
    const near = spots.filter(([x, y]) => Math.hypot(x - second.x - second.w * 0.6, y - second.y - second.h * 0.5) < 1)
    expect(near).toHaveLength(2)
  })

  it("a Wand's corner stays on its storey when the right angle lies past the edge", () => {
    const { container, onChange, tiles: [top, second] } = mount([{ id: 'w', kind: 'draw', role: 'wand', floor: 3, pts: [[0.9, 0.9, 3], [0.95, 0.5, 3], [0.98, 0.3, 3]] }])
    const hit = [...container.querySelectorAll('polyline')].find((p) => p.getAttribute('stroke') === 'transparent')!
    drag(hit, on(top, 0.925, 0.7), on(top, 0.925, 0.7))
    // from (.9,.9) through (.95,.5) the wall runs on past the edge before it is up at .1
    for (const y of [0.05, 0.1, 0.02]) {
      drag(container.querySelectorAll('.wb-vertex')[2], on(top, 0.98, 0.3), on(second, 0.01, y))
      const [x, , f] = onChange.mock.lastCall![0][0].pts![2]
      expect(x).toBeLessThanOrEqual(1)
      expect(f).toBe(3)
    }
  })

  it('a hose end near the gap does not couple to a hose of the next storey', () => {
    const { container, onChange, tiles: [top, second] } = mount([
      { id: 'l', kind: 'draw', floor: 3, pts: [[0.3, 0.5, 3], [0.6, 0.5, 3]] },
      { id: 'o', kind: 'draw', floor: 2, pts: [[0.001, 0.5, 2], [0.3, 0.5, 2]] },
    ])
    const hit = [...container.querySelectorAll('polyline')].find((p) => p.getAttribute('stroke') === 'transparent')!
    drag(hit, on(top, 0.5, 0.5), on(top, 0.5, 0.5))
    const grip = [...container.querySelectorAll('.wb-vertex')].pop()!
    press(grip, on(top, 0.6, 0.5)); move(grip, on(top, 0.8, 0.5)); move(grip, on(top, 0.999, 0.5))
    letGo(grip, on(top, 0.999, 0.5))
    const line = onChange.mock.lastCall![0].find((a) => a.id === 'l')!
    expect(line.endAttachment).toBeUndefined()
    expect(line.pts![1][0]).toBeCloseTo(0.999, 2)
    expect(line.pts![1][2]).toBe(3)
    expect(second.x - top.x - top.w).toBeLessThan(32)
  })

  it('a docked hose end at the edge comes off when it is pulled off the storey', () => {
    const { container, onChange, tiles: [top] } = mount([
      { id: 's', kind: 'symbol', symbol: 'VKF Feuer', x: 0.02, y: 0.5, floor: 3 },
      { id: 'l', kind: 'draw', floor: 3, pts: [[0.6, 0.5, 3], [0.02, 0.5, 3]], endAttachment: { target: { kind: 'object', id: 's' }, routing: 'direct' } },
    ])
    const hit = [...container.querySelectorAll('polyline')].find((p) => p.getAttribute('stroke') === 'transparent')!
    drag(hit, on(top, 0.4, 0.5), on(top, 0.4, 0.5))
    const grip = [...container.querySelectorAll('.wb-vertex')].pop()!
    const away = { clientX: top.x - 200, clientY: top.y + top.h / 2 }
    press(grip, on(top, 0.02, 0.5)); move(grip, away); move(grip, away); letGo(grip, away)
    const line = onChange.mock.lastCall![0].find((a) => a.id === 'l')!
    expect(line.endAttachment).toBeUndefined()
    expect([line.pts![1][0], line.pts![1][2]]).toEqual([0, 3])
  })

  it("a Fläche's corner dragged over the next storey stays at the edge of its own", () => {
    const { container, onChange, tiles: [top, second] } = mount([{ id: 'f', kind: 'area', floor: 3, pts: [[0.3, 0.3, 3], [0.6, 0.3, 3], [0.6, 0.7, 3]] }])
    const hit = [...container.querySelectorAll('polygon')].find((p) => p.getAttribute('stroke') === 'transparent')!
    drag(hit, on(top, 0.5, 0.4), on(top, 0.5, 0.4))
    drag(container.querySelectorAll('.wb-vertex')[1], on(top, 0.6, 0.3), on(second, 0.5, 0.4))
    const [, corner] = onChange.mock.lastCall![0][0].pts!
    expect(corner[0]).toBeCloseTo(1, 5)
    expect(corner[1]).toBeCloseTo(0.4, 2)
    expect(corner[2]).toBe(3)
  })

  it('keeps the arrangement under a drag and changes it with the release', async () => {
    const { container, onChange, tiles: [top, second], tilesNow } = mount([{ id: 'n', kind: 'text', x: 0.5, y: 0.5, floor: 3, text: 'Notiz' }])
    const note = container.querySelector('.wb-anno')!
    const columns = () => new Set(tilesNow().map((t) => t.x)).size
    press(note, on(top, 0.5, 0.5)); move(note, on(top, 0.6, 0.5))
    act(() => { wide.on = false; wide.tell.forEach((f) => f()) })
    expect(columns()).toBeGreaterThan(1)
    move(note, on(second, 0.75, 0.25)); letGo(note, on(second, 0.75, 0.25))
    await waitFor(() => expect(columns()).toBe(1))
    const written = onChange.mock.lastCall![0][0]
    expect([written.floor, written.x!.toFixed(2), written.y!.toFixed(2)]).toEqual([2, '0.75', '0.25'])
  })

  it('the Rahmen takes a Von/Bis symbol by any storey it stands on, where they stand apart', () => {
    const { container, tiles: [, second] } = mount([
      { id: 's', kind: 'symbol', symbol: 'VKF Luefter mobil', x: 0.5, y: 0.5, floor: 0, floorFrom: 0, floorTo: 3 },
      { id: 'n', kind: 'text', x: 0.6, y: 0.5, floor: 2, text: 'Notiz' },
    ])
    arm(container, 'Auswahl')
    drag(container.querySelector('.wb-canvas')!, on(second, 0.3, 0.3), on(second, 0.8, 0.8))
    expect(container.querySelectorAll('.wb-anno.wb-symbol.sel').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.wb-anno.wb-text.sel')).toHaveLength(1)
  })

  it.each([[true, 'side by side'], [false, 'in the stack']])('a stair mark that unfolds a storey aims at the board as it then stands (%s: %s)', async (isWide) => {
    wide.on = isWide
    saveHiddenFloors('e', [0])
    const { container, tilesNow } = mount([{ id: 'l', kind: 'draw', floor: 3, pts: [[0.2, 0.5, 3], [0.6, 0.5, 3], [0.6, 0.5, 0], [0.3, 0.5, 0]] }])
    const frame = () => act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))) })
    const at = () => container.querySelector<HTMLElement>('.wb-board')!.style.transform
    expect(tilesNow()).toHaveLength(3)
    act(() => { fireEvent.click(container.querySelector('.wb-line-stair')!) }); await frame()
    expect(tilesNow()).toHaveLength(4)
    const first = at()
    act(() => { fireEvent.click(container.querySelector('.wb-line-stair')!) }); await frame()
    expect(at()).toBe(first)
    wide.on = true
  })
})

// a row of «Messungen» or «Personen» goes to its point (IncidentWorkspace · goToReading)
it('a jump that asks for it unfolds the storey of its point, any other jump leaves the fold', () => {
  const point: BoardAnno = { id: 'm', kind: 'symbol', symbol: 'VKF Rettungen', x: 0.4, y: 0.5, floor: 0 }
  const storeys = (unfold: boolean) => {
    saveHiddenFloors('e', [0])
    const { container } = render(<Board first={[point]} seen={() => {}} focus={{ x: 0.4, y: 0.5, floor: 0, annoId: 'm', unfold, nonce: 1 }} />)
    const seen = { storeys: container.querySelectorAll('.wb-floor').length, marked: container.querySelectorAll('.wb-anno.wb-symbol.sel').length }
    cleanup()
    return seen
  }
  expect(storeys(true)).toEqual({ storeys: 4, marked: 1 })
  expect(storeys(false).storeys).toBe(3)
})

it('a storey folded after such a jump stays folded when the Plan opens again', () => {
  const point: BoardAnno = { id: 'm', kind: 'symbol', symbol: 'VKF Rettungen', x: 0.4, y: 0.5, floor: 0 }
  const Host = ({ open }: { open: boolean }) => {
    const [focus, setFocus] = useState<Focus>({ x: 0.4, y: 0.5, floor: 0, annoId: 'm', unfold: true, nonce: 1 })
    return open ? <Board first={[point]} seen={() => {}} focus={focus} onUnfolded={() => setFocus((f) => f && { ...f, unfold: false })} /> : null
  }
  saveHiddenFloors('e', [0])
  const { container, rerender } = render(<Host open />)
  expect(container.querySelectorAll('.wb-floor')).toHaveLength(4)
  rerender(<Host open={false} />)
  saveHiddenFloors('e', [0])
  rerender(<Host open />)
  expect(container.querySelectorAll('.wb-floor')).toHaveLength(3)
})

// What one arrangement writes, the other shows on the same storey at the same spot.
describe('the Gebäude in both arrangements', () => {
  /** every line, Fläche and symbol as it is drawn: storey and spot on its tile */
  const shown = ({ container, tilesNow }: Pick<ReturnType<typeof mount>, 'container' | 'tilesNow'>) => {
    const tiles = tilesNow()
    const onTile = (x: number, y: number) => {
      const i = tiles.findIndex((t) => x >= t.x - 0.5 && x <= t.x + t.w + 0.5 && y >= t.y - 0.5 && y <= t.y + t.h + 0.5)
      return `${3 - i}: ${((x - tiles[i].x) / tiles[i].w).toFixed(2)} ${((y - tiles[i].y) / tiles[i].h).toFixed(2)}`
    }
    const ink = [...container.querySelectorAll('polyline[stroke="transparent"], polygon[stroke="transparent"]')]
      .map((p) => p.getAttribute('points')!.trim().split(/\s+/).map((q) => { const [x, y] = q.split(',').map(Number); return onTile(x, y) }))
    const chips = [...container.querySelectorAll<HTMLElement>('.wb-anno.wb-symbol')].map((c) => {
      const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(c.style.transform)
      return m ? onTile(+m[1], +m[2]) : onTile(parseFloat(c.style.left), parseFloat(c.style.top))
    })
    return { ink, chips }
  }
  const drawn = (isWide: boolean) => {
    wide.on = isWide
    const board = mount([{ id: 's', kind: 'symbol', symbol: 'VKF Feuer', x: 0.5, y: 0.5, floor: 3 }])
    const { container, tiles: [a, b] } = board
    drag(container.querySelector('.wb-anno')!, on(a, 0.5, 0.5), on(b, 0.8, 0.8))
    arm(container, 'Linie', 'Punkte')
    for (const at of [on(a, 0.3, 0.3), on(a, 0.7, 0.4), on(b, 0.2, 0.6), on(b, 0.5, 0.5)]) { press(ink(container), at); letGo(ink(container), at) }
    arm(container, 'Fertig')
    arm(container, 'Fläche')
    for (const at of [on(b, 0.3, 0.2), on(b, 0.6, 0.2), on(b, 0.6, 0.4)]) { press(ink(container), at); letGo(ink(container), at) }
    arm(container, 'Fertig')
    return { saved: board.onChange.mock.lastCall![0], seen: shown(board) }
  }

  it.each([[true, 'side by side, then the stack'], [false, 'the stack, then side by side']])('%s: %s', (isWide) => {
    const { saved, seen } = drawn(isWide)
    expect(seen.ink).toEqual(expect.arrayContaining([['3: 0.30 0.30', '3: 0.70 0.40'], ['2: 0.20 0.60', '2: 0.50 0.50'], ['2: 0.30 0.20', '2: 0.60 0.20', '2: 0.60 0.40']]))
    expect(seen.chips).toEqual(['2: 0.80 0.80'])
    cleanup(); wide.on = !isWide
    const other = mount(saved)
    expect(shown(other)).toEqual(seen)
    wide.on = true
  })
})
