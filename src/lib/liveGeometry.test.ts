// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { clearLiveGeometry, holdLiveGesture, liveGeometry, patchDoc, showLiveGeometry, useLiveDrawing, useLiveDrawings, useLiveGeometryScope, useLivePath } from './liveGeometry'
import type { Doc } from './workspace'
import type { Drawing, LngLat } from '../types'

const a = { id: 'a', kind: 'line', coords: [[0, 0], [1, 1]] } as Drawing
const b = { id: 'b', kind: 'line', coords: [[2, 2], [3, 3]] } as Drawing

afterEach(() => { clearLiveGeometry() })

describe('liveGeometry', () => {
  it('merges the dragged geometry in, and an untouched drawing keeps its object (the decor caches per object)', () => {
    const list = [a, b]
    const { result } = renderHook(() => useLiveDrawings(list))
    expect(result.current).toBe(list)
    act(() => { showLiveGeometry({ drawings: { a: { coords: [[5, 5], [6, 6]] } } }) })
    expect(result.current[0].coords).toEqual([[5, 5], [6, 6]])
    expect(result.current[1]).toBe(b)
    act(() => { clearLiveGeometry() })
    expect(result.current).toBe(list)
  })

  it('one drawing wakes only for its own patch', () => {
    let renders = 0
    const { result } = renderHook(() => { renders++; return useLiveDrawing(b) })
    const before = renders
    act(() => { showLiveGeometry({ drawings: { a: { coords: [[5, 5], [6, 6]] } } }) })
    expect(renders).toBe(before)
    act(() => { showLiveGeometry({ drawings: { b: { coords: [[7, 7], [8, 8]] } } }) })
    expect(result.current?.coords).toEqual([[7, 7], [8, 8]])
  })

  // review of #904 (29.11.2026): a Messen point dragged when the Einsatz was switched stayed in this
  // module store, and the next Einsatz's map drew it – Messen off or not
  it('a drag interrupted by an Einsatz switch never reaches the next Einsatz', () => {
    const written: LngLat[] = [[0, 0], [1, 1]]
    const dragged: LngLat[] = [[0, 0], [2, 2]]
    const first = renderHook(() => useLiveGeometryScope('A'))
    act(() => { showLiveGeometry({ measure: dragged, drawings: { a: { coords: dragged } } }) })
    expect(liveGeometry()?.measure).toBe(dragged)
    first.unmount()
    renderHook(() => useLiveGeometryScope('B'))
    expect(liveGeometry()).toBeNull()
    expect(renderHook(() => useLivePath('measure', written)).result.current).toBe(written)
  })

  it('a patch shown while no Einsatz is open is not read by the next one', () => {
    const first = renderHook(() => useLiveGeometryScope('A'))
    first.unmount()
    act(() => { showLiveGeometry({ measure: [[0, 0], [2, 2]] }) })
    renderHook(() => useLiveGeometryScope('B'))
    expect(liveGeometry()).toBeNull()
  })

  // second review of #904: a window-listener gesture outlives the map it began on
  it('the Einsatz closing cancels the gestures it holds, and not one that ended by itself', () => {
    const scoped = renderHook(() => useLiveGeometryScope('A'))
    const held = vi.fn(), ended = vi.fn()
    holdLiveGesture(held)
    holdLiveGesture(ended)()
    scoped.unmount()
    expect(held).toHaveBeenCalledTimes(1)
    expect(ended).not.toHaveBeenCalled()
  })

  it('a draft / Messen path is shown only while its tool is on', () => {
    const written: LngLat[] = []
    act(() => { showLiveGeometry({ measure: [[0, 0], [2, 2]] }) })
    expect(renderHook(() => useLivePath('measure', written, false)).result.current).toBe(written)
    expect(renderHook(() => useLivePath('measure', written, true)).result.current).toEqual([[0, 0], [2, 2]])
  })

  it('patchDoc lays the patch on the doc it is given, and brings back no id that doc lacks', () => {
    const doc = { entities: [], drawings: [{ ...a, lineNo: 3 }] } as unknown as Doc
    const next = patchDoc(doc, { drawings: { a: { coords: [[9, 9], [8, 8]] }, b: { coords: [[1, 2], [3, 4]] } } })
    expect(next.drawings).toEqual([{ ...a, lineNo: 3, coords: [[9, 9], [8, 8]] }])
    expect(next.entities).toBe(doc.entities)
  })
})
