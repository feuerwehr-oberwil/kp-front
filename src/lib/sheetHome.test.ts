// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { stackPackBinding } from './buildingPackBinding'
import { chipSheet, markerSite } from './placedTrupps'
import { fitSimilarity } from './georef'
import type { IncidentPlanBinding } from './incidentPlanBindings'
import { mergeWorkspace } from './mergeWorkspace'
import { nameBuildings, objectPlanGeorefKey, seatBoard, type ShownBuilding } from './sheetHome'
import type { PlanFit, TacticalObject } from './tacticalObjects'
import { planGhostTrails, reconcileGhostTrails, trailSources } from './truppTrails'
import { useGeorefFits } from './useGeorefFits'
import { otherBuildingDoc } from './useObjectPlans'
import { useObjectStore } from './useObjectStore'
import { deriveInitial, sanitizeWorkspace } from './workspace'
import type { BoardAnno, BuildingDoc } from '../types'

/* «Modul 1» is a slot every building fills (23.12.2026): a corrected address put the school's plan
 * under the marks drawn on the castle's, and the bake then carried them to the school on the Lage. */

const fitAt = (lng: number): PlanFit => ({
  aspect: 1,
  fit: fitSimilarity([{ plan: { x: 0, y: 0 }, lngLat: { lng, lat: 47.5 } }, { plan: { x: 1, y: 0 }, lngLat: { lng: lng + 0.001, lat: 47.5 } }], 1)!,
})
const CASTLE = fitAt(7.5), SCHOOL = fitAt(7.6)
const note = (id: string, over: Partial<BoardAnno> = {}): BoardAnno => ({ id, kind: 'text', x: 0.5, y: 0.5, text: id, ...over })
const onCastle = 'object:castle:plan:modul1'

// the station's own alignment of the castle's Modul 1; the other sheets have none
vi.mock('./stationPlanScale', async (load) => ({
  ...(await load<typeof import('./stationPlanScale')>()),
  georefForPlan: (key: string) => (key.endsWith(onCastle) ? { pairs: [{ plan: { x: 0, y: 0 }, lngLat: { lng: 7.5, lat: 47.5 } }, { plan: { x: 1, y: 0 }, lngLat: { lng: 7.501, lat: 47.5 } }] } : null),
}))

/** the store of a device that shows one building after another, each with its own fit */
const device = (init: TacticalObject[] = []) => {
  const fits = new Map<string, PlanFit>()
  const hook = renderHook(({ shown }: { shown: ShownBuilding }) =>
    useObjectStore(init, false, { shownBuilding: shown, getFits: () => fits, defaultLayer: 'taktisch', fitsVersion: 0 }),
  { initialProps: { shown: undefined as ShownBuilding } })
  const show = (shown: ShownBuilding) => {
    fits.clear()
    if (shown) fits.set('modul1', shown === 'castle' ? CASTLE : SCHOOL)
    hook.rerender({ shown })
    act(() => { hook.result.current.rebake() })
  }
  const draw = (id: string) => act(() => hook.result.current.setBoard((b) => ({ ...b, modul1: [...(b.modul1 ?? []), note(id)] })))
  return { store: () => hook.result.current, show, draw }
}
const ids = (annos: BoardAnno[] | undefined) => (annos ?? []).map((a) => a.id)

