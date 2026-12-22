import { describe, expect, it } from 'vitest'
import { offlinePlans } from './useOfflinePrefetch'
import type { IncidentPlanBinding } from '../lib/incidentPlanBindings'
import type { PlanDocument } from '../types'

// The readiness sheet's names for the plan PDFs the Einsatz opens (mock pick kpf-07 C): a sheet
// by itself, the Gebäude stack's floor pack by the station's module – never by the URL.
describe('offlinePlans', () => {
  const doc = (id: string, code: string, title: string, imageUrl: string) =>
    ({ id, code, title, subtitle: '', imageUrl, orientation: 'landscape' }) satisfies PlanDocument
  const pack = {
    id: 'object:o1:plan:modul6', objectId: 'o1', planId: 'modul6', datasetId: 'plan:o1:modul6', planVersion: 2,
    page: 0, title: 'modul6', georef: { pairs: [] }, source: 'none',
  } satisfies IncidentPlanBinding

  it('names a sheet by itself, on the revision it pinned, and each PDF once', () => {
    const pinned = '/api/reference/plan:o1:modul2?v=2'
    const docs = [doc('modul2', 'Modul 2/3', 'Zugang & Objekt', pinned), doc('modul3', 'Modul 2/3', 'Zugang & Objekt', pinned)]
    expect(offlinePlans(docs, null)).toEqual([{ url: pinned, name: 'Modul 2/3 · Zugang & Objekt' }])
  })

  it('names the Gebäude pack by the station\'s module of its key, never by the URL', () => {
    expect(offlinePlans([], pack)).toEqual([{ url: '/api/reference/plan%3Ao1%3Amodul6?v=2', name: 'M6 · Gebäudepläne' }])
  })
})
