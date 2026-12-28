// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { MutableRefObject } from 'react'
import type { BuildingDoc, PlanDocument } from '../types'
import { FIT_VIEW, MAX_SCALE, MAX_SCALE_STACK, boardViewSignature, resumeBoardView, useBoardView, type BoardView, type BoardViews } from './useBoardView'
import { useBoardRest, type BoardRest } from '../lib/useBoardRest'

const modul: PlanDocument = {
  id: 'm23', code: 'Modul 2-3', title: 'Angriff', subtitle: '', imageUrl: '/plans/m23.pdf',
  orientation: 'landscape',
}
const gebaeude: PlanDocument = {
  id: 'gebaeude', code: 'Gebäude', title: 'Geschosse', subtitle: '', imageUrl: '',
  orientation: 'portrait', floorStack: true,
}
const building: BuildingDoc = { ring: [[0, 0], [1, 0], [1, 1]], ringAspect: 1, floors: [0, 1], orientDeg: 12 }
const sig = (p: PlanDocument, b: BuildingDoc | null = null, s?: { mPerU: number; refM: number; ar: number }) =>
  boardViewSignature(p, b, s)
const saved = (v: Partial<BoardView> & { sig: string }): BoardView => ({ scale: 2.5, x: -120, y: 60, ...v })

// Modul 2-3 → Lage → Modul 2-3 has to land where you left it: the whole point of the memory is
// that a glance elsewhere costs nothing.
describe('resumeBoardView', () => {
  it('fits on a first visit — nothing remembered for this plan', () => {
    expect(resumeBoardView(undefined, sig(modul))).toEqual(FIT_VIEW)
  })

  it('resumes zoom AND pan when the plan still looks the same', () => {
    const s = sig(modul)
    expect(resumeBoardView(saved({ sig: s }), s)).toEqual({ scale: 2.5, x: -120, y: 60 })
  })

  it('falls back to the fit when the plan changed under the saved view', () => {
    expect(resumeBoardView(saved({ sig: sig(modul) }), sig({ ...modul, imageUrl: '/plans/m23-v2.pdf' })))
      .toEqual(FIT_VIEW)
  })
})

describe('boardViewSignature', () => {
  it('is stable for an unchanged plan — the same view keeps meaning the same thing', () => {
    expect(sig(modul)).toBe(sig({ ...modul, title: 'Anderer Titel', code: 'x' }))
  })

  it('changes when the image, the calibration or the floor stack does', () => {
    expect(sig(modul)).not.toBe(sig({ ...modul, imageUrl: '/plans/other.pdf' }))
    expect(sig(modul)).not.toBe(sig(modul, null, { mPerU: 40, refM: 10, ar: 1.4 }))
    expect(sig(gebaeude, building)).not.toBe(sig(gebaeude, { ...building, floors: [0, 1, 2] }))
    expect(sig(gebaeude, building)).not.toBe(sig(gebaeude, { ...building, northUp: true }))
  })

  it('ignores the order the storeys are stored in', () => {
    expect(sig(gebaeude, building)).toBe(sig(gebaeude, { ...building, floors: [1, 0] }))
  })
})

// …and the same rule as the hook lives it: switching plan puts the outgoing view away and takes
// the incoming one out, and a surface switch (which UNMOUNTS the Whiteboard) survives because the
// memory belongs to the caller.
describe('useBoardView · the per-plan memory', () => {
  const noCanvas: MutableRefObject<HTMLDivElement | null> = { current: null }
  const mount = (views: MutableRefObject<BoardViews>, planId: string, signature = 'sig') =>
    renderHook(
      ({ planId: p, signature: s }) => useBoardView(noCanvas, null, { views, planId: p, signature: s }),
      { initialProps: { planId, signature } },
    )

  it('keeps each plan on its own view when you switch between them', () => {
    const views: MutableRefObject<BoardViews> = { current: {} }
    const h = mount(views, 'm23')
    act(() => h.result.current.applyView(2, { x: -80, y: 40 }))

    h.rerender({ planId: 'gebaeude', signature: 'sig' }) // another plan opens fitted…
    expect(h.result.current).toMatchObject({ scale: 1, pos: { x: 0, y: 0 } })
    act(() => h.result.current.applyView(3, { x: 10, y: 10 }))

    h.rerender({ planId: 'm23', signature: 'sig' }) // …and back is back where we were
    expect(h.result.current).toMatchObject({ scale: 2, pos: { x: -80, y: 40 } })
  })

  it('resumes after the unmount a surface switch causes — Modul 2-3 → Lage → Modul 2-3', () => {
    const views: MutableRefObject<BoardViews> = { current: {} }
    const first = mount(views, 'm23')
    act(() => first.result.current.applyView(2.5, { x: -120, y: 60 }))
    first.unmount()

    const back = mount(views, 'm23')
    expect(back.result.current).toMatchObject({ scale: 2.5, pos: { x: -120, y: 60 } })
  })

  it('opens fitted when the plan changed while we were away', () => {
    const views: MutableRefObject<BoardViews> = { current: {} }
    const first = mount(views, 'm23', 'sig')
    act(() => first.result.current.applyView(2.5, { x: -120, y: 60 }))
    first.unmount()

    const back = mount(views, 'm23', 'sig-after-a-new-scan')
    expect(back.result.current).toMatchObject({ scale: 1, pos: { x: 0, y: 0 } })
  })
})

