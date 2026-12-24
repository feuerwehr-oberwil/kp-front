import { describe, expect, it } from 'vitest'
import { personsOverview } from './personsOverview'
import type { TacticalObject } from './tacticalObjects'
import type { BoardAnno, Entity } from '../types'

/* The «Personenübersicht» (24.12.2026): the «Rettung» symbols by Status and the counted collection
 * points, read off the picture – two lists, never one sum. */

const RESCUE = 'VKF Rettungen'
const ent = (id: string, over: Partial<Entity> = {}): Entity =>
  ({ id, kind: 'symbol', layer: 'taktisch', coord: [7.55, 47.51], symbol: RESCUE, ...over })
const anno = (id: string, over: Partial<BoardAnno> = {}): BoardAnno =>
  ({ id, kind: 'symbol', x: 0.2, y: 0.7, symbol: RESCUE, ...over })
const onMap = (e: Entity): TacticalObject => ({ id: e.id, entity: e })
const onSheet = (planId: string, a: BoardAnno): TacticalObject => ({ id: a.id, sheet: { planId, anno: a } })
const names = { plan: (id: string) => ({ modul2: 'M2/3' })[id] ?? id, storey: (f: number) => `S${f}`, karte: 'Karte' }

/** A «Rettung» on the Karte: persons (1 = unset), Beschriftung, Status, Geschoss. */
const rescue = (id: string, n: number, label: string, status: string, floor?: number) =>
  onMap(ent(id, { ...(n !== 1 && { count: n }), ...(label && { label }), ...(status && { fields: { Status: status } }), ...(floor != null && { floor }) }))
const point = (id: string, symbol: string, n: number, label = '') =>
  onMap(ent(id, { symbol, count: n, ...(label && { label }), fields: { Bedienung: 'Muster Anna' } }))

// the school scene of the mocks: 14 «Rettung» symbols, 3 collection points
const LONG = 'Klasse 5c mit Stellvertretung, zuletzt im Werkraum beim Hinterausgang gesehen'
const school = [
  rescue('g1', 4, 'Klasse 6b', 'gerettet', 2),
  rescue('v3', 3, 'Klasse 4b', 'vermisst', 1),
  rescue('r1', 2, 'Klasse 3a', 'in Rettung'),
  rescue('e2', 3, 'Kindergarten 2', 'eingesperrt', 0),
  rescue('v1', 2, 'Klasse 6a', 'vermisst', 2),
  rescue('v4', 3, LONG, 'vermisst', 0),
  rescue('e1', 1, '', 'eingesperrt', 1),
  rescue('v2', 1, 'Lehrpersonen', 'vermisst', 2),
  rescue('g2', 4, 'Tagesstruktur', 'gerettet', 2),
  rescue('g3', 7, 'Klasse 5a', 'gerettet', 1),
  rescue('g4', 3, 'Lehrpersonen', 'gerettet', 1),
  rescue('g5', 6, 'Klasse 1a', 'gerettet', 0),
  rescue('g6', 5, 'Klasse 2b', 'gerettet', 0),
  rescue('g7', 8, 'Kindergarten 1', 'gerettet', 0),
  point('u', 'VKF Sammelstelle', 180, 'Parkplatz Rittergasse'),
  point('s', 'VKF Sanitaetshilfsstelle', 2, 'Turnhalle'),
  point('p', 'VKF Patientensammelstelle', 4, 'Vorplatz Nord'),
]

