import { describe, expect, it } from 'vitest'
import type { Drawing, Entity, LayerDef } from '../types'
import { lageGeojson, type LageGeojsonArgs } from './lageGeojson'
import { appConfig } from '../config/appConfig'

// The Karte as GeoJSON (sweep 03.12.2026, block 31): one test per object kind the Karte holds,
// what is left out, and that the file is RFC 7946 – lon/lat, closed counter-clockwise rings.

const layers: LayerDef[] = [
  { id: 'taktisch', group: 'Lage', label: 'Taktisch', icon: 'hex', visible: true },
  { id: 'fahrzeuge', group: 'Lage', label: 'Fahrzeuge', icon: 'truck', visible: true },
  { id: 'markup', group: 'Lage', label: 'Skizzen', icon: 'area', visible: true },
]
const AT: [number, number] = [7.55, 47.51]
const ent = (over: Partial<Entity>): Entity => ({ id: 'e1', kind: 'symbol', layer: 'taktisch', coord: AT, ...over })
const draw = (over: Partial<Drawing>): Drawing => ({ id: 'd1', kind: 'line', coords: [AT, [7.56, 47.52]], ...over })
const args = (over: Partial<LageGeojsonArgs>): LageGeojsonArgs => ({
  entities: [], drawings: [], layers,
  incident: { id: 'inc-1', title: 'Brand Werkhof', address: 'Hauptstrasse 1', startedAt: '2026-12-04T13:00:00.000Z' },
  exportedAt: '2026-12-04T14:30:00.000Z',
  ...over,
})
const only = (over: Partial<LageGeojsonArgs>) => {
  const { features } = lageGeojson(args(over))
  expect(features).toHaveLength(1)
  return features[0]
}

