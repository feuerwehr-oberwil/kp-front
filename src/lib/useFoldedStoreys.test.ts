// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { BoardAnno, BuildingDoc, Trupp } from '../types'
import { loadHiddenFloors, saveHiddenFloors } from './floorPrefs'
import { useFoldedStoreys } from './useFoldedStoreys'

const building: BuildingDoc = { ring: [[0, 0], [1, 0], [1, 1]], ringAspect: 1, floors: [-1, 0, 1, 2] }
const chip: BoardAnno = { id: 'c', kind: 'resource', text: 'Müller', truppId: 't', x: 0.5, y: 0.5, floor: 0 }
const crew: Trupp = { id: 't', name: 'Müller', entryPressureBar: 300, entryTime: '2026-06-21T10:00:00Z', lastContactTime: '', status: 'aktiv' }
const base = { building, incidentId: 'a', annos: [] as BoardAnno[], trupps: [crew], sheet: 'gebaeude', replay: false, hold: false }
type Props = Omit<Parameters<typeof useFoldedStoreys>[0], 'building'> & { building: BuildingDoc | null }
const mount = (over: Partial<Props> = {}) => renderHook((p: Props) => useFoldedStoreys(p), { initialProps: { ...base, ...over } })

afterEach(() => localStorage.clear())

describe('useFoldedStoreys', () => {
  it('names the seam of each folded storey, and how many share it', () => {
    saveHiddenFloors('a', [2, 1, -1])
    const { result } = mount()
    expect(result.current.shown).toEqual([0])
    expect(result.current.folded).toEqual([
      { floor: 2, seam: 0, order: 0, count: 2 }, { floor: 1, seam: 0, order: 1, count: 2 }, { floor: -1, seam: 1, order: 0, count: 1 },
    ])
    // the last one shown stays
    act(() => result.current.toggle(0))
    expect(result.current.shown).toEqual([0])
  })

  it('keeps the fold per Einsatz', () => {
    saveHiddenFloors('a', [2])
    const { result, rerender } = mount()
    rerender({ ...base, incidentId: 'b' })
    expect(result.current.hidden).toEqual([])
    act(() => result.current.toggle(1))
    expect([loadHiddenFloors('a'), loadHiddenFloors('b')]).toEqual([[2], [1]])
  })

  it('unfolds for a Trupp whose alarm goes critical there, and again only for a new change', () => {
    saveHiddenFloors('a', [0])
    const { result, rerender } = mount({ annos: [chip] })
    expect(result.current.foldedTeams.get(0)).toEqual([expect.objectContaining({ id: 'c', name: 'Müller', tone: null })])
    const critical = { ...base, annos: [chip], severities: { t: 2 as const } }
    rerender(critical)
    expect(result.current.hidden).toEqual([])
    act(() => result.current.toggle(0))
    expect(result.current.hidden).toEqual([0])
    rerender({ ...critical, annos: [chip, { ...chip, id: 'd', truppId: undefined }] })
    expect(result.current.hidden).toEqual([])
  })

  it('has nothing to fold without a stack', () => {
    const { result } = mount({ building: null, annos: [chip] })
    expect([result.current.all, result.current.shown, result.current.folded]).toEqual([[], [], []])
  })
})