describe('personsOverview — the «Personenübersicht»', () => {
  it('the school: a head per Status with its sum, in the order rule, «gerettet» last', () => {
    const o = personsOverview(school, names)
    expect(o.groups.map((g) => [g.status, g.n, g.rows.length, g.rescued])).toEqual([
      ['vermisst', 9, 4, false], ['eingesperrt', 4, 2, false], ['in Rettung', 2, 1, false], ['gerettet', 37, 7, true],
    ])
    expect(o.open).toBe(15)
    expect(o.groups.reduce((n, g) => n + g.rows.length, 0)).toBe(14)
  })

  it('inside a head: by Geschoss from the top, a tie in store order, no Geschoss last', () => {
    const o = personsOverview([...school, rescue('v5', 1, 'Hauswart', 'vermisst'), rescue('v6', 1, 'Keller', 'vermisst', -1)], names)
    expect(o.groups[0].rows.map((r) => [r.id, r.where])).toEqual([
      ['v1', 'S2'], ['v2', 'S2'], ['v3', 'S1'], ['v4', 'S0'], ['v6', 'S-1'], ['v5', 'Karte'],
    ])
  })

  it('the storey the card sets: «Von / Bis Geschoss» – one end, both the same, or a span, sorted by its top; on the Gebäude the tiles it is drawn on', () => {
    const o = personsOverview([
      onMap(ent('von', { floorFrom: 1 })), onMap(ent('bis', { floorTo: 3 })), onMap(ent('span', { floorFrom: 2, floorTo: -1 })),
      onMap(ent('same', { floorFrom: 0, floorTo: 0 })), onSheet('modul2', anno('modul', { floorFrom: 4 })),
      onSheet('gebaeude', anno('tile', { floor: 5 })), onSheet('gebaeude', anno('stack', { floor: 6, floorFrom: 6, floorTo: 8 })),
    ], names)
    expect(o.groups[0].rows.map((r) => [r.id, r.where])).toEqual([
      ['stack', 'S6–S8'], ['tile', 'S5'], ['modul', 'S4'], ['bis', 'S3'], ['span', 'S-1–S2'], ['von', 'S1'], ['same', 'S0'],
    ])
  })

  it('a row: the persons, the Beschriftung, the place – an unset count is 1, no Beschriftung is empty', () => {
    const o = personsOverview(school, names)
    expect(o.groups[1].rows[0]).toEqual({ id: 'e1', symbol: RESCUE, n: 1, label: '', where: 'S1', at: { surface: 'map' } })
    expect(o.groups[0].rows[3].label).toBe(LONG)
  })

  it('the symbol\'s own name is no Beschriftung', () => {
    const o = personsOverview([onMap(ent('a', { label: 'Rettung' }))], names)
    expect(o.groups[0].rows[0].label).toBe('')
  })

  it('no Status is its own head, after the free ones and before «gerettet»; capitals make no second head', () => {
    const o = personsOverview([
      rescue('a', 2, '', 'Gerettet'), rescue('b', 1, '', ''), rescue('c', 3, '', 'gerettet '), rescue('d', 1, '', 'wird betreut'),
      rescue('e', 1, '', 'vermisst'),
    ], names)
    expect(o.groups.map((g) => [g.status, g.n, g.rescued])).toEqual([
      ['vermisst', 1, false], ['wird betreut', 1, false], ['', 1, false], ['Gerettet', 5, true],
    ])
    expect(o.open).toBe(3)
  })

  it('a symbol with two bodies (placed on a sheet, drawn on the Karte too) is one row, at its sheet', () => {
    const both: TacticalObject = { id: 'x', entity: ent('x', { count: 3 }), sheet: { planId: 'gebaeude', anno: anno('x', { count: 3, floor: 2 }) } }
    const o = personsOverview([both, onSheet('modul2', anno('y', { storey: -1 })), onSheet('modul2', anno('z'))], names)
    expect(o.groups).toHaveLength(1)
    expect(o.groups[0].n).toBe(5)
    expect(o.groups[0].rows.map((r) => [r.id, r.where])).toEqual([['x', 'S2'], ['y', 'S-1'], ['z', 'M2/3']])
    expect(o.groups[0].rows[0].at).toEqual({ surface: 'plan', planId: 'gebaeude', x: 0.2, y: 0.7, floor: 2 })
  })

  it('the collection points: their own list in a fixed order, with the Beschriftung, never the «Bedienung»', () => {
    const o = personsOverview(school, names)
    expect(o.points.map((p) => [p.symbol, p.n, p.label, p.where])).toEqual([
      ['VKF Patientensammelstelle', 4, 'Vorplatz Nord', 'Karte'],
      ['VKF Sanitaetshilfsstelle', 2, 'Turnhalle', 'Karte'],
      ['VKF Sammelstelle', 180, 'Parkplatz Rittergasse', 'Karte'],
    ])
    expect(JSON.stringify(o)).not.toContain('Muster Anna')
  })

  it('counts only the five counted points: a Totensammelstelle is a row, a Sammelplatz and a Messpunkt are not', () => {
    const o = personsOverview([
      onMap(ent('t', { symbol: 'VKF Totensammelstelle', count: 2 })), onMap(ent('w', { symbol: 'FW Verwundetennest' })),
      onMap(ent('sp', { symbol: 'FW Sammelplatz' })), onMap(ent('m', { symbol: 'FW Messpunkt' })),
      onMap({ ...ent('n'), kind: 'note', symbol: undefined }),
    ], names)
    expect(o.points.map((p) => [p.id, p.n])).toEqual([['w', 1], ['t', 2]])
    expect(o.groups).toEqual([])
    expect(o.open).toBe(0)
  })

  it('animals are out and «erledigt» changes no number', () => {
    const o = personsOverview([
      onMap(ent('a', { count: 2, fields: { Status: 'vermisst', 'Anzahl Tiere': '7' }, done: { at: '2026-12-24T03:10:00Z' } })),
    ], names)
    expect(o.groups.map((g) => [g.status, g.n])).toEqual([['vermisst', 2]])
    expect(o.open).toBe(2)
  })

  it('the small scene: five symbols, 4 not yet rescued', () => {
    const o = personsOverview([
      rescue('a', 1, '', 'vermisst', 2), rescue('b', 3, '', 'gerettet', 2), rescue('c', 1, '', 'eingesperrt', 1),
      rescue('d', 2, '', 'gerettet'), rescue('e', 2, '', 'in Rettung', 1),
    ], names)
    expect(o.groups.map((g) => [g.status, g.n])).toEqual([['vermisst', 1], ['eingesperrt', 1], ['in Rettung', 2], ['gerettet', 5]])
    expect(o.open).toBe(4)
  })
})
