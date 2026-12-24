// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useWorkspaceDoc } from './useWorkspaceDoc'
import { deriveInitial, type Saved } from './workspace'

const opened = (ws: Partial<Saved>) => renderHook(() => useWorkspaceDoc(deriveInitial(ws as Saved, 'i1', { incidentId: 'i1', activePlanId: 'osm' }))).result.current.activePlanId

// a tablet reloaded on «Gebäude» before its storeys were there: they show when they come
it('reads the Umrisse without a building back as the Gebäude, and leaves the step back from a stack', () => {
  expect(opened({ building: null })).toBe('gebaeude')
  expect(opened({ building: { ring: [], ringAspect: 1, floors: [0] } })).toBe('osm')
})
