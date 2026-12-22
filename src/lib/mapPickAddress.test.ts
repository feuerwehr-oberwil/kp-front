// @vitest-environment jsdom
// The line under the intake picker's pin (sweep 30.10.2026 #5): the address the centre would
// bring, asked once the map rests, never an older centre's answer, coordinates when there is none.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LngLat } from '../types'
import { CELL_LNG, houseIndex } from './karte/outlines'
import { addressOn, pickedAddress, PICK_LOOKUP_MS, pickKey, pickLine, usePickAddress } from './mapPickAddress'

/** the outlines round a pick: the survey's houses, and the OSM cell */
const around = vi.hoisted(() => ({ houses: [] as [number, number][][], osm: async (): Promise<[number, number][][]> => [] }))
vi.mock('./karte/outlines', async (original) => {
  const real = await original<typeof import('./karte/outlines')>()
  return { ...real, housesOnce: async () => real.houseIndex(around.houses), loadCell: () => around.osm() }
})

const a: LngLat = [7.56, 47.5]
const b: LngLat = [7.57, 47.51]
/** a house round a point, `w` degrees wide (0.0001° is about 7.5 m) */
const house = ([lng, lat]: LngLat, w = 0.0001): LngLat[] =>
  [[lng - w, lat - w], [lng + w, lat - w], [lng + w, lat + w], [lng - w, lat + w]]
/** the reverse geocoder's answer: addresses with their own points, nearest first */
const answer = (...nearby: [string, LngLat][]) =>
  ({ label: nearby[0][0], lat: 0, lng: 0, nearby: nearby.map(([label, [lng, lat]]) => ({ label, lng, lat })) })

// two houses share the wall at 7.5601; the pin stands just left of it, and the neighbour's address
// point is the nearer one
const left = house(a), right = house([7.5602, 47.5])
const row = { houses: houseIndex([left, right]) }

describe('addressOn', () => {
  it('names the highlighted house, not the neighbour behind the shared wall', () => {
    const hit = answer(['Hauptstrasse 3', [7.56012, 47.5]], ['Hauptstrasse 1', [7.55995, 47.5]])
    expect(addressOn(left, row, hit)).toBe('Hauptstrasse 1')
    expect(addressOn(right, row, hit)).toBe('Hauptstrasse 3')
  })
  it('names none when the house has no address, however near the neighbour’s point stands', () => {
    expect(addressOn(left, row, answer(['Hauptstrasse 3', [7.560102, 47.5]]))).toBeNull() // 0.15 m behind the wall
    expect(addressOn(left, row, null)).toBeNull()
  })
  it('a point just outside a wall belongs to the only house there, and to neither where two meet', () => {
    expect(addressOn(left, row, answer(['Hauptstrasse 1', [7.56, 47.499898]]))).toBe('Hauptstrasse 1') // 0.2 m
    expect(addressOn(left, row, answer(['Hauptstrasse 1', [7.5601, 47.499898]]))).toBeNull()
  })
  it('sees the neighbour across the edge of a grid cell', () => {
    const edge = 1680 * CELL_LNG // the shared wall runs along it, and the point stands south of both
    const west = house([edge - 0.0001, 47.5]), east = house([edge + 0.0001, 47.5])
    const spot = { houses: houseIndex([west, east]) }
    expect(addressOn(west, spot, answer(['Hauptstrasse 1', [edge - 0.000001, 47.499898]]))).toBeNull()
  })
  it('a house in a courtyard keeps its address from the block around it', () => {
    const block = house(a, 0.0005), yard = house(a)
    const hit = answer(['Hof 1', a], ['Hauptstrasse 1', [7.5604, 47.5]])
    expect(addressOn(block, { houses: houseIndex([block, yard]) }, hit)).toBe('Hauptstrasse 1')
  })
})

describe('pickedAddress', () => {
  afterEach(() => { around.houses = []; around.osm = async () => [] })
  const hit = answer(['Hauptstrasse 3', [7.56012, 47.5]], ['Hauptstrasse 1', [7.55995, 47.5]])

  it('waits for the outlines, so a quick confirm does not take the neighbour’s address', async () => {
    let land: (rings: LngLat[][]) => void = () => {}
    around.osm = () => new Promise((r) => { land = r })
    const label = pickedAddress([7.56009, 47.5], async () => hit)
    land([left, right])
    expect(await label).toBe('Hauptstrasse 1')
  })
  it('does not wait for OpenStreetMap where the survey has the house', async () => {
    around.houses = [left, right]
    around.osm = () => new Promise(() => {})
    expect(await pickedAddress([7.56009, 47.5], async () => hit)).toBe('Hauptstrasse 1')
  })
  it('on no building it is the nearest registered address', async () => {
    around.houses = [left, right]
    expect(await pickedAddress([7.57, 47.5], async () => hit)).toBe('Hauptstrasse 3')
  })
})

describe('pickLine', () => {
  it('says «looking» while the map moves or until THIS centre is answered', () => {
    expect(pickLine(null, null, true)).toEqual({ kind: 'looking' })
    expect(pickLine(a, { key: pickKey(b), label: 'Hauptstrasse 1' }, true)).toEqual({ kind: 'looking' })
  })
  it('the answer for this centre, or its coordinates when there is no address or no network', () => {
    expect(pickLine(a, { key: pickKey(a), label: 'Schlossgasse 9, 4103 Bottmingen' }, true)).toEqual({ kind: 'address', text: 'Schlossgasse 9, 4103 Bottmingen' })
    expect(pickLine(a, { key: pickKey(a), label: null }, true)).toEqual({ kind: 'coords', text: '47.50000, 7.56000' })
    expect(pickLine(a, null, false)).toEqual({ kind: 'coords', text: '47.50000, 7.56000' })
  })
})

describe('usePickAddress', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const on = (at: LngLat | null) => {
    const building = at && house(at)
    return { building, outlines: { houses: building && houseIndex([building]) } }
  }
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(PICK_LOOKUP_MS) })

  it('asks once for the centre the map rested on, not for every centre on the way', async () => {
    const lookup = vi.fn(async () => answer(['Schlossgasse 9', b]))
    const h = renderHook(({ at, spot }) => usePickAddress(at, spot, true, lookup), { initialProps: { at: a as LngLat | null, spot: on(a) } })
    h.rerender({ at: null, spot: on(null) }) // moving again before the delay ran out
    h.rerender({ at: b, spot: on(b) })
    await flush()
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledWith(b[1], b[0])
    expect(h.result.current).toEqual({ kind: 'address', text: 'Schlossgasse 9' })
  })

  it('a failed lookup shows the coordinates; offline asks nothing', async () => {
    const spot = on(a)
    const failing = vi.fn(async () => { throw new Error('502') })
    const h = renderHook(() => usePickAddress(a, spot, true, failing))
    await flush()
    expect(h.result.current).toEqual({ kind: 'coords', text: '47.50000, 7.56000' })
    const offline = vi.fn(async () => answer(['x', a]))
    const o = renderHook(() => usePickAddress(a, spot, false, offline))
    await flush()
    expect(offline).not.toHaveBeenCalled()
    expect(o.result.current.kind).toBe('coords')
  })
})
