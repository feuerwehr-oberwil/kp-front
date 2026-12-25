// @vitest-environment jsdom
// The Gebäude's storeys side by side on a very wide screen (lib/floorArrangement): what lands in the
// second column belongs to that storey, in the same coordinates the stack stores.
import { useState } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { BoardAnno, BuildingDoc, PlanDocument } from '../types'
import type { SymbolsApi } from '../lib/useSymbols'
import { VERY_WIDE_QUERY } from '../lib/breakpoints'
import { Whiteboard } from './Whiteboard'

const wide = vi.hoisted(() => ({ on: true }))
class RO { observe() {} unobserve() {} disconnect() {} }
beforeAll(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= RO
  const el = Element.prototype as unknown as Record<string, unknown>
  el.setPointerCapture ??= () => {}
  el.releasePointerCapture ??= () => {}
  el.hasPointerCapture ??= () => false
  window.matchMedia = ((q: string) => ({
    matches: wide.on && q === VERY_WIDE_QUERY, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 3000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 1300 })
  // jsdom lays out nothing: the board says the size its style gives it, at the origin
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const w = parseFloat(this.style?.width) || 0, h = parseFloat(this.style?.height) || 0
    return { x: 0, y: 0, left: 0, top: 0, width: w, height: h, right: w, bottom: h, toJSON: () => '' }
  }
})
afterEach(cleanup)

const sym: SymbolsApi = { ready: false, error: false, reload: () => {}, order: [], symbols: [], byName: {} }
const gebaeude: PlanDocument = { id: 'gebaeude', code: 'Gebäude', title: 'Gebäude', subtitle: '', imageUrl: '', orientation: 'portrait', icon: 'floors', floorStack: true }
const building: BuildingDoc = { ring: [[0, 0], [1, 0], [1, 1], [0, 1]], ringAspect: 1, floors: [0, 1, 2, 3] }

/** the board with its document: every write comes back, as in the app */
function Board({ first, seen }: { first: BoardAnno[]; seen: (list: BoardAnno[]) => void }) {
  const [annos, setAnnos] = useState(first)
  return <Whiteboard
    plans={[gebaeude]} activeId="gebaeude" annos={annos} onChange={(list) => { setAnnos(list); seen(list) }}
    building={building} onSelectBuilding={() => {}} onAddFloor={() => {}} onRemoveFloor={() => {}}
    sym={sym} onRecent={() => {}} log={() => {}} hist={{}} setHist={() => {}} focus={null} />
}
const mount = (annos: BoardAnno[]) => {
  const onChange = vi.fn<(list: BoardAnno[]) => void>()
  const { container } = render(<Board first={annos} seen={onChange} />)
  const tiles = [...container.querySelectorAll<HTMLElement>('.wb-floor')].map((t) => (
    { x: parseFloat(t.style.left), y: parseFloat(t.style.top), w: parseFloat(t.style.width), h: parseFloat(t.style.height) }))
  return { container, onChange, tiles }
}

describe('the Gebäude side by side', () => {
  it('stands in columns only on a very wide screen', () => {
    expect(new Set(mount([]).tiles.map((t) => t.x)).size).toBeGreaterThan(1)
    cleanup(); wide.on = false
    expect(new Set(mount([]).tiles.map((t) => t.x)).size).toBe(1)
    wide.on = true
  })

  it('a note dragged to the second column is on the storey there, at the spot it was let go', () => {
    const { container, onChange, tiles: [top, second] } = mount([{ id: 'n', kind: 'text', x: 0.5, y: 0.5, floor: 3, text: 'Notiz' }])
    const from = { clientX: top.x + top.w / 2, clientY: top.y + top.h / 2 }
    const to = { clientX: second.x + second.w * 0.75, clientY: second.y + second.h * 0.25 }
    const note = container.querySelector('.wb-anno')!
    const p = { pointerType: 'mouse', isPrimary: true, pointerId: 1, button: 0, buttons: 1 }
    act(() => { fireEvent.pointerDown(note, { ...p, ...from }) })
    act(() => { fireEvent.pointerMove(note, { ...p, clientX: from.clientX + 20, clientY: from.clientY }) })
    act(() => { fireEvent.pointerMove(note, { ...p, ...to }) })
    act(() => { fireEvent.pointerUp(note, { ...p, ...to }) })
    const written = onChange.mock.lastCall![0][0]
    expect(written.floor).toBe(2)
    expect(written.x).toBeCloseTo(0.75, 2)
    expect(written.y).toBeCloseTo(0.25, 2)
  })
})
