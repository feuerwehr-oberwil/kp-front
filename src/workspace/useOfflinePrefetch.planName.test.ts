import { describe, expect, it } from 'vitest'
import { planName } from './useOfflinePrefetch'
import type { PlanDocument } from '../types'

// The readiness sheet's name for a plan PDF (mock pick kpf-07 C): found by the module key, never
// the URL – a sheet may show a pinned older revision, or Modul 6 may sit behind «Gebäude».
describe('planName', () => {
  const doc = (id: string, code: string, title: string, imageUrl: string) =>
    ({ id, code, title, subtitle: '', imageUrl, orientation: 'landscape' }) satisfies PlanDocument
  const plans = { modul1: '/api/reference/plan:o1:modul1?v=3', modul6: '/api/reference/plan:o1:modul6?v=2' }

  it('names a PDF by its sheet even when the sheet pins another revision', () => {
    const docs = [doc('modul1', 'Modul 1', 'Übersicht', '/api/reference/plan:o1:modul1?v=2')]
    expect(planName(plans.modul1, plans, docs)).toBe('Modul 1 · Übersicht')
  })

  it('names a PDF with no sheet by the station\'s module of that key, never by the URL', () => {
    expect(planName(plans.modul6, plans, [])).toBe('M6 · Gebäudepläne') // the shipped catalogue
  })
})