describe('a mark stands on its own building’s Modul 1', () => {
  it('leaves the sheet and keeps its place on the Karte when another building is shown – and comes back', () => {
    const d = device()
    d.show('castle')
    d.draw('n1')
    const place = d.store().doc.entities[0].coord
    const stored = d.store().storedObjects
    d.show('school')
    expect(d.store().board.modul1).toBeUndefined()
    expect(ids(d.store().board[onCastle])).toEqual(['n1'])
    expect(d.store().doc.entities[0].coord).toEqual(place)
    // showing another building writes nothing: two devices that differ never rewrite each other
    expect(d.store().storedObjects).toBe(stored)
    d.draw('n2')
    expect(d.store().storedObjects.map((o) => [o.id, o.sheet?.planId, o.sheet?.objectId])).toEqual([['n1', 'modul1', 'castle'], ['n2', 'modul1', 'school']])
    d.show('castle')
    expect(ids(d.store().board.modul1)).toEqual(['n1'])
    expect(d.store().doc.entities.find((e) => e.id === 'n1')?.coord).toEqual(place)
  })

  it('an edit, a ↶ and a hand on the Karte reach it while the other building is shown', () => {
    const d = device()
    d.show('castle')
    d.draw('n1')
    d.show('school')
    const label = (text: string) => act(() => d.store().commit((doc) => ({ ...doc, entities: doc.entities.map((e) => ({ ...e, label: text })) })))
    label('Hydrant')
    expect(d.store().storedObjects[0].sheet).toMatchObject({ planId: 'modul1', objectId: 'castle', anno: { text: 'Hydrant' } })
    act(() => { d.store().undo() })
    expect(d.store().storedObjects[0].sheet).toMatchObject({ planId: 'modul1', objectId: 'castle', anno: { text: 'n1' } })
    // «last hand-placement owns the truth»: dragged on the Karte it is the Karte's, as ever
    act(() => d.store().commit((doc) => ({ ...doc, entities: doc.entities.map((e) => ({ ...e, coord: [7.55, 47.5] as [number, number] })) })))
    expect(d.store().storedObjects[0].sheet).toBeUndefined()
  })

  it('no building at the corrected address: not on the Umrisse’s sheets either; not known yet: as before', () => {
    const d = device([{ id: 'n1', sheet: { planId: 'modul1', objectId: 'castle', anno: note('n1') } }])
    expect(ids(d.store().board.modul1)).toEqual(['n1'])
    d.show(null)
    expect(d.store().board.modul1).toBeUndefined()
  })
})

describe('a write that ends after another building came up (a half-drawn line settles on the switch)', () => {
  const onSchool: TacticalObject = { id: 's1', sheet: { planId: 'modul1', objectId: 'school', anno: note('s1') } }
  const line = note('line', { kind: 'draw', pts: [[0.1, 0.1, 0], [0.2, 0.2, 0]] })

  it.each(['school', undefined, null] as ShownBuilding[])('stays on the castle’s sheet, and the shown one keeps its marks (%s)', (shown) => {
    const d = device([onSchool])
    d.show('castle')
    d.draw('n1')
    const sheet = { planId: 'modul1', shown: 'castle', annos: d.store().board.modul1 }
    d.show(shown)
    act(() => d.store().writeSheet(sheet, [...sheet.annos, line]))
    expect(d.store().storedObjects.map((o) => [o.id, o.sheet?.planId, o.sheet?.objectId])).toEqual([['s1', 'modul1', 'school'], ['n1', 'modul1', 'castle'], ['line', 'modul1', 'castle']])
    // …and a removal that waited for its question reads the castle's sheet, not the one that came up
    const now = d.store().sheetNow(sheet)
    expect(ids(now)).toEqual(expect.arrayContaining(['n1', 'line']))
    act(() => d.store().writeSheet(sheet, now.filter((a) => a.id !== 'n1')))
    expect(d.store().storedObjects.map((o) => [o.id, o.sheet?.objectId])).toEqual([['s1', 'school'], ['line', 'castle']])
  })
})

