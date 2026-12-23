import { describe, expect, it } from 'vitest'
import { floorPackOf, joinedDrawings } from './floorPackBinding'
import { inheritPlanBinding } from './incidentPlanBindings'
import { referenceUrl, type PlanFloor } from './api/reference'
import type { GeorefPair } from './georef'
import { applyDocToObjects, bakeGeoBody, type PlanFit, type TacticalObject } from './tacticalObjects'
import { projectOnto } from './planProjection'
import type { BoardAnno, Entity, LngLat } from '../types'

// owner, 19.11.2026: a «F» in the 2. OG drawing of Modul 6 stood in the street on the Karte. The
// pack's ONE fit is measured on the reference drawing (EG); every other drawing reaches the ground
// through its join – the same building point, wherever the drawing sits on the paper.
const pairs: GeorefPair[] = [
  { plan: { x: 0.1, y: 0.8 }, lngLat: { lng: 7.555, lat: 47.511 }, kind: 'gesetzt' },
  { plan: { x: 0.9, y: 0.8 }, lngLat: { lng: 7.556, lat: 47.5117 }, kind: 'gesetzt' },
]
const sheet = { id: 'object:muster:plan:modul6', objectId: 'muster', planId: 'modul6', datasetId: 'plan:muster:modul6', planVersion: 2, title: 'Modul 6' }
const approval = { id: 1, page: 0, pairs, aspect: 1.414, approved_at: '2026-09-14' }
const c = (x0: number, y0: number, x1: number, y1: number): [number, number, number, number] => [x0, y0, x1, y1]
const at = (x: number, y: number): [number, number] => [x, y]
// the staircase: 2. OG (0.1, 0.6) = EG (0.62, 0.12); 3. OG (0.1, 0.1) = 2. OG (0.1, 0.6); the UG is
// joined to nothing. So the shifts are 2. OG (0.52, −0.48), 3. OG (0.52, 0.02), UG (0, −0.5).
const floors: PlanFloor[] = [
  { page: 0, index: 3, name: '3. OG', clip: c(0, 0, 0.5, 0.5), join: { to: 2, at: at(0.1, 0.1), there: at(0.1, 0.6) } },
  { page: 0, index: 0, name: 'EG', clip: c(0.5, 0, 1, 0.5) },
  { page: 0, index: 2, name: '2. OG', clip: c(0, 0.5, 0.5, 1), join: { to: 0, at: at(0.1, 0.6), there: at(0.62, 0.12) } },
  { page: 0, index: -1, name: 'UG', clip: c(0.5, 0.5, 1, 1) },
]
const url = referenceUrl(sheet.datasetId, sheet.planVersion)
const bound = (f: PlanFloor[], pageCount?: number | null) => inheritPlanBinding(sheet, approval, null, false, f, pageCount)
const fit = floorPackOf([bound(floors, 1)], 'muster')!.fit!
const planOf = (f: PlanFloor[]): PlanFit => ({ fit, aspect: 1.414, drawings: joinedDrawings([bound(f, 1)], url) })
const plan = planOf(floors)

const anno = (more: Partial<BoardAnno>): BoardAnno => ({ id: 'f', kind: 'symbol', symbol: 'Feuer', ...more })
const bake = (a: BoardAnno, p = plan) => bakeGeoBody({ id: 'f', sheet: { planId: 'modul6', anno: a } }, p, 'lage')
const ground = (x: number, y: number, more: Partial<BoardAnno> = {}) => bake(anno({ x, y, ...more })).entity!.coord
/** where a point of the reference drawing's frame lies on the ground */
const building = (x: number, y: number): LngLat => { const g = fit.toMap({ x, y }); return [g.lng, g.lat] }
const near = (a: LngLat, b: LngLat) => { expect(a[0]).toBeCloseTo(b[0], 9); expect(a[1]).toBeCloseTo(b[1], 9) }
const karte = (coord: LngLat, floor?: number, p = plan, more: Partial<Entity> = {}) =>
  projectOnto({ id: 'k', entity: { id: 'k', kind: 'symbol', symbol: 'Feuer', layer: 'lage', coord, floor, ...more } }, p)

