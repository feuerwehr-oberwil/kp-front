// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/ui', () => ({ toast: vi.fn() }))
/** the station's scale every plan resolves to (lib/stationPlanScale · resolvePlanScale) – none by default */
const station = vi.hoisted((): { scale: PlanScale | undefined } => ({ scale: undefined }))
vi.mock('../lib/stationPlanScale', () => ({ resolvePlanScale: () => station.scale }))
import { toast } from '../lib/ui'
import { measureSheetKey, usePlanMeasure } from './usePlanMeasure'
import { planMeasureMemory, type PlanMeasureMemory } from './planMeasureMemory'
import type { FloorPackView } from '../lib/floorPackBinding'
import type { GeorefFit } from '../lib/georef'
import type { BuildingDoc, PlanDocument } from '../types'
import type { PlanScale } from '../lib/planScale'
import { NODE_HOLD_FIRE_MS } from '../lib/nodeHold'
import { photoSheetId } from '../lib/tafelPhoto'
import { boardGeometry } from '../lib/floorArrangement'

// C9 (rare-user round 17.11.2026): a calibration somebody got wrong makes every metre on the plan
// wrong, so «Massstab kalibriert» carries «Rückgängig», which takes the calibration's own undo step
// back (workspace/planCalibration – what it puts back is tested there).

const args = (planScale: Record<string, PlanScale>, onCalibrate: (planId: string, sc: PlanScale) => () => boolean = () => () => true, log = vi.fn(), setTool = vi.fn()) => ({
  activeId: 'modul1', sheet: 'modul1.pdf', stack: false, aspect: 1, tileAR: 1, planScale,
  geo: boardGeometry(false, [], 1, null), tool: 'measure' as const, setTool,
  toNorm: () => null, log, onCalibrate, canCalibrate: true,
})

afterEach(() => vi.clearAllMocks())

describe('usePlanMeasure · commitCalibration', () => {
  it('opens the length field empty, and «Rückgängig» on the toast takes the calibration step back', () => {
    const old: PlanScale = { mPerU: 2, refM: 20, ar: 1 }
    const takeBack = vi.fn(() => true)
    let scales: Record<string, PlanScale> = { modul1: old }
    const onCalibrate = vi.fn((planId: string, sc: PlanScale) => { scales = { ...scales, [planId]: sc }; return takeBack })
    const { result, rerender } = renderHook(() => usePlanMeasure(args(scales, onCalibrate)))
    expect(result.current.lastRefM).toBeNull()
    act(() => { result.current.setCalPrompt({ a: [0, 0], b: [0.5, 0], why: true }) })
    act(() => { result.current.commitCalibration(10) })
    rerender()
    expect(onCalibrate).toHaveBeenCalledOnce()
    expect(onCalibrate).toHaveBeenLastCalledWith('modul1', expect.objectContaining({ refM: 10 }))
    expect(result.current.savePrompt).not.toBeNull()
    const [, opts] = vi.mocked(toast).mock.calls[0]
    act(() => { opts!.action!.onClick() })
    expect(takeBack).toHaveBeenCalledOnce()
    expect(onCalibrate).toHaveBeenCalledOnce()
    expect(result.current.savePrompt).toBeNull()
  })

  // hunt 24.11.2026, frontend-state F9: the toast put the old scale back unconditionally, so a
  // newer scale another tablet had set meanwhile was deleted
  it('declines once the step is gone, and writes nothing', () => {
    let scales: Record<string, PlanScale> = {}
    const onCalibrate = vi.fn((planId: string, sc: PlanScale) => { scales = { ...scales, [planId]: sc }; return () => false })
    const { result, rerender } = renderHook(() => usePlanMeasure(args(scales, onCalibrate)))
    act(() => { result.current.setCalPrompt({ a: [0, 0], b: [0.5, 0] }) })
    act(() => { result.current.commitCalibration(10) })
    rerender()
    act(() => { vi.mocked(toast).mock.calls[0][1]!.action!.onClick() })
    expect(onCalibrate).toHaveBeenCalledOnce()
    expect(vi.mocked(toast)).toHaveBeenLastCalledWith('Nicht mehr rückgängig machbar', { icon: 'warn' })
    expect(result.current.savePrompt).not.toBeNull()
  })
})