// A storey tile is 1/N of the board, so the same ceiling puts a five-storey stack at a fifth of
// the magnification a Modul sheet reaches — «Gebäude könnte eine Zoomstufe mehr vertragen»
// (Bastian, 16.09.2026). One more press, and only on the stack.
describe('useBoardView · the wheel over storeys side by side', () => {
  it('keeps the spot under the cursor where the grid sits off the canvas centre', () => {
    const el = document.createElement('div')
    const canvas: MutableRefObject<HTMLDivElement | null> = { current: el }
    const h = renderHook(() => useBoardView(canvas, el))
    act(() => h.result.current.takeRest({ scale: 1, x: 0, y: 0, top: 0, cols: 3, shiftX: -300 }, false))
    // jsdom's canvas is 0 wide: its centre is 0, so the grid's is -300; the cursor 100 right of that
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, clientX: -200, cancelable: true })) })
    expect(h.result.current.pos.x).toBeCloseTo(100 * (1 - 1.15), 6)
  })

  it('leaves the wheel to a Messungen list longer than the board', () => {
    const el = document.createElement('div'), list = document.createElement('div')
    list.className = 'wb-readings-list'; el.append(list)
    const canvas: MutableRefObject<HTMLDivElement | null> = { current: el }
    const h = renderHook(() => useBoardView(canvas, el))
    const wheel = () => act(() => { list.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, bubbles: true, cancelable: true })) })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 900 }); wheel()
    expect(h.result.current.scale).toBe(1)
    Object.defineProperty(list, 'scrollHeight', { value: 0 }); wheel()
    expect(h.result.current.scale).toBeCloseTo(1.15, 6)
  })
})

describe('useBoardView · the zoom ceiling', () => {
  const ref: MutableRefObject<HTMLDivElement | null> = { current: document.createElement('div') }
  const pressPlus = (h: { result: { current: { zoom: (f: number) => void } } }) =>
    act(() => { for (let i = 0; i < 20; i++) h.result.current.zoom(1.3) })

  it('holds a sheet at MAX_SCALE and lets the floor-stack one step past it', () => {
    const sheet = renderHook(() => useBoardView(ref, null))
    pressPlus(sheet)
    expect(sheet.result.current.scale).toBe(MAX_SCALE)

    const stack = renderHook(() => useBoardView(ref, null, undefined, MAX_SCALE_STACK))
    pressPlus(stack)
    expect(stack.result.current.scale).toBe(MAX_SCALE_STACK)
    expect(MAX_SCALE_STACK).toBeCloseTo(MAX_SCALE * 1.3, 6) // exactly one press of «+»
  })

  // 21.09.2026: a sheet drawn from tiles gets its ceiling from the PAPER size, which the tile
  // manifest states a moment after mount — and the wheel listener is bound once per canvas.
  it('follows a ceiling that arrives after mount, on the wheel too', () => {
    const el = document.createElement('div')
    const canvas: MutableRefObject<HTMLDivElement | null> = { current: el }
    const h = renderHook(({ max }: { max: number }) => useBoardView(canvas, el, undefined, max), { initialProps: { max: MAX_SCALE } })
    h.rerender({ max: 31 })
    act(() => { for (let i = 0; i < 40; i++) el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true })) })
    expect(h.result.current.scale).toBe(31)
  })

  it('the wheel remembers the view of the plan on screen, not of the one it was bound on', () => {
    const el = document.createElement('div')
    const canvas: MutableRefObject<HTMLDivElement | null> = { current: el }
    const views: MutableRefObject<BoardViews> = { current: { m1: { scale: 3, x: 5, y: 5, sig: 'sig' } } }
    const h = renderHook(({ planId }: { planId: string }) => useBoardView(canvas, el, { views, planId, signature: 'sig' }), { initialProps: { planId: 'm1' } })
    h.rerender({ planId: 'm2' })
    act(() => { el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1, cancelable: true })) })
    expect(views.current.m1).toEqual({ scale: 3, x: 5, y: 5, sig: 'sig' })
    expect(views.current.m2?.scale).toBeCloseTo(1.15, 6)
  })
})

