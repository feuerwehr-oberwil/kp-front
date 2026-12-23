// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { IncidentPlanBinding } from '../lib/incidentPlanBindings'
import { useGebaeudeActions } from './useGebaeudeActions'

const RING: [number, number][] = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.6], [0.2, 0.6]]

it('a footprint picked by hand names its building and takes no storeys from Modul 1', () => {
  const pick = (planId: string) => {
    const setBuilding = vi.fn()
    const floors = [{ page: 0, index: 0, name: 'EG' }, { page: 0, index: 1, name: '1. OG' }]
    const binding = { id: `object:castle:plan:${planId}`, objectId: 'castle', planId, datasetId: 'd1', planVersion: 1, page: 0, title: planId, aspect: 1, source: 'approved', georef: { pairs: [] }, floors } as IncidentPlanBinding
    const { result } = renderHook(() => useGebaeudeActions({
      tacticalLocked: false, building: null, setBuilding, board: {}, setBoard: vi.fn(), objects: [], objectsRef: { current: [] }, boardRef: { current: {} }, floorPack: null,
      planBindings: [binding], activeObjectId: 'castle', shownBuilding: 'castle', setActivePlanId: vi.fn(), rememberGebaeudeStep: vi.fn(), logPlan: vi.fn(),
    }))
    result.current.selectBuilding([RING], 0, { origin: [7.5, 47.5], spanM: 60 })
    return setBuilding.mock.calls[0][0]
  }
  expect(pick('modul6')).toMatchObject({ floors: [0, 1], objectId: 'castle' })
  expect(pick('modul1')).toMatchObject({ floors: [0] })
})