// sweep 03.12.2026, sign-off 8 block 13: a Tafel photo page has no scale until Messen asks for one
// («nichts bis Messen») – the station default stays the plans'
describe('usePlanMeasure · the station default', () => {
  afterEach(() => { station.scale = undefined })
  it('measures a plan with it, and asks for the scale on a photo page', () => {
    station.scale = { mPerU: 2, refM: 20, ar: 1 }
    const setTool = vi.fn()
    const plan = renderHook(() => usePlanMeasure(args({}, undefined, undefined, setTool)))
    expect(plan.result.current.calibrated).toBe(true)
    expect(setTool).not.toHaveBeenCalled()
    const photo = renderHook(() => usePlanMeasure({ ...args({}, undefined, undefined, setTool), activeId: photoSheetId('p1'), sheet: photoSheetId('p1') }))
    expect(photo.result.current.calibrated).toBe(false)
    expect(setTool).toHaveBeenCalledWith('scale')
  })
})

// review of #742: «merken?» must not make a calibration a station default once ↶ (or another
// device) has replaced it
describe('usePlanMeasure · the «merken?» offer', () => {
  it('stands while its calibration stands, and goes when the plan\'s scale changes', () => {
    let scales: Record<string, PlanScale> = {}
    const onCalibrate = vi.fn((planId: string, sc: PlanScale) => { scales = { ...scales, [planId]: sc }; return () => true })
    const { result, rerender } = renderHook(() => usePlanMeasure(args(scales, onCalibrate)))
    act(() => { result.current.setCalPrompt({ a: [0, 0], b: [0.5, 0] }) })
    act(() => { result.current.commitCalibration(10) })
    rerender()
    expect(result.current.savePrompt).not.toBeNull()
    scales = {} // the header's ↶
    rerender()
    expect(result.current.savePrompt).toBeNull()
  })
})

// rare-user r4 (17.11.2026): Messen on a plan without a scale starts at «Massstab», and a scale
// once set goes on to «Strecke» – the user came to measure something
describe('usePlanMeasure · Messen without a scale', () => {
  const scale: PlanScale = { mPerU: 2, refM: 20, ar: 1 }

  it('lights «Massstab» by itself where the scale can be set, and the length dialog says why', () => {
    const setTool = vi.fn()
    const { result, rerender } = renderHook(({ tool }) => usePlanMeasure({ ...args({}, vi.fn(), vi.fn(), setTool), tool }),
      { initialProps: { tool: 'measure' as 'measure' | 'scale' } })
    expect(setTool).toHaveBeenLastCalledWith('scale')
    rerender({ tool: 'scale' })
    expect(result.current.calWhyRef.current).toBe(true)
  })

  it('leaves Messen alone on a plan with a scale, and on a locked surface', () => {
    const setTool = vi.fn()
    renderHook(() => usePlanMeasure(args({ modul1: scale }, vi.fn(), vi.fn(), setTool)))
    renderHook(() => usePlanMeasure({ ...args({}, vi.fn(), vi.fn(), setTool), canCalibrate: false }))
    expect(setTool).not.toHaveBeenCalled()
  })

  it('goes on to «Strecke» after a calibration', () => {
    const setTool = vi.fn()
    const { result } = renderHook(() => usePlanMeasure({ ...args({ modul1: scale }, vi.fn(), vi.fn(), setTool), tool: 'scale' }))
    act(() => { result.current.setMeasMode('area') })
    act(() => { result.current.setCalPrompt({ a: [0, 0], b: [0.5, 0] }) })
    act(() => { result.current.commitCalibration(10) })
    expect(setTool).toHaveBeenLastCalledWith('measure')
    expect(result.current.measMode).toBe('line')
  })

  it('«Abbrechen» in the length dialog goes back to step 1, «Massstab» still lit', () => {
    const setTool = vi.fn()
    const { result } = renderHook(() => usePlanMeasure({ ...args({}, vi.fn(), vi.fn(), setTool), tool: 'scale' }))
    act(() => { result.current.setCalPrompt({ a: [0, 0], b: [0.5, 0] }) })
    act(() => { result.current.closeCalPrompt() })
    expect(result.current.calPrompt).toBeNull()
    expect(setTool).not.toHaveBeenCalled()
  })
})

