// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hasLegacyAlignmentContext, inheritPlanBinding, type IncidentPlanBinding } from './incidentPlanBindings'
import { sanitizeWorkspace } from './workspace'
import { useObjectPlans } from './useObjectPlans'
import type { ObjectWithPlans } from './api/objects'
import type { BuildingDoc, LngLat } from '../types'
import { createUndoTimeline } from './undoTimeline'
import { georefSnapshot, startGeorefMode } from './georefMode'
import { noteAnswered, noteUnreached } from './connectivity'
import { appConfig } from '../config/appConfig'

const { near, stored, held, keep, getObject, metadata, legacy, onBind, loaded, load, subscribe } = vi.hoisted(() => ({
  near: vi.fn(), stored: vi.fn(), held: vi.fn(), keep: vi.fn(), getObject: vi.fn(), metadata: vi.fn(), legacy: vi.fn(), onBind: vi.fn(), loaded: vi.fn(), load: vi.fn(), subscribe: vi.fn(),
}))
vi.mock('./incidents', () => ({
  objectsNearIncidentResilient: near, storedObjectsNear: stored, storedObject: held, keepObject: keep, getObjectResilient: getObject,
  referenceUrl: (id: string, version: number) => `/api/reference/${encodeURIComponent(id)}?v=${version}`,
}))
vi.mock('./api/reference', () => ({ getApprovedPlanAlignments: metadata }))
vi.mock('./stationPlanScale', () => ({
  georefForPlan: legacy, stationPlanScalesLoaded: loaded, loadStationPlanScales: load, subscribeStationPlanScales: subscribe,
}))

const center: LngLat = [7.5, 47.5]
const incident = { id: 'incident', address: 'Schlossgasse 9', lat: 47.5, lng: 7.5 }
const noBindings: IncidentPlanBinding[] = []
const noop = () => {}
const knownLegacy = { pairs: [
  { plan: { x: 0, y: 0 }, lngLat: { lng: 7.5, lat: 47.5 } },
  { plan: { x: 1, y: 1 }, lngLat: { lng: 7.51, lat: 47.49 } },
] }
const object: ObjectWithPlans = {
  id: 'house', name: 'House', address: null, lat: 47.5, lng: 7.5, source_note: null, filing_folder: null,
  updated_at: '2026-09-09', distance_m: 0,
  plans: [{
    id: 'plan:house:modul2', object_id: 'house', module: 'modul2', kind: 'pdf', title: 'Modul 2',
    source_type: 'upload', source_note: null, content_type: 'application/pdf', size_bytes: 100,
    feature_count: null, current_version: 4, fetch_url: null, updated_at: '2026-09-09',
  }],
}
beforeEach(() => {
  vi.clearAllMocks(); near.mockResolvedValue({ objects: [object], fresh: true }); legacy.mockReturnValue(null)
  loaded.mockReturnValue(true); load.mockResolvedValue({}); subscribe.mockReturnValue(() => {})
})

describe('a server that does not answer', () => {
  it('gives way to the device’s own listing, and its late answer still counts', async () => {
    let answer = (_: { objects: ObjectWithPlans[]; fresh: boolean }) => {}
    near.mockReturnValue(new Promise((done) => { answer = done }))
    stored.mockResolvedValue([object])
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    expect(hook.result.current.plansSettled).toBe(false)
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'), { timeout: 3_000 })
    expect(hook.result.current.plansSettled).toBe(true)
    // a binding is for good: not to a sheet the server may have replaced
    expect(metadata).not.toHaveBeenCalled()
    await act(async () => answer({ objects: [], fresh: true }))
    expect(hook.result.current.activeObjectId).toBeUndefined()
    hook.unmount()
  })
})

it('shows the device’s copy of a picked object while the server is silent, then the server’s', async () => {
  let answer = (_: ObjectWithPlans) => {}
  getObject.mockReturnValue(new Promise((done) => { answer = done }))
  held.mockResolvedValue({ ...object, id: 'a', name: 'A' })
  const hook = renderHook(() => useObjectPlans(incident, center, noop, 'a', noop))
  await waitFor(() => expect(hook.result.current.manualObject?.name).toBe('A'), { timeout: 3_000 })
  expect(hook.result.current.plansSettled).toBe(true)
  await act(async () => answer({ ...object, id: 'a', name: 'A, neu' }))
  expect(hook.result.current.manualObject?.name).toBe('A, neu')
  hook.unmount()
})