// 08.10.2026: the tap-and-drag zoom (useBoardGestures · lib/tapDragZoom) drives zoomTo with an
// ABSOLUTE target every sample — base × factor over the current scale. Out and back to the start
// about the same spot must land where it began, or a wobbling finger walks the plan away.
describe('useBoardView · zoomTo about a fixed spot', () => {
  it('composes: out and back about one focal point returns to the same view', () => {
    const el = document.createElement('div')
    const h = renderHook(() => useBoardView({ current: el }, null))
    act(() => h.result.current.applyView(2, { x: -40, y: 30 }))
    const to = (target: number) => act(() => h.result.current.zoomTo(target / h.result.current.scaleRef.current, 120, -80))
    for (const t of [2.4, 3.7, 6, 5.1, 2.9, 2]) to(t)
    expect(h.result.current.scale).toBeCloseTo(2, 9)
    expect(h.result.current.pos.x).toBeCloseTo(-40, 6)
    expect(h.result.current.pos.y).toBeCloseTo(30, 6)
  })
})

// owner, 24.12.2026: a plan lies in the free area under the message strip – and a message that comes
// or goes never moves a sheet somebody has zoomed or works on.
describe('useBoardRest · «eingepasst» moves with the message strip', () => {
  const BAR: BoardRest = { scale: 1, x: 0, y: 0, top: 80 }
  const MESSAGE: BoardRest = { scale: 0.75, x: 0, y: 50, top: 242 }
  const mount = (views: MutableRefObject<BoardViews> = { current: {} }) => {
    const el = document.createElement('div')
    return renderHook(({ rest, hold, planId = 'm1' }: { rest: BoardRest; hold: boolean; planId?: string }) => {
      const view = useBoardView({ current: el }, null, { views, planId, signature: 'sig' })
      useBoardRest(view.takeRest, rest, hold)
      return view
    }, { initialProps: { rest: BAR, hold: false } as { rest: BoardRest; hold: boolean; planId?: string } })
  }
  const at = (h: ReturnType<typeof mount>) => ({ scale: h.result.current.scale, ...h.result.current.pos })

  it('a fitted sheet makes room for a message and takes the room back', () => {
    const h = mount()
    h.rerender({ rest: MESSAGE, hold: false })
    expect(at(h)).toEqual({ scale: 0.75, x: 0, y: 50 })
    h.rerender({ rest: BAR, hold: false })
    expect(at(h)).toEqual({ scale: 1, x: 0, y: 0 })
  })

  it('a zoomed or moved sheet stands still, and «Einpassen» goes to the free area', () => {
    const h = mount()
    act(() => h.result.current.applyView(2, { x: -80, y: 40 }))
    h.rerender({ rest: MESSAGE, hold: false })
    expect(at(h)).toEqual({ scale: 2, x: -80, y: 40 })
    act(() => h.result.current.fitView())
    expect(at(h)).toEqual({ scale: 0.75, x: 0, y: 50 })
  })

  it('a sheet with a hand on it stands still when a message comes, but not when the window changes', () => {
    const h = mount()
    h.rerender({ rest: MESSAGE, hold: true })
    expect(at(h)).toEqual({ scale: 1, x: 0, y: 0 })
    h.rerender({ rest: { scale: 0.9, x: 0, y: 20, top: MESSAGE.top }, hold: true }) // the phone was turned
    expect(at(h)).toEqual({ scale: 0.9, x: 0, y: 20 })
  })

  // Sol review: the fit of the plan coming in is another one, and its saved view was wiped by it
  it('a switch to a plan with another fit brings back how that plan was left', () => {
    const views: MutableRefObject<BoardViews> = { current: { m2: { scale: 2.5, x: -120, y: 60, sig: 'sig' } } }
    const h = mount(views)
    h.rerender({ rest: MESSAGE, hold: false, planId: 'm2' })
    expect(at(h)).toEqual({ scale: 2.5, x: -120, y: 60 })
    h.rerender({ rest: BAR, hold: false, planId: 'm1' })
    expect(at(h)).toEqual({ scale: 1, x: 0, y: 0 })
    h.rerender({ rest: MESSAGE, hold: false, planId: 'm1' }) // …and m1, never touched, still makes room
    expect(at(h)).toEqual({ scale: 0.75, x: 0, y: 50 })
  })

  it('zooming out lands on the free area, not behind the message', () => {
    const h = mount()
    h.rerender({ rest: MESSAGE, hold: false })
    act(() => h.result.current.zoom(1.3))
    act(() => h.result.current.zoom(1 / 1.3))
    expect(at(h)).toEqual({ scale: 0.75, x: 0, y: 50 })
  })

  it('remembers no view for a fitted sheet: it opens fitted to the strip of then', () => {
    const views: MutableRefObject<BoardViews> = { current: {} }
    const first = mount(views)
    act(() => first.result.current.applyView(2, { x: 1, y: 1 }))
    act(() => first.result.current.fitView())
    first.unmount()
    const back = mount(views)
    back.rerender({ rest: MESSAGE, hold: false })
    expect(at(back)).toEqual({ scale: 0.75, x: 0, y: 50 })
  })
})