describe('sheet → Karte', () => {
  it('a symbol, note and Form at the 2. OG and 3. OG staircase stand on the building\'s staircase', () => {
    const stairs = building(0.62, 0.12)
    near(ground(0.62, 0.12), stairs)
    near(ground(0.1, 0.6, { storey: 2 }), stairs)
    near(ground(0.1, 0.1, { storey: 3 }), stairs)
    near(ground(0.1, 0.6, { kind: 'text', text: 'Zugang' }), stairs)
    near(ground(0.1, 0.6, { kind: 'shape', shape: 'square' }), stairs)
  })
  it('a drawing joined to nothing lies on the reference by its corner, as on the Gebäude stack', () => {
    near(ground(0.6, 0.6), building(0.6, 0.1))
  })
  it('outside every drawing is paper: straight through the fit', () => {
    near(ground(1.01, 0.2), building(1.01, 0.2))
  })
  it('only a revision known to have ONE page: a stitched, an unknown or a floor-less one keeps its plain fit', () => {
    expect(joinedDrawings([bound(floors, 2)], url)).toBeUndefined()
    expect(joinedDrawings([bound(floors)], url)).toBeUndefined()
    expect(joinedDrawings([bound([], 1)], url)).toBeUndefined()
    expect(joinedDrawings([bound(floors, 1)], referenceUrl(sheet.datasetId, 3))).toBeUndefined()
  })
})

describe('Karte → sheet, the inverse', () => {
  it('comes back into the drawing of its storey; without a drawing of its own into the reference', () => {
    const stairs = building(0.62, 0.12)
    expect(karte(stairs, 2)!.x).toBeCloseTo(0.1); expect(karte(stairs, 2)!.y).toBeCloseTo(0.6)
    for (const storey of [0, undefined, 7]) expect(karte(stairs, storey)!.x).toBeCloseTo(0.62)
    expect(karte(stairs, undefined, plan, { floorTo: 2 })!.x).toBeCloseTo(0.1) // only «Bis» set
  })
  it('a point its own drawing cannot hold shows in the reference drawing, never in a neighbour', () => {
    // in the 2. OG's frame this is (0.08, 0.49) – inside the 3. OG drawing next to it
    const back = karte(building(0.6, 0.01), 2)!
    expect(back.x).toBeCloseTo(0.6)
    near(ground(back.x!, back.y!, { storey: 2 }), building(0.6, 0.01))
  })
  it('a point the paper shows inside ANOTHER drawing is not drawn on this sheet', () => {
    expect(karte(building(0.3, 0.3))).toBeNull()
  })
  it('two drawings with the same zero shift are still two drawings', () => {
    // a 1. OG drawn as the whole page around the EG, joined to nothing
    const nested = planOf([{ page: 0, index: 0, name: 'EG', clip: c(0, 0, 0.5, 1) }, { page: 0, index: 1, name: '1. OG' }])
    expect(karte(building(0.7, 0.5), undefined, nested)).toBeNull()
    expect(karte(building(0.7, 0.5), 1, nested)).toMatchObject({ storey: 1 })
  })
})

describe('a machine move on the Karte (live GPS, a carried placard)', () => {
  const move = (o: TacticalObject, to: LngLat) =>
    applyDocToObjects([o], { entities: [{ ...o.entity!, coord: to }], drawings: [] }, new Map([['modul6', plan]]), false)[0]
  it('keeps a 2. OG symbol in the 2. OG drawing', () => {
    const { anno: moved } = move(bake(anno({ x: 0.1, y: 0.6, storey: 2 })), building(0.63, 0.13)).sheet!
    expect(moved.x).toBeCloseTo(0.11); expect(moved.y).toBeCloseTo(0.61)
  })
  it('off its drawing it goes on over the reference, and back into its own: the next bake moves nothing', () => {
    const off = move(bake(anno({ x: 0.1, y: 0.6, storey: 2 })), building(0.6, 0.01)) // above the 2. OG drawing
    expect(off.sheet!.anno.x).toBeCloseTo(0.6)
    near(bakeGeoBody(off, plan, 'lage').entity!.coord, building(0.6, 0.01))
    expect(move(off, building(0.62, 0.12)).sheet!.anno.x).toBeCloseTo(0.1)
  })
  it('where the paper shows only another storey, the Karte takes it', () => {
    const o = move(bake(anno({ x: 0.55, y: 0.2 })), building(0.4, 0.2))
    expect(o.sheet).toBeUndefined()
    near(o.entity!.coord, building(0.4, 0.2))
  })
})