describe('object plans bind before field use', () => {
  it('preserves annotated legacy alignment offline without waiting for approval metadata', async () => {
    legacy.mockReturnValue(knownLegacy)
    metadata.mockRejectedValue(new Error('offline'))
    const legacyPlanIds = new Set(['modul2'])
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds }))
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(hook.result.current.effectiveBindings[0]).toMatchObject({ planVersion: 4, source: 'legacy', georef: knownLegacy })
    expect(hook.result.current.effectiveBindings[0].approvalId).toBeUndefined()
    expect(metadata).not.toHaveBeenCalled()
    hook.unmount()
  })

  // the station's sheets are titled «Übersicht» and «Gebäudepläne»: once another building is shown,
  // the title does not say whose they are
  it.each([['Bahnhofstrasse 6', 'Bahnhofstrasse 6'], [null, 'House']])('a sheet binds with what its building is called (address %s)', async (address, buildingName) => {
    near.mockResolvedValue({ objects: [{ ...object, address }], fresh: true })
    metadata.mockResolvedValue({ alignments: [], floors: [], page_count: 1 })
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(onBind).toHaveBeenCalledWith([expect.objectContaining({ title: 'Modul 2', buildingName })]))
    hook.unmount()
  })

  it('keeps the bound PDF when the object catalogue serves a replacement revision', async () => {
    const bindings = [inheritPlanBinding({
      id: 'object:house:plan:modul2', objectId: 'house', planId: 'modul2',
      datasetId: 'plan:house:modul2', planVersion: 3, title: 'Modul 2',
    }, { id: 1, aspect: 1.6, approved_at: '2026-09-08', pairs: knownLegacy.pairs }, null, false)]
    const legacyPlanIds = new Set<string>()
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings, onBind, legacyPlanIds }))
    await waitFor(() => expect(hook.result.current.resolvedPlanDocs.some((plan) => plan.id === 'modul2')).toBe(true))
    const plan = hook.result.current.resolvedPlanDocs.find((candidate) => candidate.id === 'modul2')
    expect(plan).toMatchObject({ imageUrl: '/api/reference/plan%3Ahouse%3Amodul2?v=3', georefAspect: 1.6 })
    expect(metadata).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('preserves a map-only existing picture while a pristine incident remains approved-first', async () => {
    const existing = sanitizeWorkspace({ entities: [{ id: 'note', kind: 'note', layer: 'taktisch', coord: center, label: 'Zugang' }], drawings: [] }).ws
    expect(hasLegacyAlignmentContext(existing)).toBe(true)
    expect(hasLegacyAlignmentContext(sanitizeWorkspace({ entities: [], drawings: [] }).ws)).toBe(false)
    legacy.mockReturnValue(knownLegacy)
    const legacyPlanIds = new Set<string>()
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, {
      bindings: noBindings, onBind, legacyPlanIds, preserveLegacy: hasLegacyAlignmentContext(existing),
    }))
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(hook.result.current.effectiveBindings[0].source).toBe('legacy')
    expect(metadata).not.toHaveBeenCalled()
    hook.unmount()
  })
  it('reads the station document before freezing a binding on a cold start', async () => {
    // the station fit only exists once the boot load lands – freezing before it froze «none»
    let landed = false
    loaded.mockImplementation(() => landed)
    load.mockImplementation(async () => { landed = true; return {} })
    legacy.mockImplementation(() => (landed ? knownLegacy : null))
    metadata.mockResolvedValue({ alignments: [] })
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(load).toHaveBeenCalled()
    expect(hook.result.current.effectiveBindings[0]).toMatchObject({ source: 'legacy', georef: knownLegacy })
    hook.unmount()
  })
  it('stays unbound while the station document is unknown, and binds once it lands', async () => {
    // the read failed and nothing is cached: binding now would freeze «none» for the whole Einsatz
    let landed = false
    let notify = () => {}
    loaded.mockImplementation(() => landed)
    load.mockResolvedValue({})
    subscribe.mockImplementation((fn: () => void) => { notify = fn; return () => {} })
    legacy.mockImplementation(() => (landed ? knownLegacy : null))
    metadata.mockResolvedValue({ alignments: [] })
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(load).toHaveBeenCalled())
    expect(onBind).not.toHaveBeenCalled()
    landed = true
    act(() => notify())
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(hook.result.current.effectiveBindings[0]).toMatchObject({ source: 'legacy', georef: knownLegacy })
    hook.unmount()
  })
  it('keeps the legacy fit when ink arrives on the sheet while the approval is being asked', async () => {
    legacy.mockReturnValue(knownLegacy)
    let answer = (_: unknown) => {}
    metadata.mockImplementation(() => new Promise((r) => { answer = r }))
    const props = { legacyPlanIds: new Set<string>() }
    const hook = renderHook(({ legacyPlanIds }) => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds }), { initialProps: props })
    await waitFor(() => expect(metadata).toHaveBeenCalled())
    hook.rerender({ legacyPlanIds: new Set(['modul2']) }) // somebody draws on Modul 2 meanwhile
    answer({ alignments: [{ id: 9, page: 0, aspect: 1.6, approved_at: '2026-09-08', pairs: [] }] })
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(hook.result.current.effectiveBindings[0]).toMatchObject({ source: 'legacy', georef: knownLegacy })
    hook.unmount()
  })
  it('…also when its own answer was in and another sheet\'s was still out', async () => {
    legacy.mockReturnValue(knownLegacy)
    near.mockResolvedValue({ objects: [{ ...object, plans: [object.plans[0], { ...object.plans[0], id: 'plan:house:modul6', module: 'modul6', title: 'Modul 6' }] }], fresh: true })
    const floors = [{ page: 0, index: 0, name: 'EG' }]
    const approved = { alignments: [{ id: 9, page: 0, aspect: 1.6, approved_at: '2026-09-08', pairs: [] }], floors, page_count: 1 }
    let late = (_: unknown) => {}
    metadata.mockImplementation((id: string) => (id === 'plan:house:modul2' ? Promise.resolve(approved) : new Promise((r) => { late = r })))
    const hook = renderHook(({ legacyPlanIds }) => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds }), { initialProps: { legacyPlanIds: new Set<string>() } })
    await waitFor(() => expect(metadata).toHaveBeenCalledWith('plan:house:modul6', 4))
    hook.rerender({ legacyPlanIds: new Set(['modul2']) })
    late(approved)
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    const [m2, m6] = ['modul2', 'modul6'].map((id) => hook.result.current.effectiveBindings.find((b) => b.planId === id))
    expect(m2).toMatchObject({ source: 'legacy', georef: knownLegacy, floors })
    expect(m2).not.toHaveProperty('pageCount')
    expect(m6).toMatchObject({ source: 'approved', pageCount: 1 })
    hook.unmount()
  })
})