describe('lageGeojson', () => {
  it('a symbol is a Point with the Kroki legend line and its state', () => {
    const f = only({ entities: [ent({ symbol: 'VKF Feuer', label: 'Werkstatt', floor: 1, rotation: 30, done: { at: '2026-12-04T14:00:00Z' } })] })
    expect(f.id).toBe('e1')
    expect(f.geometry).toEqual({ type: 'Point', coordinates: AT })
    expect(f.properties).toMatchObject({ kind: 'symbol', symbol: 'VKF Feuer', name: 'Werkstatt', floor: 1, rotation: 30, doneAt: '2026-12-04T14:00:00Z' })
    expect(f.properties.description).toContain('Werkstatt')
  })

  it('keeps a person\'s name in a symbol\'s details (owner pick B: WITH the names)', () => {
    const f = only({ entities: [ent({ symbol: 'FW Offizier', fields: { Funktion: 'Front', Name: 'Meier' } })] })
    expect(f.properties.description).toContain('Meier')
  })

  it('a live GPS vehicle is a Point marked live', () => {
    const f = only({ entities: [ent({ kind: 'vehicle', layer: 'fahrzeuge', label: 'TLF', live: true })] })
    expect(f.properties).toMatchObject({ kind: 'vehicle', name: 'TLF', live: true, description: 'TLF' })
  })

  it('a note is a Point with its text; an empty one is nothing', () => {
    expect(only({ entities: [ent({ kind: 'note', layer: 'markup', label: 'Zufahrt über Hof' })] }).properties)
      .toMatchObject({ kind: 'note', name: 'Zufahrt über Hof', description: 'Zufahrt über Hof' })
    expect(lageGeojson(args({ entities: [ent({ kind: 'note', layer: 'markup', label: '  ' })] })).features).toEqual([])
  })

  it('a Form is a Point with its kind and ground size', () => {
    const f = only({ entities: [ent({ kind: 'shape', shape: 'arrow', sizeM: 20, rotation: 90, color: '#c00' })] })
    expect(f.properties).toMatchObject({ kind: 'shape', shape: 'arrow', sizeM: 20, rotation: 90, color: '#c00' })
  })

  it('a Trupp marker is a Point named as the screen shows it – the leader\'s name', () => {
    const f = only({ entities: [ent({ kind: 'team', label: 'Müller H.', truppId: 't1' })] })
    expect(f.properties).toMatchObject({ kind: 'team', name: 'Müller H.', description: 'Müller H.' })
  })

  it('a Linie is a LineString with its number, Typ and person, as its end tag shows them', () => {
    const f = only({ drawings: [draw({ lineNo: 1, content: 'S', person: 'Müller Hans', label: 'Angriff' })] })
    expect(f.geometry).toEqual({ type: 'LineString', coordinates: [AT, [7.56, 47.52]] })
    expect(f.properties).toMatchObject({ kind: 'line', name: 'Angriff', lineNo: 1, content: 'S', person: 'Müller H.' })
  })

  it('a Linie attached to a symbol ends where the screen draws it, on the symbol', () => {
    const target: Entity = ent({ id: 'tlf', symbol: 'VKF Feuer', coord: [7.57, 47.53] })
    const line = draw({ endAttachment: { target: { kind: 'object', id: 'tlf' }, routing: 'direct' } })
    const f = lageGeojson(args({ entities: [target], drawings: [line] })).features.find((x) => x.properties.kind === 'line')
    expect(f?.geometry).toMatchObject({ type: 'LineString' })
    const coords = f?.geometry.type === 'LineString' ? f.geometry.coordinates : []
    expect(coords[coords.length - 1]).not.toEqual([7.56, 47.52])
  })

  it('a Fläche is a closed counter-clockwise Polygon with its Abschnitt', () => {
    // drawn clockwise and open, as a finger draws it
    const cw: [number, number][] = [[7.55, 47.51], [7.55, 47.52], [7.56, 47.52], [7.56, 47.51]]
    const f = only({ drawings: [draw({ kind: 'area', coords: cw, abschnittLeiter: 'Oblt Steiner', abschnittAuftrag: 'Halten', hatch: true })] })
    expect(f.properties).toMatchObject({ kind: 'area', leiter: 'Oblt Steiner', auftrag: 'Halten', hatch: true })
    const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : []
    expect(ring).toHaveLength(5)
    expect(ring[0]).toEqual(ring[4])
    let twiceArea = 0
    for (let i = 0; i < ring.length - 1; i++) twiceArea += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    expect(twiceArea).toBeGreaterThan(0)
  })

  it('a Fläche of three taps on two points (A, B, A) is no Polygon, and is left out', () => {
    expect(lageGeojson(args({ drawings: [draw({ kind: 'area', coords: [AT, [7.56, 47.52], AT] })] })).features).toEqual([])
  })

  it('skips an object without a position, as the map does – a Linie attached to it keeps its stored end', () => {
    // a damaged row: the map skips it (MapMarkers), the export must not throw on it
    const broken = JSON.parse('{"id":"tlf","kind":"symbol","layer":"taktisch","symbol":"VKF Feuer"}') as Entity
    const line = draw({ endAttachment: { target: { kind: 'object', id: 'tlf' }, routing: 'direct' } })
    const f = only({ entities: [broken], drawings: [line] })
    expect(f.geometry).toEqual({ type: 'LineString', coordinates: [AT, [7.56, 47.52]] })
  })

  it('an Absperrkreis is the Polygon of its outline, with its radius', () => {
    const f = only({ drawings: [draw({ kind: 'circle', coords: [AT], radiusM: 100, label: 'Absperrung' })] })
    expect(f.properties).toMatchObject({ kind: 'circle', radiusM: 100, name: 'Absperrung' })
    const ring = f.geometry.type === 'Polygon' ? f.geometry.coordinates[0] : []
    // closed exactly – on the equator too, where sin(2π) leaves the computed last point a hair off
    const equator = only({ drawings: [draw({ kind: 'circle', coords: [[7.55, 0]], radiusM: 100 })] })
    const eqRing = equator.geometry.type === 'Polygon' ? equator.geometry.coordinates[0] : []
    expect(eqRing[0]).toStrictEqual(eqRing[eqRing.length - 1])
    // 100 m north of the centre is ≈ 0.0009° of latitude
    expect(Math.max(...ring.map((p) => p[1])) - AT[1]).toBeCloseTo(100 / 111_320, 4)
  })

  it('leaves out photo markers, live crew positions and what a hidden Ebene hides', () => {
    const hidden = layers.map((l) => (l.id === 'markup' ? { ...l, visible: false } : l))
    const { features } = lageGeojson(args({
      layers: hidden,
      entities: [
        ent({ id: 'p', kind: 'photo', photoUrl: '/media/x.jpg' }),
        ent({ id: 'c', kind: 'person', label: 'Keller Anna', live: true }),
        ent({ id: 'n', kind: 'note', layer: 'markup', label: 'versteckt' }),
      ],
      drawings: [draw({})],
    }))
    expect(features).toEqual([])
  })

  it('says which state it holds: the Einsatz, the moment, this device', () => {
    const fc = lageGeojson(args({}))
    expect(fc.metadata).toEqual({
      einsatz: 'Brand Werkhof', einsatzId: 'inc-1', adresse: 'Hauptstrasse 1',
      exportedAt: '2026-12-04T14:30:00.000Z', stand: appConfig.copy.preflight.geojsonStand,
    })
    expect(fc.name).toContain('Brand Werkhof')
  })

  it('serialises to a FeatureCollection whose positions are [lon, lat]', () => {
    const fc = JSON.parse(JSON.stringify(lageGeojson(args({
      entities: [ent({ symbol: 'VKF Feuer' })],
      drawings: [draw({}), draw({ id: 'd2', kind: 'circle', coords: [AT], radiusM: 50 })],
    })))) as { type: string; features: { type: string; geometry: { coordinates: unknown } }[] }
    expect(fc.type).toBe('FeatureCollection')
    expect(fc.features.map((f) => f.type)).toEqual(['Feature', 'Feature', 'Feature'])
    const positions = fc.features.flatMap((f) => [f.geometry.coordinates].flat(3)) as number[]
    // Oberwil: longitude ≈ 7.5, latitude ≈ 47.5 – swapped, every pair would read the other way
    for (let i = 0; i < positions.length; i += 2) {
      expect(positions[i]).toBeCloseTo(7.55, 1)
      expect(positions[i + 1]).toBeCloseTo(47.51, 1)
    }
  })
})
