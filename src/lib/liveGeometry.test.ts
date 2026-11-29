// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { clearLiveGeometry, patchDoc, showLiveGeometry, useLiveDrawing, useLiveDrawings } from './liveGeometry'
import type { Doc } from './workspace'
import type { Drawing } from '../types'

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

  it('patchDoc lays the patch on the doc it is given, and brings back no id that doc lacks', () => {
    const doc = { entities: [], drawings: [{ ...a, lineNo: 3 }] } as unknown as Doc
    const next = patchDoc(doc, { drawings: { a: { coords: [[9, 9], [8, 8]] }, b: { coords: [[1, 2], [3, 4]] } } })
    expect(next.drawings).toEqual([{ ...a, lineNo: 3, coords: [[9, 9], [8, 8]] }])
    expect(next.entities).toBe(doc.entities)
  })
})