// A one-page floor pack bakes its symbols through its storey drawings (floorPackBinding ·
// joinedDrawings), and only the revision's page count says that it has one page.
// 24.12.2026: while this is open «Gebäude» offers no outline – picked now, it would keep the storeys out
describe('whether the building has storeys', () => {
  /** an answer that comes when the test says so */
  const later = <T,>() => { let come = (_: T) => {}; return { answer: new Promise<T>((done) => { come = done }), come: (v: T) => act(async () => come(v)) } }

  it('is open again while a corrected Einsatzort is looked up', async () => {
    near.mockResolvedValue({ objects: [], fresh: true })
    const hook = renderHook((address: string) => useObjectPlans({ ...incident, address }, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }), { initialProps: 'Feldweg 1' })
    await waitFor(() => expect(hook.result.current.storeysUnknown).toBe(false))
    const next = later<{ objects: ObjectWithPlans[]; fresh: boolean }>()
    near.mockReturnValue(next.answer)
    hook.rerender('Feldweg 2')
    expect(hook.result.current.storeysUnknown).toBe(true)
    await next.come({ objects: [], fresh: true })
    expect(hook.result.current.storeysUnknown).toBe(false)
    hook.unmount()
  })

  it('is open while a sheet that was bound without floors is asked again, and that once', async () => {
    const bindings = [inheritPlanBinding({ id: 'object:house:plan:modul2', objectId: 'house', planId: 'modul2', datasetId: 'plan:house:modul2', planVersion: 4, title: 'Modul 2' }, undefined, null, false)]
    const asked = later<unknown>()
    metadata.mockReturnValue(asked.answer)
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(metadata).toHaveBeenCalled())
    expect(hook.result.current.storeysUnknown).toBe(true)
    await asked.come({ alignments: [], floors: [{ page: 0, index: 0, name: 'EG' }], page_count: 1 })
    expect(hook.result.current.storeysUnknown).toBe(false)
    expect(hook.result.current.effectiveBindings[0].floors).toHaveLength(1)
    hook.unmount()
  })

  // another tablet's binding, without floors, arrives while this one still asks for its other sheets:
  // the pass starts over, and its answer must not count as heard
  it('is open until a sheet bound elsewhere meanwhile has been asked here', async () => {
    const [plan] = object.plans
    near.mockResolvedValue({ objects: [{ ...object, plans: [plan, { ...plan, id: 'plan:house:modul6', module: 'modul6', title: 'Modul 6' }] }], fresh: true })
    const second = later<unknown>()
    metadata.mockImplementation((id: string) => (id === 'plan:house:modul6' ? second.answer : Promise.resolve({ alignments: [], floors: [{ page: 0, index: 0, name: 'EG' }], page_count: 1 })))
    const legacyPlanIds = new Set<string>()
    const elsewhere = [inheritPlanBinding({ id: 'object:house:plan:modul2', objectId: 'house', planId: 'modul2', datasetId: 'plan:house:modul2', planVersion: 4, title: 'Modul 2' }, undefined, null, false)]
    const hook = renderHook((bindings: IncidentPlanBinding[]) => useObjectPlans(incident, center, noop, undefined, noop, { bindings, onBind, legacyPlanIds }), { initialProps: noBindings })
    await waitFor(() => expect(metadata).toHaveBeenCalledTimes(2))
    hook.rerender(elsewhere)
    expect(hook.result.current.storeysUnknown).toBe(true)
    await waitFor(() => expect(hook.result.current.effectiveBindings.find((b) => b.planId === 'modul2')?.floors).toHaveLength(1))
    await second.come({ alignments: [], floors: [], page_count: 1 })
    await waitFor(() => expect(hook.result.current.storeysUnknown).toBe(false))
    hook.unmount()
  })

  it('is not held open by Modul 1, which never has any', async () => {
    near.mockResolvedValue({ objects: [{ ...object, plans: [{ ...object.plans[0], id: 'plan:house:modul1', module: 'modul1', title: 'Modul 1' }] }], fresh: true })
    metadata.mockReturnValue(new Promise(() => {}))
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    await waitFor(() => expect(hook.result.current.storeysUnknown).toBe(false))
    hook.unmount()
  })

  it('a sheet that binds with its answer is not asked a second time', async () => {
    metadata.mockResolvedValue({ alignments: [], floors: [], page_count: 1 })
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(hook.result.current.storeysUnknown).toBe(false))
    await act(async () => {})
    expect(metadata).toHaveBeenCalledTimes(1)
    hook.unmount()
  })
})

