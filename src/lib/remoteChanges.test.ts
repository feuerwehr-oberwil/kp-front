// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { Marker } from 'maplibre-gl'
import type { Drawing, Entity, LngLat } from '../types'
import type { TacticalObject } from './tacticalObjects'
import { noteRemoteChanges, useRemoteChangeMode, useRemoteChanges } from './remoteChanges'
import { useHeldMarker } from './useHeldMarker'
import { useRemoteGlide } from './useRemoteGlide'
import { toast } from './ui'

vi.mock('./ui', () => ({ toast: vi.fn() }))

const at = (id: string, coord: LngLat) => ({ id, entity: { id, kind: 'symbol', coord, label: id } }) as unknown as TacticalObject
const drawn = (id: string, kind: string, coords: LngLat[], more = {}) => ({ id, drawing: { id, kind, coords, ...more } }) as unknown as TacticalObject
const A: LngLat = [7.5, 47.5]
const B: LngLat = [7.6, 47.6]
const C: LngLat = [7.7, 47.7]

beforeEach(() => { vi.useFakeTimers(); vi.mocked(toast).mockClear() })
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals() })

type Mode = Parameters<typeof useRemoteChangeMode>[0]

/** the Karte with one Marker per id, as MapMarkers wires it */
function karte(ids: string[], mode: Mode = 'show') {
  const marker = Object.fromEntries(ids.map((id) => [id, vi.fn()]))
  const hook = renderHook(({ mode, entities, lines }: { mode: Mode; entities: Entity[]; lines?: Drawing[] }) => {
    useRemoteChangeMode(mode)
    const markers = useHeldMarker()
    useRemoteGlide(markers, entities, lines)
    return { markers, entities, shown: useRemoteChanges() }
  }, { initialProps: { mode, entities: [] as Entity[] } as { mode: Mode; entities: Entity[]; lines?: Drawing[] } })
  act(() => { for (const id of ids) hook.result.current.markers.refOf(id)({ setLngLat: marker[id] } as unknown as Marker) })
  const place = (id: string): unknown => marker[id].mock.lastCall?.[0]
  return { ...hook, marker, place, set: (m: Mode) => hook.rerender({ mode: m, entities: hook.result.current.entities }) }
}