describe('what is saved and merged', () => {
  const at = (id: string, objectId?: string, over: Partial<BoardAnno> = {}): TacticalObject => ({ id, sheet: { planId: 'modul1', ...(objectId ? { objectId } : {}), anno: note(id, over) } })
  const bound = (objectId: string) => ({ id: `object:${objectId}:plan:modul1`, objectId, planId: 'modul1' }) as IncidentPlanBinding

  it('a mark from before names the one building whose Modul 1 this Einsatz opened – with two it stays open', () => {
    expect(nameBuildings([at('n1')], [bound('castle')])[0].sheet?.objectId).toBe('castle')
    expect(nameBuildings([at('n1')], [bound('castle'), bound('school')])[0].sheet?.objectId).toBeUndefined()
    const { ws } = sanitizeWorkspace({ objects: [at('n1', 'castle')], planBindings: [bound('castle'), bound('school')] })
    expect(deriveInitial(ws, 'i1', {}).objects[0].sheet?.objectId).toBe('castle') // …and a named one is kept
  })

  it('a merge does not read the name alone as an edit, and keeps it when an older build dropped it', () => {
    const merged = (base: TacticalObject[], mine: TacticalObject[], theirs: TacticalObject[]) => mergeWorkspace({ objects: base }, { objects: mine }, { objects: theirs }).objects
    const report = vi.fn()
    expect(merged([at('n1')], [at('n1', 'castle')], [at('n1', undefined, { x: 0.2 })])).toEqual([at('n1', 'castle', { x: 0.2 })])
    mergeWorkspace({ objects: [at('n1')] }, { objects: [at('n1', 'castle')] }, { objects: [at('n1', undefined, { x: 0.2 })] }, undefined, undefined, { onFormConflict: report })
    expect(report).not.toHaveBeenCalled()
  })

  it('the Gebäude goes with its first mark: a stack another device swapped in the meantime does not get it', () => {
    const stack = (objectId: string) => ({ ring: [], ringAspect: 1, floors: [0], pack: { aspect: 1, bindingId: objectPlanGeorefKey(objectId, 'modul6') } }) as BuildingDoc
    const door: TacticalObject = { id: 'g1', sheet: { planId: 'gebaeude', anno: note('g1') } }
    const side = (building: BuildingDoc | null, objects: TacticalObject[] = []) => ({ building, objects })
    const kept = (base: object, mine: object, theirs: object) => (mergeWorkspace({ ...base }, { ...mine }, { ...theirs }).building as BuildingDoc | null)?.pack?.bindingId
    const castle = side(stack('castle')), marked = side(stack('castle'), [door]), school = side(stack('school'))
    expect(kept(castle, marked, school)).toBe('object:castle:plan:modul6')
    expect(kept(castle, school, marked)).toBe('object:castle:plan:modul6')
    expect(kept(castle, side(null), marked)).toBe('object:castle:plan:modul6')
    // nobody drew on it, or it was replaced under its marks (by hand): the swap stands
    expect(kept(castle, castle, school)).toBe('object:school:plan:modul6')
    expect(kept(marked, marked, side(stack('school'), [door]))).toBe('object:school:plan:modul6')
  })

  it('a Wiedergabe files the recorded marks under their building too', () => {
    const board = { modul1: [note('n1'), note('n2')], tafel: [note('t1')] }
    const seat = seatBoard(board, [at('n1', 'castle'), at('n2', 'school')], 'school')
    expect([ids(seat.modul1), ids(seat[onCastle]), ids(seat.tafel)]).toEqual([['n2'], ['n1'], ['t1']])
  })
})

describe('a Trupp and its Spur on the other building’s sheet', () => {
  const chip: TacticalObject = { id: 'c1', sheet: { planId: onCastle, objectId: 'castle', anno: note('c1', { kind: 'resource', trail: [{ x: 0.1, y: 0.1, t: '2026-12-23T10:00:00Z' }] }) } }

  it('the Trupp keeps naming the module, and its chip is found on the castle’s sheet', () => {
    expect(markerSite('c1', [chip])).toEqual({ kind: 'plan', planId: 'modul1', annoId: 'c1' })
    expect(chipSheet({ modul1: [note('x')], [onCastle]: [chip.sheet!.anno] }, 'modul1', 'c1')).toBe(onCastle)
    expect(chipSheet({ modul1: [] }, 'modul1', 'gone')).toBe('modul1')
  })

  it('the Spur it leaves is drawn on the castle’s Modul 1 only', () => {
    const [ghost] = reconcileGhostTrails([], trailSources([chip], () => false, () => 1), [], '2026-12-23T11:00:00Z')
    expect(planGhostTrails([ghost], 'modul1', 'castle')).toHaveLength(1)
    expect(planGhostTrails([ghost], onCastle, 'school')).toHaveLength(1)
    expect(planGhostTrails([ghost], 'modul1', 'school')).toHaveLength(0)
  })
})