describe('the page count of a floor pack', () => {
  const floors = [{ page: 0, index: 0, name: 'EG' }, { page: 0, index: 1, name: '1. OG' }]
  const approval = { id: 1, page: 0, aspect: 1.6, approved_at: '2026-12-01', pairs: knownLegacy.pairs }

  it('is frozen with the floors when the sheet binds', async () => {
    metadata.mockResolvedValue({ alignments: [approval], floors, page_count: 1 })
    const legacyPlanIds = new Set<string>()
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds }))
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(onBind.mock.calls[0][0][0]).toMatchObject({ planId: 'modul2', floors, pageCount: 1 })
    hook.unmount()
  })

  it('is never Modul 1’s: that is the overview, whatever its PDF is tagged with', async () => {
    metadata.mockResolvedValue({ alignments: [approval], floors, page_count: 1 })
    near.mockResolvedValue({ objects: [{ ...object, plans: ['modul1', 'modul6'].map((module) => ({ ...object.plans[0], id: `plan:house:${module}`, module, title: module })) }], fresh: true })
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: noBindings, onBind, legacyPlanIds: new Set() }))
    await waitFor(() => expect(hook.result.current.effectiveBindings).toHaveLength(2))
    await act(async () => {}) // …nor asked for again once it is bound without
    expect(hook.result.current.effectiveBindings.filter((b) => b.floors).map((b) => b.planId)).toEqual(['modul6'])
    hook.unmount()
  })

  it('stays away from a sheet that was bound before the station published its floors', async () => {
    metadata.mockResolvedValue({ alignments: [approval], floors, page_count: 1 })
    const bindings = [inheritPlanBinding({
      id: 'object:house:plan:modul2', objectId: 'house', planId: 'modul2', datasetId: 'plan:house:modul2', planVersion: 4, title: 'Modul 2',
    }, approval, null, false)]
    const legacyPlanIds = new Set<string>()
    const hook = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings, onBind, legacyPlanIds }))
    await waitFor(() => expect(onBind).toHaveBeenCalled())
    expect(onBind.mock.calls[0][0][0]).toMatchObject({ planId: 'modul2', floors })
    expect(onBind.mock.calls[0][0][0]).not.toHaveProperty('pageCount')
    hook.unmount()
  })
})