// UX sweep 29.11.2026 #10 (owner pick B): a measurement stays until «Leeren» – the Lage's and the
// station viewer's rule too (MapToolDocks · Messen, useKarteTools)
describe('usePlanMeasure · Messen keeps its path until «Leeren»', () => {
  const scale: PlanScale = { mPerU: 2, refM: 20, ar: 1 }
  type Tool = 'measure' | 'pan' | 'text'
  type Props = { tool: Tool; activeId: string; sheet?: string }
  const hook = (memory?: PlanMeasureMemory) => renderHook(({ tool, activeId, sheet = `${activeId}.pdf` }: Props) =>
    usePlanMeasure({ ...args({ modul1: scale, modul2: scale }), tool, activeId, sheet, memory }),
  { initialProps: { tool: 'measure', activeId: 'modul1' } as Props })
  const measure = (result: { current: ReturnType<typeof usePlanMeasure> }) => {
    act(() => { result.current.setMeasPath((p) => [...p, [0.1, 0.1]]) })
    act(() => { result.current.setMeasPath((p) => [...p, [0.5, 0.1]]) })
  }

  it('✕, Esc or another tool put Messen down and keep the path; armed again it shows it', () => {
    const { result, rerender } = hook()
    measure(result)
    rerender({ tool: 'text', activeId: 'modul1' })
    rerender({ tool: 'pan', activeId: 'modul1' })
    rerender({ tool: 'measure', activeId: 'modul1' })
    expect(result.current.measPath).toEqual([[0.1, 0.1], [0.5, 0.1]])
    act(() => { result.current.setMeasPath(() => []) }) // «Leeren»
    expect(result.current.measPath).toEqual([])
  })

  it('keeps each sheet\'s path on its own sheet across a plan switch', () => {
    const { result, rerender } = hook()
    measure(result)
    rerender({ tool: 'measure', activeId: 'modul2' })
    expect(result.current.measPath).toEqual([])
    rerender({ tool: 'measure', activeId: 'modul1' })
    expect(result.current.measPath).toEqual([[0.1, 0.1], [0.5, 0.1]])
  })

  // Sol review r1 + r2: the slot is not the drawing – another Einsatzobjekt's Modul 1, or a Gebäude
  // with a storey added or folded, puts the same coordinates somewhere else; each keeps its own
  it('keeps one measurement per drawing in a slot, each with its own mode', () => {
    const { result, rerender } = hook()
    measure(result)
    rerender({ tool: 'measure', activeId: 'modul1', sheet: 'other-object-modul1.pdf' })
    expect(result.current.measPath).toEqual([])
    act(() => { result.current.setMeasMode('area') })
    act(() => { result.current.setMeasPath(() => [[0.2, 0.2], [0.3, 0.2], [0.3, 0.3]]) })
    rerender({ tool: 'measure', activeId: 'modul1' })
    expect(result.current.measMode).toBe('line')
    expect(result.current.measPath).toEqual([[0.1, 0.1], [0.5, 0.1]])
    rerender({ tool: 'measure', activeId: 'modul1', sheet: 'other-object-modul1.pdf' })
    expect(result.current.measMode).toBe('area')
    expect(result.current.measPath).toHaveLength(3)
  })

  // Sol review r3: the path outlives Messen now, so a hold still running when Messen goes would
  // have deleted a point of the KEPT path
  it('a node hold still running when Messen is put down deletes nothing', () => {
    vi.useFakeTimers()
    try {
      const { result, rerender } = hook()
      act(() => { result.current.setMeasPath(() => [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]]) })
      const pointer = { clientX: 10, clientY: 10 } as React.PointerEvent
      act(() => { result.current.measPress.press('m0', () => result.current.measDelete(0)).onPointerDown(pointer) })
      rerender({ tool: 'pan', activeId: 'modul1' })
      act(() => { vi.advanceTimersByTime(NODE_HOLD_FIRE_MS + 200) })
      rerender({ tool: 'measure', activeId: 'modul1' })
      expect(result.current.measPath).toHaveLength(3)
    } finally { vi.useRealTimers() }
  })

  // lead's Sol check of #891: a path shown again is not a point just placed – its last node stays
  // tappable (lib/useFreshPoint) instead of a duplicate under an immediate tap
  it('a kept path shown again on its sheet has no fresh node', () => {
    const { result, rerender } = hook()
    measure(result)
    rerender({ tool: 'measure', activeId: 'modul2' })
    rerender({ tool: 'measure', activeId: 'modul1' })
    expect(result.current.measPath).toHaveLength(2)
    expect(result.current.measFresh).toBeNull()
  })

  it('outlives the board through the workspace\'s memory (a trip to the Karte unmounts it)', () => {
    const memory = planMeasureMemory()
    const first = hook(memory)
    act(() => { first.result.current.setMeasMode('area') })
    measure(first.result)
    first.unmount()
    const { result } = hook(memory)
    expect(result.current.measMode).toBe('area')
    expect(result.current.measPath).toEqual([[0.1, 0.1], [0.5, 0.1]])
  })
})