describe('an untouched Gebäude follows the shown building', () => {
  const pack: BuildingDoc = { ring: [], ringAspect: 1, floors: [0], pack: { aspect: 1, bindingId: 'object:castle:plan:modul6' } }
  const castlePack = { id: 'object:castle:plan:modul6', objectId: 'castle', planId: 'modul6', datasetId: 'c6', planVersion: 1, page: 0, title: 'Schloss – Pläne', source: 'none', georef: { pairs: [] }, floors: [{ page: 0, index: 0, name: 'EG' }] } as IncidentPlanBinding
  const show = (building: BuildingDoc, objects: TacticalObject[], shown: ShownBuilding[], canWriteBlob = true, planBindings = [castlePack], activePlanId = 'gebaeude') => {
    const setBuilding = vi.fn(), planFitsRef = { current: new Map<string, PlanFit>() }
    const args = (s: ShownBuilding): Parameters<typeof useGeorefFits>[0] => ({
      planDocs: [otherBuildingDoc(onCastle, planBindings, 'inc')], planScale: {}, building: { ...building }, setBuilding, planBindings, activeObjectId: s, shownBuilding: s, board: {}, objects,
      rebake: () => 0, planFitsRef, fitsVersion: 0, setFitsVersion: vi.fn(), stepLabelRef: { current: null },
      histSide: { current: { log: vi.fn() } }, readOnly: true, canWriteBlob, tacticalLocked: true, replayActive: false, twinLayers: {}, twinLayerOpacity: {},
      activePlanId, liveVehicles: [], livePeople: { people: [] }, isVisible: () => true, mapEntities: [],
    })
    const h = renderHook((p) => useGeorefFits(p), { initialProps: args(undefined) })
    for (const s of shown) h.rerender(args(s))
    return { times: setBuilding.mock.calls.filter(([b]) => b === null).length, name: h.result.current.otherName, fits: [...planFitsRef.current.keys()] }
  }

  it('goes with its building, once per building shown', () => {
    expect(show(pack, [], ['castle']).times).toBe(0)
    expect(show(pack, [], ['castle', 'school']).times).toBe(1)
    expect(show(pack, [], ['castle', null]).times).toBe(1)
    // another device put the castle's back (it still shows the castle): no swapping for ever
    expect(show(pack, [], ['school', 'school']).times).toBe(1)
  })

  it('one that came up from a Modul 1 in an older Einsatz goes, too', () => {
    const slot = (planId: string) => ({ ...castlePack, id: `object:castle:plan:${planId}`, planId })
    const from = (planId: string) => ({ ...pack, pack: { aspect: 1, bindingId: `object:castle:plan:${planId}` } })
    expect(show(from('modul1'), [], ['castle'], true, [slot('modul1'), castlePack]).times).toBe(1)
    expect(stackPackBinding(null, [slot('modul1'), castlePack], 'castle')?.planId).toBe('modul6')
    expect(stackPackBinding(null, [slot('modul1')], 'castle')).toBeNull()
  })

  it('one that stays says whose storeys these are, not the name of the building at the new address', () => {
    const marked: TacticalObject[] = [{ id: 'g1', sheet: { planId: 'gebaeude', anno: note('g1') } }]
    expect(show(pack, marked, ['castle', 'school']).name).toBe('Schloss – Pläne · anderes Gebäude')
    expect(show(pack, marked, ['castle']).name).toBeNull()
    expect(show(pack, marked, [undefined]).name).toBeNull()
    // …and so does the castle's Modul 1, opened from a list; the school's own sheet does not
    const sheets = [castlePack, { ...castlePack, id: onCastle, planId: 'modul1', title: 'Schloss – Übersicht' }]
    expect(show(pack, marked, ['school'], true, sheets, onCastle).name).toBe('Schloss – Übersicht · anderes Gebäude')
    expect(show(pack, marked, ['school'], true, sheets, 'modul1').name).toBeNull()
  })

  it('another building’s sheet places its marks on the Karte only with the shape its binding froze', () => {
    const sheet = { ...castlePack, id: onCastle, planId: 'modul1' }
    expect(show(pack, [], ['school'], true, [castlePack, { ...sheet, aspect: 1.4 }]).fits).toContain(onCastle)
    expect(show(pack, [], ['school'], true, [castlePack, sheet]).fits).not.toContain(onCastle)
  })

  it('stays with a mark on it, when it was picked by hand, and for a device that may not write', () => {
    expect(show(pack, [{ id: 'g1', sheet: { planId: 'gebaeude', anno: note('g1') } }], ['school']).times).toBe(0)
    expect(show({ ring: [[0, 0]], ringAspect: 1, floors: [0] }, [], ['school']).times).toBe(0)
    expect(show(pack, [], ['school'], false).times).toBe(0)
  })
})