describe('a module the catalogue hides behind the Gebäude', () => {
  it('disappears from the rail once the object has a floor pack, and stays without one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ modules: [{ id: 'modul2', code: 'M2', hideWhenGebaeude: true }] }), { status: 200, headers: { 'content-type': 'application/json' } })))
    const { loadDeploymentConfig } = await import('./deploymentConfig')
    await loadDeploymentConfig()
    const sheet = { id: 'object:house:plan:modul2', objectId: 'house', planId: 'modul2', datasetId: 'plan:house:modul2', planVersion: 3, title: 'Modul 2' }
    const approval = { id: 1, aspect: 1.6, approved_at: '2026-09-14', pairs: knownLegacy.pairs }
    const withPack = [inheritPlanBinding(sheet, approval, null, false, [{ page: 0, index: 0, name: null }])]
    const withoutPack = [inheritPlanBinding(sheet, approval, null, false)]
    const a = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: withPack, onBind, legacyPlanIds: new Set<string>() }))
    await waitFor(() => expect(a.result.current.resolvedPlanDocs.some((p) => p.id === 'osm' || p.id === 'tafel')).toBe(true))
    await waitFor(() => expect(a.result.current.activeObjectId).toBe('house'))
    expect(a.result.current.resolvedPlanDocs.some((p) => p.id === 'modul2')).toBe(false)
    a.unmount()
    const b = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: withoutPack, onBind, legacyPlanIds: new Set<string>() }))
    await waitFor(() => expect(b.result.current.resolvedPlanDocs.some((p) => p.id === 'modul2')).toBe(true))
    b.unmount()
    // the stack still shows the storeys of the building before the Einsatzort was corrected
    const castle = inheritPlanBinding({ ...sheet, id: 'object:castle:plan:modul2', objectId: 'castle', datasetId: 'plan:castle:modul2' }, approval, null, false, [{ page: 0, index: 0, name: null }])
    const building: BuildingDoc = { ring: [], ringAspect: 1.6, floors: [0], pack: { bindingId: castle.id, aspect: 1.6 } }
    const c = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: [...withPack, castle], onBind, legacyPlanIds: new Set<string>(), building }))
    await waitFor(() => expect(c.result.current.activeObjectId).toBe('house'))
    expect(c.result.current.resolvedPlanDocs.some((p) => p.id === 'modul2')).toBe(true)
    c.unmount()
    // …or an outline somebody picked before
    const outline: BuildingDoc = { ring: [], ringAspect: 1, floors: [0] }
    const d = renderHook(() => useObjectPlans(incident, center, noop, undefined, noop, { bindings: withPack, onBind, legacyPlanIds: new Set<string>(), building: outline }))
    await waitFor(() => expect(d.result.current.activeObjectId).toBe('house'))
    expect(d.result.current.resolvedPlanDocs.some((p) => p.id === 'modul2')).toBe(true)
    d.unmount()
    vi.unstubAllGlobals()
  })
})

