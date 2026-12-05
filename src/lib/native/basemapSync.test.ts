// Station bounds, exact URL coverage, interruption and key changes on the shared tile database.
import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { seedTiles } from '../tileStore.test-utils'
import { tileUrls } from '../tileStore'
import { areaSnapshot } from '../stationRasterStatus'
import { emptyArea, extendArea, margin, planArea } from './basemapArea'
import { copyArea } from './basemapSync'

afterEach(() => vi.unstubAllGlobals())

it('includes geometry collections, excludes properties and covers every zoom through z17', () => {
  const b = emptyArea()
  extendArea(b, { features: [{ properties: { coordinates: [0, 0] }, geometry: { geometries: [
    { coordinates: [[[7.5, 47.5], [7.51, 47.51]]] },
  ] } }] })
  expect(b).toEqual({ west: 7.5, east: 7.51, north: 47.51, south: 47.5 })
  const plan = planArea(margin(b), [['https://a.test/{z}/{x}/{y}@2x.png?key=sample']])
  expect(plan.maxZoom).toBe(17)
  expect(new Set(plan.urls).size).toBe(plan.urls.length)
  expect(plan.urls.every(u => u.endsWith('@2x.png?key=sample'))).toBe(true)
  expect(planArea({ west: 7, east: 10, south: 45, north: 48 }, [['{z}/{x}/{y}']]).estimatedBytes).toBeLessThan(180_000_000)
})

it('resumes missing tiles, rekeys the station, preserves incident-owned tiles', async () => {
  const incident = 'https://example.test/incident'
  const old = 'https://example.test/1?key=old'
  const air = 'https://example.test/air'
  const next = old.replace('old', 'new')
  await seedTiles('map', [incident], Date.now)
  const fetcher = vi.fn().mockImplementation(async () => new Response('image', { headers: { 'content-type': 'image/png' } }))
  vi.stubGlobal('fetch', fetcher)
  let attempts = 0
  await copyArea([old, air], async () => ++attempts === 1)
  expect(areaSnapshot().count).toBe(1)
  await copyArea([old, air], async () => true)
  await copyArea([next, air], async () => true)
  expect(fetcher.mock.calls.map(c => c[0])).toEqual([old, air, next])
  expect(areaSnapshot()).toMatchObject({ count: 2, total: 2, bytes: 10 })
  expect(await tileUrls('station')).toEqual([air, next])
  expect(await tileUrls('map')).toEqual([incident])
})