// lead's Sol check of #891: an Einsatzobjekt change can replace the floor-plan underlay under the
// same Gebäude doc and storeys – a kept measurement must not reappear over the other drawing
describe('measureSheetKey', () => {
  const gebaeude: PlanDocument = { id: 'gebaeude', code: 'Gebäude', title: 'Gebäude', subtitle: '', imageUrl: '', orientation: 'portrait', icon: 'floors', floorStack: true }
  const building: BuildingDoc = { ring: [[0, 0], [1, 0], [1, 1], [0, 1]], ringAspect: 1, floors: [0, 1] }
  const pack = (url: string): FloorPackView => ({
    floors: [], aspect: 1.4, fit: null, joined: true, frame: [0, 0, 1, 1],
    tiles: { 0: [{ url, clip: [0, 0, 1, 1], shift: [0, 0], part: 0, name: null }] },
  })
  it('tells two floor-plan underlays apart under one Gebäude doc and storeys', () => {
    expect(measureSheetKey(gebaeude, building, [1, 0], pack('a.pdf#page=1')))
      .not.toBe(measureSheetKey(gebaeude, building, [1, 0], pack('b.pdf#page=1')))
    expect(measureSheetKey(gebaeude, building, [1, 0], pack('a.pdf#page=1')))
      .toBe(measureSheetKey(gebaeude, building, [1, 0], pack('a.pdf#page=1')))
  })

  it('tells two fits apart that differ only in where they put the page', () => {
    const fit = (dLng: number): GeorefFit => ({
      toMap: ({ x, y }) => ({ lng: 7.5 + dLng + x * 0.001, lat: 47.5 - y * 0.001 }), toPlan: () => ({ x: 0, y: 0 }),
      scaleMPerU: 75, rotationDeg: 0, n: 2, residuals: [0, 0], meanResidualM: 0, maxResidualM: 0,
      baselineM: 75, collinear: false, axisRatio: null,
    })
    const placed = (dLng: number) => ({ ...pack('a.pdf#page=1'), fit: fit(dLng) })
    expect(measureSheetKey(gebaeude, building, [1, 0], placed(0))).not.toBe(measureSheetKey(gebaeude, building, [1, 0], placed(0.00005)))
  })
})