// sweep 25.11.2026 #7: another tablet picks object B; if B cannot be loaded HERE, the plans of the
// object picked before (A) must not stay on the rail while the Einsatz points at B
describe('a picked object that fails to load', () => {
  it('drops the object held before, back to the auto-surfaced one', async () => {
    const picked: ObjectWithPlans = {
      ...object, id: 'a', name: 'A',
      plans: [{ ...object.plans[0], id: 'plan:a:modul1', object_id: 'a', module: 'modul1', title: 'Modul 1' }],
    }
    getObject.mockImplementation(async (id: string) => { if (id === 'a') return picked; throw new Error('unreachable') })
    const hook = renderHook(({ pick }) => useObjectPlans(incident, center, noop, pick, noop), { initialProps: { pick: 'a' } })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('a'))
    expect(hook.result.current.backendPlans.modul1).toBeTruthy()
    hook.rerender({ pick: 'b' })
    await waitFor(() => expect(hook.result.current.plansSettled).toBe(true))
    expect(hook.result.current.activeObjectId).toBe('house')
    expect(hook.result.current.backendPlans.modul1).toBeUndefined()
    hook.unmount()
  })
})

// UX sweep 29.11.2026, commit.4: an object switch swaps the plans of every module, so it acts and
// is one ↶ step (the picker's ask went) – for a pick and for «Automatisch: nächstes Objekt» alike,
// guarded against a pick made elsewhere since.
describe('an object switch on the ↶ timeline', () => {
  const school: ObjectWithPlans = {
    ...object, id: 'school', name: 'School',
    plans: [{ ...object.plans[0], id: 'plan:school:modul2', object_id: 'school' }],
  }
  function switching() {
    const history = createUndoTimeline()
    const onPick = vi.fn()
    const onActivePlan = vi.fn()
    const hook = renderHook(({ pick }) => useObjectPlans(incident, center, onActivePlan, pick, onPick, undefined, history),
      { initialProps: { pick: undefined as string | undefined } })
    // the parent's synced slice follows each pick, as IncidentWorkspace's does
    onPick.mockImplementation((id?: string) => hook.rerender({ pick: id }))
    return { history, onPick, onActivePlan, hook }
  }

  it('a pick is one step: ↶ goes back to the auto-surfaced object, ↷ picks again', async () => {
    const { history, onPick, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    act(() => hook.result.current.pickObject(school))
    expect(onPick).toHaveBeenLastCalledWith('school')
    expect(hook.result.current.activeObjectId).toBe('school')
    expect(history.peekUndo()?.label).toBe(appConfig.copy.whiteboard.objectSwitched)
    act(() => { history.undo() })
    expect(onPick).toHaveBeenLastCalledWith(undefined)
    expect(hook.result.current.activeObjectId).toBe('house')
    act(() => { history.redo() })
    expect(onPick).toHaveBeenLastCalledWith('school')
    expect(hook.result.current.activeObjectId).toBe('school')
    hook.unmount()
  })

  it('«Automatisch: nächstes Objekt» is one step too, and re-picking the same object writes none', async () => {
    const { history, onPick, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    act(() => hook.result.current.pickObject(school))
    act(() => hook.result.current.pickObject(school))
    act(() => hook.result.current.resetObject())
    expect(hook.result.current.activeObjectId).toBe('house')
    act(() => { history.undo() })
    expect(onPick).toHaveBeenLastCalledWith('school')
    act(() => { history.undo() })
    expect(hook.result.current.activeObjectId).toBe('house')
    expect(history.canUndo()).toBe(false)
    hook.unmount()
  })

  it('keeps the picked object on the device for the next slow opening', async () => {
    const { hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    act(() => hook.result.current.pickObject(school))
    expect(keep).toHaveBeenCalledWith(school)
    hook.unmount()
  })

  it('↶ back to a pick shown from the device\'s copy loads it again, never the copy as confirmed', async () => {
    const { history, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    getObject.mockReturnValue(new Promise(() => {}))
    held.mockResolvedValue({ ...object, id: 'b', name: 'B' })
    hook.rerender({ pick: 'b' })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('b'), { timeout: 3_000 })
    act(() => hook.result.current.pickObject(school))
    getObject.mockClear()
    act(() => { history.undo() })
    expect(hook.result.current.activeObjectId).toBe('house')
    expect(getObject).toHaveBeenCalledWith('b')
    hook.unmount()
  })

  it('goes back to the SAVED pick, also while its plans still load here', async () => {
    const { history, onPick, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    getObject.mockReturnValue(new Promise(() => {})) // another device's pick B, not loaded here yet
    hook.rerender({ pick: 'b' })
    act(() => hook.result.current.pickObject(school))
    act(() => { history.undo() })
    expect(onPick).toHaveBeenLastCalledWith('b')
    expect(hook.result.current.activeObjectId).toBe('house') // not the School taken back
    hook.unmount()
  })

  it('a pick of the saved object it had not loaded yet shows its plans, without a step', async () => {
    const { history, onPick, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    let fail!: (e: Error) => void
    getObject.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    hook.rerender({ pick: 'school' }) // saved elsewhere, still loading here
    onPick.mockClear()
    act(() => hook.result.current.pickObject(school))
    expect(hook.result.current.activeObjectId).toBe('school')
    expect(onPick).not.toHaveBeenCalled()
    expect(history.canUndo()).toBe(false)
    // …and the load failing afterwards keeps the plans the picker handed over
    await act(async () => { fail(new Error('offline')) })
    expect(hook.result.current.activeObjectId).toBe('school')
    hook.unmount()
  })

  // review of #893: re-selecting the object already shown refreshes its plans and jumps to its
  // first module (as before the ↶ step) – without a synced write or a step
  it('re-selecting the loaded object applies the picker\'s plans and jumps, with no write', async () => {
    const { history, onPick, onActivePlan, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    act(() => hook.result.current.pickObject(school))
    onPick.mockClear(); onActivePlan.mockClear()
    const fresher = { ...school, plans: [...school.plans, { ...school.plans[0], id: 'plan:school:modul1', module: 'modul1', title: 'Modul 1' }] }
    act(() => hook.result.current.pickObject(fresher))
    expect(hook.result.current.backendPlans.modul1).toBeTruthy()
    expect(onActivePlan).toHaveBeenCalledOnce() // the jump to its first module, as every pick
    expect(onPick).not.toHaveBeenCalled()
    act(() => { history.undo() })
    expect(history.canUndo()).toBe(false) // still the one step of the first pick
    hook.unmount()
  })

  // review of #893: the detail load of a saved pick may answer from an older cache after the
  // picker handed over this very object – the picker's plans stay
  it('a pending load that settles after a same-object pick keeps the picker\'s plans', async () => {
    const { hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    let answer!: (o: ObjectWithPlans) => void
    getObject.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    hook.rerender({ pick: 'school' })
    act(() => hook.result.current.pickObject(school))
    await act(async () => { answer({ ...school, plans: [{ ...school.plans[0], id: 'plan:school:modul7', module: 'modul7' }] }) })
    expect(hook.result.current.backendPlans.modul2).toBeTruthy()
    expect(hook.result.current.backendPlans.modul7).toBeUndefined()
    hook.unmount()
  })

  // Sol re-check of #893: the switch – and its ↶ – end a pairing armed for one of the old sheets,
  // also where the Plan is not mounted (a phone on the Karte)
  it('a switch and its ↶ end a «Karte verknüpfen» pairing of the old sheets', async () => {
    const { history, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    startGeorefMode('modul2', 1.4, { storageKey: 'object:house:plan:modul2' })
    act(() => hook.result.current.pickObject(school))
    expect(georefSnapshot().planId).toBeNull()
    startGeorefMode('modul2', 1.4, { storageKey: 'object:school:plan:modul2' })
    act(() => { history.undo() })
    expect(georefSnapshot().planId).toBeNull()
    hook.unmount()
  })

  it('writes nothing back over a pick made elsewhere since', async () => {
    const { history, onPick, hook } = switching()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    act(() => hook.result.current.pickObject(school))
    getObject.mockResolvedValue({ ...object, id: 'other', name: 'Other' })
    hook.rerender({ pick: 'other' }) // another device's pick, arrived through the blob
    onPick.mockClear()
    act(() => { history.undo() })
    expect(onPick).not.toHaveBeenCalled()
    hook.unmount()
  })
})

// 23.12.2026: the pin moved to the corrected address, the plans stayed those of the old building
describe('a corrected Einsatzort', () => {
  const school: ObjectWithPlans = { ...object, id: 'school', name: 'School', plans: object.plans.map((p) => ({ ...p, id: 'plan:school:modul6', module: 'modul6', title: 'Modul 6' })) }
  const mount = (picked?: string) => renderHook(({ at }) => useObjectPlans(at, center, noop, picked, noop), { initialProps: { at: incident } })

  it('surfaces the plans of the new building and ends a pairing of the old sheets', async () => {
    const hook = mount()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    startGeorefMode('modul2', 1.4, { storageKey: 'object:house:plan:modul2' })
    hook.rerender({ at: { ...incident } }) // another fact of the Einsatz changed
    expect(near).toHaveBeenCalledTimes(1)
    near.mockResolvedValue({ objects: [school], fresh: true })
    hook.rerender({ at: { ...incident, address: 'Schulweg 2' } })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('school'))
    expect(Object.keys(hook.result.current.backendPlans)).toEqual(['modul6'])
    expect(georefSnapshot().planId).toBeNull()
    hook.unmount()
  })

  it('without an answer of the server: asks again once it is back, and then no more', async () => {
    const backAgain = () => act(async () => { noteUnreached(); noteAnswered() })
    const hook = mount()
    await backAgain() // another request failed while the first lookup runs
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    expect(near).toHaveBeenCalledTimes(1)
    near.mockResolvedValue({ objects: [], fresh: false })
    hook.rerender({ at: { ...incident, address: 'Schulweg 2' } })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBeUndefined())
    near.mockResolvedValue({ objects: [school], fresh: true })
    await backAgain()
    expect(hook.result.current.activeObjectId).toBe('school')
    expect(near).toHaveBeenCalledTimes(3)
    await backAgain()
    expect(near).toHaveBeenCalledTimes(3)
    hook.unmount()
  })

  it('…and as long as there is none, the old building stays out of it', async () => {
    const hook = mount()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    near.mockResolvedValue({ objects: [], fresh: false })
    hook.rerender({ at: { ...incident, address: 'Schulweg 2' } })
    await waitFor(() => expect(hook.result.current.shownBuilding).toBeNull())
    await act(async () => { noteUnreached(); noteAnswered() })
    expect(near).toHaveBeenCalledTimes(3)
    expect(hook.result.current.shownBuilding).toBeNull()
    hook.unmount()
  })

  it('refused by the server: no plans rather than the old building\'s', async () => {
    const hook = mount()
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    near.mockRejectedValueOnce(new Error('500'))
    hook.rerender({ at: { ...incident, address: 'Schulweg 2' } })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBeUndefined())
    hook.unmount()
  })

  it('the server came back while the lookup still read the cache: asks once more', async () => {
    let cached = (_: unknown) => {}
    near.mockReturnValueOnce(new Promise((r) => { cached = r }))
    const hook = mount()
    noteUnreached(); noteAnswered()
    await act(async () => { cached({ objects: [], fresh: false }) })
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('house'))
    expect(near).toHaveBeenCalledTimes(2)
    hook.unmount()
  })

  it('leaves the object picked by hand, and its pairing', async () => {
    getObject.mockResolvedValue({ ...object, id: 'picked', name: 'Picked' })
    const hook = mount('picked')
    await waitFor(() => expect(hook.result.current.activeObjectId).toBe('picked'))
    startGeorefMode('modul2', 1.4, { storageKey: 'object:picked:plan:modul2' })
    near.mockResolvedValue({ objects: [school], fresh: true })
    hook.rerender({ at: { ...incident, address: 'Schulweg 2' } })
    await waitFor(() => expect(near).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(hook.result.current.activeObjectId).toBe('picked')
    expect(georefSnapshot().planId).toBe('modul2')
    hook.unmount()
  })
})
