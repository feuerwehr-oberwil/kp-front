// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react'
import type { Map as MlMap } from 'maplibre-gl'
import { beforeEach, expect, it, vi } from 'vitest'
import type { LngLat } from '../types'

const stored = vi.hoisted(() => vi.fn())
vi.mock('./api/stationReference', () => ({ storedStationObjects: stored }))
import { tileBuildingAt, useIncidentBuilding } from './incidentBuilding'

// the tile at 0°, 0° to the east and north, and its neighbour; coordinates below are in 1/100 tile
const TILE = { z: 14, x: 8192, y: 8191 }, WEST = { ...TILE, x: 8191 }, SLICE = { z: 17, x: 8 * 8192, y: 8 * 8192 - 1 }, STEP = 360 / 2 ** 14 / 100
const box = (w: number, s: number, e: number, n: number): LngLat[] =>
  [[w, s], [e, s], [e, n], [w, n], [w, s]].map(([x, y]) => [x * STEP, y * STEP])
const at = (x: number, y: number): LngLat => [x * STEP, y * STEP]
const multi = (...coordinates: LngLat[][][]) => ({ type: 'MultiPolygon' as const, coordinates })
const from = (tile: typeof TILE, ...polygons: LngLat[][][]) => ({ tile, geometry: multi(...polygons) })
const house = [box(1, 1, 9, 9)]

// CARTO's tiles carry the buildings as a few huge MultiPolygons, one per height
it('takes the whole building out of a MultiPolygon, not the tower on it or a neighbour tile\'s copy', () => {
  expect(tileBuildingAt([from(WEST, [box(-1, 1, 5, 9)]), from(TILE, [box(1, 1, 3, 3)]), from(TILE, [box(20, 20, 40, 40)], house)], at(2, 2))).toEqual(house)
})

it('a building beside the Einsatzort is not taken, nor one whose courtyard it lies in', () => {
  expect(tileBuildingAt([from(TILE, [box(1, 1, 2, 2)])], at(2.01, 1.5))).toBeNull()
  expect(tileBuildingAt([from(TILE, [box(1, 1, 9, 9), box(3, 3, 6, 6)])], at(4, 4))).toBeNull()
})

it('draws nothing for a building that reaches its tile\'s edge, whichever copies are loaded', () => {
  // the tiles hold it with a small margin, cut off at −1 and at 1
  const own = from(TILE, [box(-1, 1, 9, 9)]), next = from(WEST, [box(-9, 1, 1, 9)])
  expect(tileBuildingAt([next, own], at(0.5, 2))).toBeUndefined()
  expect(tileBuildingAt([own], at(0.5, 2))).toBeUndefined()
  // only the neighbour is there, or a coarse tile with the own one still to come: no answer yet
  expect(tileBuildingAt([next], at(0.5, 2))).toBeUndefined()
  expect(tileBuildingAt([from({ z: 13, x: 4096, y: 4095 }, [box(1, 1, 9, 9)])], at(0.5, 2))).toBeUndefined()
})

it('sees a cut at the edge itself, where the coordinates are rounded', () => {
  const tile = { z: 14, x: 8533, y: 5710 }
  const north = (Math.atan(Math.sinh(Math.PI * (1 - (2 * tile.y) / 2 ** 14))) * 180) / Math.PI
  const [w, s] = [(tile.x + 0.5) * (360 / 2 ** 14) - 180, north - 0.0002]
  const cut: LngLat[] = [[w, s], [w + 0.0002, s], [w + 0.0002, north - 1e-12], [w, north - 1e-12], [w, s]]
  expect(tileBuildingAt([from(tile, [cut])], [w + 0.0001, s + 0.0001])).toBeUndefined()
  expect(tileBuildingAt([from(tile, [[[w, s], [w + 0.0002, s], [w + 0.0002, s + 0.0001], [w, s + 0.0001], [w, s]]])], [w + 0.0001, s + 0.00005])).not.toBeUndefined()
})

beforeEach(() => { stored.mockReset().mockResolvedValue(null) })

function drawnMap() {
  const on: Record<string, Set<(e: object) => void>> = { idle: new Set(), sourcedata: new Set() }
  const query = vi.fn(() => [from(WEST, [box(-9, 1, -5, 9)])])
  const zoom = vi.fn(() => 17)
  const map = {
    on: (type: string, f: () => void) => on[type].add(f), off: (type: string, f: () => void) => on[type].delete(f),
    getSource: () => ({}), isSourceLoaded: () => true, getZoom: zoom, getBounds: () => ({ contains: () => true }), querySourceFeatures: query,
  } as unknown as MlMap
  const fire = (type: string, e = {}) => act(() => on[type].forEach((f) => f(e)))
  return { map, query, on, fire, zoom }
}

it('near zoom, where MapLibre cuts a tile into slices: a slice that holds it whole, or a wider view', async () => {
  const wide = [box(1, 1, 15, 9)]
  expect(tileBuildingAt([from(SLICE, house)], at(2, 2))).toEqual(house)
  const { map, query, fire, zoom } = drawnMap()
  query.mockReturnValue([from(SLICE, [box(1, 1, 12.5, 9)])]) // the slice ends at 12.5
  const { result } = renderHook(() => useIncidentBuilding(map, 's', at(2, 2)))
  await waitFor(() => expect(query).toHaveBeenCalledOnce())
  expect(result.current).toBeNull()
  // out, to a tile the map still held: no tile loads
  zoom.mockReturnValue(14.5); query.mockReturnValue([from(TILE, wide)])
  fire('idle')
  expect(result.current).toEqual(wide)
})

it('looks again once the missing tile came, not at every rest, and no more after the answer', async () => {
  const { map, query, on, fire } = drawnMap()
  const { result } = renderHook(() => useIncidentBuilding(map, 's', at(2, 2)))
  await waitFor(() => expect(on.idle.size).toBe(1))
  fire('idle'); fire('idle')
  expect(result.current).toBeNull()
  expect(query).toHaveBeenCalledOnce()
  query.mockReturnValue([from(TILE, house)])
  fire('sourcedata', { sourceId: 's', tile: {} }); fire('idle')
  expect(result.current).toEqual(house)
  expect(on.idle.size + on.sourcedata.size).toBe(0)
})

it('the footprint this device holds goes before a tile that cuts the building off', async () => {
  const whole = [box(-9, 1, 9, 9)]
  stored.mockResolvedValue({ objects: [{ footprint: null }, { footprint: multi([box(20, 20, 30, 30)], whole) }] })
  const { map, query } = drawnMap()
  const { result } = renderHook(() => useIncidentBuilding(map, 's', at(2, 2)))
  await waitFor(() => expect(result.current).toEqual(whole))
  expect(query).not.toHaveBeenCalled()
})
