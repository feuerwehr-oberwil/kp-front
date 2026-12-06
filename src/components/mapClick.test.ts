import { describe, expect, it } from 'vitest'
import type { LngLat } from '../types'
import { routeMapClick, type ClickFeature, type MapClickInput } from './mapClick'

/** a flat screen: 1° = 1000 px, no camera */
const flat = ([lng, lat]: LngLat) => ({ x: lng * 1000, y: lat * 1000 })
const click = (over: Partial<MapClickInput>): MapClickInput => ({
  at: [0.05, 0], point: { x: 50, y: 0 }, features: [], georefOn: false, picking: false,
  draft: null, placing: false, lockedIds: new Set(), ...over,
})
/** a square Fläche feature of side `s`° at the origin */
const area = (id: string, s: number, props: Record<string, unknown> = {}): ClickFeature => ({
  layer: { id: 'l-draw-fill' }, properties: { id, ...props },
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [s, 0], [s, s], [0, s]]] },
})
const lineFeature = (id: string): ClickFeature => ({ layer: { id: 'l-draw-hit' }, properties: { id }, geometry: { type: 'LineString', coordinates: [] } })

describe('routeMapClick — who owns a click', () => {
  it('the pairing mode swallows it, the coordinate picker takes it before anything under it', () => {
    const under = [area('A', 1)]
    expect(routeMapClick(click({ georefOn: true, picking: true, features: under }), flat)).toEqual({ kind: 'none' })
    expect(routeMapClick(click({ picking: true, features: under }), flat)).toEqual({ kind: 'pick', at: [0.05, 0] })
  })
})

describe('routeMapClick — a tap is the next point, never an insert (UX sweep 29.11.2026 #6)', () => {
  // the map's own line layers under the finger: the drawing being reshaped, the draft, the Messung.
  // Only their «+» midpoints insert (MapView · NewNodeHandle); the map click never does.
  const onTheLine = [lineFeature('L'), { layer: { id: 'l-draft-line' } }, { layer: { id: 'l-measure-line' } }]

  it('on the Messen path or an open draft, a tap beside a segment adds the next point', () => {
    const draft = [[0, 0], [0.1, 0], [0.1, 0.1]] as LngLat[]
    expect(routeMapClick(click({ placing: true, features: onTheLine }), flat)).toEqual({ kind: 'place', at: [0.05, 0] })
    expect(routeMapClick(click({ placing: true, draft, features: onTheLine }), flat)).toEqual({ kind: 'place', at: [0.05, 0] })
  })

  it('on a selected drawing\'s edge it selects that drawing, it does not reshape it', () => {
    expect(routeMapClick(click({ features: [lineFeature('L')] }), flat)).toEqual({ kind: 'selectDrawing', id: 'L', at: { x: 50, y: 0 } })
  })
})

describe('routeMapClick — selecting what lies under the finger', () => {
  it('the SMALLEST shape wins, a line beats any fill, and a locked one is click-through', () => {
    const big = area('big', 1), small = area('small', 0.2)
    expect(routeMapClick(click({ features: [big, small] }), flat)).toMatchObject({ kind: 'selectDrawing', id: 'small' })
    expect(routeMapClick(click({ features: [small, lineFeature('L')] }), flat)).toMatchObject({ kind: 'selectDrawing', id: 'L' })
    expect(routeMapClick(click({ features: [big, small], lockedIds: new Set(['small']) }), flat)).toMatchObject({ kind: 'selectDrawing', id: 'big' })
  })

  it('picks a locked named area as a Ziel', () => {
    const input = click({ features: [area('A', 1, { label: 'Innenhof' })], lockedIds: new Set(['A']), pickingZiel: true })
    expect(routeMapClick(input, flat)).toMatchObject({ kind: 'selectDrawing', id: 'A' })
  })

  it('picks the smallest named Ziel area under an unnamed line', () => {
    const input = click({
      features: [lineFeature('L'), area('big', 1, { label: 'Sektor' }), area('small', 0.2, { label: 'Innenhof' })], pickingZiel: true,
    })
    expect(routeMapClick(input, flat)).toMatchObject({ kind: 'selectDrawing', id: 'small' })
  })

  it('a plan twin competes by the same rule, unless its source is locked', () => {
    const twin = area('tw', 0.2, { twinKey: 'k' })
    expect(routeMapClick(click({ features: [area('big', 1), twin] }), flat)).toMatchObject({ kind: 'selectDrawing', id: 'tw' })
    expect(routeMapClick(click({ features: [area('big', 1), { ...twin, properties: { ...twin.properties, locked: true } }] }), flat))
      .toMatchObject({ kind: 'selectDrawing', id: 'big' })
  })

  it('with a placement tool armed the click places, even inside a Fläche', () => {
    expect(routeMapClick(click({ placing: true, features: [area('A', 1)] }), flat)).toEqual({ kind: 'place', at: [0.05, 0] })
  })

  it('a tap on the draft\'s last node is the second half of a double tap, not a new corner', () => {
    const draft = [[0, 0], [0.05, 0.01]] as LngLat[]
    expect(routeMapClick(click({ placing: true, draft }), flat)).toEqual({ kind: 'none' })
    expect(routeMapClick(click({ placing: true, draft, point: { x: 50, y: 40 }, at: [0.05, 0.04] }), flat)).toEqual({ kind: 'place', at: [0.05, 0.04] })
  })
})