describe('what another device moved', () => {
  it('glides from the old place to the new one, and the name stays 4 seconds', () => {
    const k = karte(['s'])
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], 'Telefon EL'))
    expect(k.place('s')).toEqual(A)
    act(() => { vi.advanceTimersByTime(200) })
    const [lng] = k.place('s') as LngLat
    expect(lng).toBeGreaterThan(A[0])
    expect(lng).toBeLessThan(B[0])
    act(() => { vi.advanceTimersByTime(500) })
    expect(k.place('s')).toEqual(B)
    expect(k.result.current.shown.items).toMatchObject([{ id: 's', by: 'Telefon EL', from: A, to: B }])
    act(() => { vi.advanceTimersByTime(4000) })
    expect(k.result.current.shown.items).toEqual([])
  })

  it('jumps on a device with reduced movement, and still says it', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const k = karte(['s'])
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    expect(k.place('s')).toEqual(B)
    expect(k.result.current.shown.items).toHaveLength(1)
  })

  it('waits while somebody writes, then glides once over both moves', () => {
    const k = karte(['s'], 'hold')
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], 'Telefon EL'))
    act(() => noteRemoteChanges([at('s', B)], [at('s', C)], 'Telefon EL'))
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(k.place('s')).toEqual(A)
    k.set('show')
    expect(k.result.current.shown).toMatchObject({ held: false, items: [{ from: A, to: C, by: 'Telefon EL' }] })
    act(() => { vi.advanceTimersByTime(700) })
    expect(k.place('s')).toEqual(C)
  })

  // nobody may look for a Trupp at an old place
  it.each(['show', 'hold'] as const)('a Trupp marker stands at its merged place at once, also while somebody writes (%s)', (mode) => {
    const k = karte(['t'], mode)
    const t = { id: 't', kind: 'team', coord: B } as unknown as Entity
    k.rerender({ mode, entities: [t] })
    act(() => noteRemoteChanges([at('t', A)], [{ id: 't', entity: t }], 'Telefon EL'))
    k.set('show')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(k.marker.t).not.toHaveBeenCalled() // drawn at its own coordinate, never seated elsewhere
    expect(k.result.current.shown.items).toMatchObject([{ id: 't', by: 'Telefon EL', from: A, to: B }])
  })

  it.each(['show', 'hold'] as const)('a symbol with a docked Trupp stands at its own place, from the moment the Trupp docks (%s)', (mode) => {
    const k = karte(['h', 'u'], mode)
    const host = at('h', B).entity as Entity
    const other = at('u', B).entity as Entity
    k.rerender({ mode, entities: [host, other] })
    act(() => noteRemoteChanges([at('h', A), at('u', A)], [at('h', B), at('u', B)], undefined))
    expect(k.place('h')).toEqual(A)
    k.rerender({ mode, entities: [host, other, { id: 't', kind: 'team', coord: B, dockedTo: 'h' } as unknown as Entity] })
    expect(k.place('h')).toEqual(B)
    expect(k.place('u')).toEqual(A)
  })

  // the Leitung is drawn to the merged place at once (MapView · resolvedCoords)
  it.each(['show', 'hold'] as const)('a symbol with a docked Leitung stands at its own place at once, so the two stay together (%s)', (mode) => {
    const k = karte(['h', 'u'], mode)
    const entities = [at('h', B).entity as Entity, at('u', B).entity as Entity]
    const lines = [{ id: 'l', kind: 'line', coords: [C, B], endAttachment: { target: { kind: 'object', id: 'h' }, routing: 'direct' } } as unknown as Drawing]
    k.rerender({ mode, entities, lines })
    act(() => noteRemoteChanges([at('h', A), at('u', A)], [at('h', B), at('u', B)], undefined))
    expect(k.marker.h).not.toHaveBeenCalled()
    expect(k.place('u')).toEqual(A)
    expect(k.result.current.shown.items).toHaveLength(2)
  })

  it('a move that was taken back while it waited is none', () => {
    const k = karte(['s'], 'hold')
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    act(() => noteRemoteChanges([at('s', B)], [at('s', A)], undefined))
    k.set('show')
    expect(k.result.current.shown.items).toEqual([])
  })

  it('moves that were taken back while they waited are not counted', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const k = karte([...ids, 's'], 'hold')
    const move = (from: LngLat, to: LngLat) => noteRemoteChanges(ids.map((id) => at(id, from)), ids.map((id) => at(id, to)), undefined)
    act(() => { move(A, B); move(B, A) })
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    k.set('show')
    expect(toast).not.toHaveBeenCalled()
    expect(k.result.current.shown.items).toMatchObject([{ id: 's' }])
  })

  it('a symbol deleted and brought back while somebody writes is not told as new', () => {
    const k = karte(['s'], 'hold')
    act(() => noteRemoteChanges([at('s', A)], [], undefined))
    act(() => noteRemoteChanges([], [at('s', A)], undefined))
    k.set('show')
    expect(k.result.current.shown.items).toEqual([])
  })

  it.each(['show', 'hold'] as const)('a symbol that was moved on here stands where the hand put it (%s)', (mode) => {
    const k = karte(['s'], mode)
    k.rerender({ mode, entities: [at('s', B).entity as Entity] })
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    expect(k.place('s')).toEqual(A)
    k.rerender({ mode, entities: [at('s', C).entity as Entity] }) // a group or a Form, written as it goes
    expect(k.place('s')).toEqual(C)
    act(() => { vi.advanceTimersByTime(1000) })
    expect(k.place('s')).toEqual(C)
  })

  it('a hand that takes the symbol ends the glide', () => {
    const k = karte(['s'])
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    act(() => k.result.current.markers.hold('s', C))
    act(() => { vi.advanceTimersByTime(5000) })
    expect(k.place('s')).toEqual(C)
  })

  it('five at once are one line, and nothing glides – also after the writing', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const k = karte(ids)
    const move = (by?: string) => noteRemoteChanges(ids.map((id) => at(id, A)), ids.map((id) => at(id, B)), by)
    act(() => move('Telefon EL'))
    expect(vi.mocked(toast).mock.lastCall?.[0]).toBe('5 Änderungen · Telefon EL')
    expect(k.marker.a).not.toHaveBeenCalled()
    k.set('hold')
    act(() => move())
    expect(toast).toHaveBeenCalledTimes(1)
    k.set('show')
    expect(vi.mocked(toast).mock.lastCall?.[0]).toBe('5 Änderungen')
    expect(k.result.current.shown.items).toEqual([])
    expect(k.place('a')).toEqual(B)
  })

  it('a bulk merge ends a glide under way at the symbol’s own newest place', () => {
    const k = karte(['a'])
    act(() => noteRemoteChanges([at('a', A)], [at('a', B)], undefined))
    act(() => { vi.advanceTimersByTime(200) })
    const ids = ['a', 'b', 'c', 'd', 'e']
    k.rerender({ mode: 'show', entities: [at('a', C).entity as Entity] })
    act(() => noteRemoteChanges(ids.map((id) => at(id, B)), ids.map((id) => at(id, C)), undefined))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(k.place('a')).toEqual(C)
    expect(k.result.current.shown.items).toEqual([])
  })

  it('counts an edited Fläche, and not a Leitung that only follows its symbol', () => {
    const four = ['a', 'b', 'c', 'd']
    const move = (...more: [TacticalObject, TacticalObject][]) => noteRemoteChanges(
      [...four.map((id) => at(id, A)), ...more.map(([was]) => was)], [...four.map((id) => at(id, B)), ...more.map(([, is]) => is)], undefined)
    const tied = { startAttachment: { target: { kind: 'object', id: 'a' }, routing: 'direct' } }
    karte([])
    // the server may hand the keys back in another order
    act(() => move([drawn('l', 'line', [A, B], tied), { id: 'l', drawing: { ...tied, coords: [B, C], kind: 'line', id: 'l' } } as unknown as TacticalObject]))
    expect(toast).not.toHaveBeenCalled()
    act(() => move([drawn('f', 'area', [A, B]), drawn('f', 'area', [B, C])]))
    expect(vi.mocked(toast).mock.lastCall?.[0]).toBe('5 Änderungen')
    vi.mocked(toast).mockClear()
    act(() => move([drawn('m', 'line', [A, B]), drawn('m', 'line', [B, C])])) // nothing it could follow
    expect(toast).toHaveBeenCalledTimes(1)
  })

  it('an object it cannot name costs the glide, never the pull', () => {
    const k = karte([])
    const broken = { id: 's', entity: { id: 's', kind: 'symbol', coord: B, label: 7 } } as unknown as TacticalObject
    expect(() => act(() => noteRemoteChanges([at('s', A)], [broken], undefined))).not.toThrow()
    expect(k.result.current.shown.items.length).toBeLessThanOrEqual(1)
  })

  it('says nothing while the Karte is not on screen, and nothing late', () => {
    const k = karte(['s'], 'off')
    act(() => noteRemoteChanges([at('s', A)], [at('s', B)], undefined))
    k.set('show')
    expect(k.result.current.shown.items).toEqual([])
    expect(k.marker.s).not.toHaveBeenCalled()
  })

  it('a new symbol has no old place, and one that only changed is not told', () => {
    const k = karte([])
    act(() => noteRemoteChanges([at('s', A)], [{ ...at('s', A) }, at('n', B)], undefined))
    expect(k.result.current.shown.items).toMatchObject([{ id: 'n', to: B, from: undefined }])
  })
})
