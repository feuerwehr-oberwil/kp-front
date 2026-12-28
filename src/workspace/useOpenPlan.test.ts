// @vitest-environment jsdom
import { renderHook } from '@testing-library/react'
import { useState } from 'react'
import { expect, it } from 'vitest'
import type { PlanDocument } from '../types'
import { useOpenPlan } from './useOpenPlan'

const doc = (id: string, over: Partial<PlanDocument> = {}): PlanDocument => ({ id, code: id, title: id, subtitle: '', imageUrl: '', orientation: 'landscape', ...over })
const DOCS = [doc('tafel'), doc('osm', { osm: { center: [7.5, 47.5], radiusM: 100 } }), doc('modul1')]
const NONE: PlanDocument[] = []
const base = { onPlans: true, objectDocs: DOCS, photoDocs: NONE, marked: [] as string[], bindings: [], incidentId: 'e', storeys: false, storedStoreys: false, buildingKnown: true }
const mount = (first: string, over: Partial<typeof base> = {}) => renderHook((p: Partial<typeof base>) => {
  const [activePlanId, setActivePlanId] = useState(first)
  return { activePlanId, ...useOpenPlan({ ...base, ...p, activePlanId, setActivePlanId }) }
}, { initialProps: over })

it('«Gebäude» without storeys is shown and saved as the Umrisse, and becomes the Gebäude with its storeys', () => {
  const { result, rerender } = mount('gebaeude')
  expect(result.current).toMatchObject({ activePlanId: 'gebaeude', openPlanId: 'osm', keptPlanId: 'osm', railPlanId: 'osm' })
  rerender({ storeys: true })
  // shown, but computed only: an older build would still find nothing under it
  expect(result.current).toMatchObject({ openPlanId: 'gebaeude', keptPlanId: 'osm' })
  rerender({ storeys: true, storedStoreys: true })
  expect(result.current).toMatchObject({ openPlanId: 'gebaeude', keptPlanId: 'gebaeude' })
  expect(result.current.planDocs.map((p) => p.id)).toEqual(['tafel', 'osm', 'gebaeude', 'modul1'])
  // one tile for the two
  expect(result.current.railPlanDocs.map((p) => p.id)).toEqual(['tafel', 'gebaeude', 'modul1'])
})

it('a plan that went falls back to the first one, but a module only once its building is known', () => {
  const { result, rerender } = mount('modul6', { buildingKnown: false })
  expect(result.current.activePlanId).toBe('modul6')
  rerender({ onPlans: false })
  expect(result.current.activePlanId).toBe('modul6')
  rerender({})
  expect(result.current.activePlanId).toBe('tafel')
  // a photo page's sheet lands on the Tafel without waiting
  expect(mount('tafel:foto:x', { objectDocs: [doc('modul1'), doc('tafel')], buildingKnown: false }).result.current.activePlanId).toBe('tafel')
})

it('keeps another building\'s marked sheets in the catalog, not in the rail, and the list while the marks change', () => {
  const other = 'object:castle:plan:modul1'
  const { result, rerender } = mount('modul1', { marked: ['modul1', other] })
  const list = result.current.planDocs
  expect(list.map((p) => p.id)).toEqual(['tafel', 'osm', 'modul1', other])
  expect(result.current.railPlanDocs.map((p) => p.id)).toEqual(['tafel', 'osm', 'modul1'])
  rerender({ marked: [other, other] })
  expect(result.current.planDocs).toBe(list)
})
