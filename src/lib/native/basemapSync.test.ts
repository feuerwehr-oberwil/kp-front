// Station bounds, exact URL coverage, interruption and key changes on the shared tile database.
import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { seedTiles } from '../tileStore.test-utils'
import { tileUrls } from '../tileStore'
import { idbSet, idbGet } from '../idb'
import { areaSnapshot, publishArea } from '../stationRasterStatus'
import { emptyArea, extendArea, margin, planArea } from './basemapArea'
import { adoptSessionConfig } from '../deploymentConfig'
import { copyArea, syncBasemap } from './basemapSync'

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
  expect(areaSnapshot()).toMatchObject({ count: 2, total: 2, bytes: 10, changed: 1, loadedBytes: 5, checked: expect.any(Number) })
  await copyArea([next, air], async () => true)
  expect(areaSnapshot()).toMatchObject({ changed: 0, loadedBytes: 0 })
  expect(await tileUrls('station')).toEqual([air, next])
  expect(await tileUrls('map')).toEqual([incident])
})

it.each([1_000_000_000, 8_000_000_000])('preserves the storage floor on repeated passes (quota %i)', async quota => {
  const reserve = Math.max(500_000_000, quota * 0.1)
  let free = reserve + 5
  vi.stubGlobal('navigator', { storage: { estimate: async () => ({ quota, usage: quota - free }) } })
  vi.stubGlobal('fetch', async () => new Response('image', { headers: { 'content-type': 'image/png' } }))
  const urls = ['one', 'two', 'three'].map(tile => quota + tile)
  await copyArea(urls, async () => true)
  expect(areaSnapshot().count).toBe(1)
  free -= 5
  await copyArea(urls, async () => true)
  expect(areaSnapshot().count).toBe(1)
})

it('refreshes authenticated config on the next pass and counts only current CARTO URLs', async () => {
  adoptSessionConfig({ integrations: { cartoBasemapKey: 'old' } })
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: false } })
  let key = 'old'
  const fetcher = vi.fn(async (url: string) => {
    if (url.endsWith('/api/config')) return Response.json({
      integrations: { cartoBasemapKey: key }, map: { serviceArea: { municipalities: [1] } },
    })
    if (url.includes('geometryFormat')) return Response.json({ feature: { coordinates: [7, 47] } })
    if (url.includes('key=new')) return new Response(null, { status: 503 })
    return new Response('image', { headers: { 'content-type': 'image/png' } })
  })
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  await syncBasemap(signal)
  expect(areaSnapshot().count).toBeGreaterThan(0)
  expect(areaSnapshot().count).toBe(areaSnapshot().total)
  key = 'new'
  await syncBasemap(signal)
  expect(fetcher.mock.calls.some(([url]) => url.includes('key=new'))).toBe(true)
  expect(await tileUrls('station')).not.toContainEqual(expect.stringContaining('key=old'))
  expect(areaSnapshot().count).toBeLessThan(areaSnapshot().total)
})

it('records a refused bounds check without losing ready tiles or reusing the prior result', async () => {
  const previous = { checked: 1234, lastSuccess: 1234, changed: 4, loadedBytes: 20, incomplete: false }
  await idbSet('native-station-raster-check', previous)
  publishArea({ ...previous, count: 4, total: 4, bytes: 20, last: 1234 })
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: false } })
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/api/config')
    ? Response.json({ map: { serviceArea: { municipalities: [1] } } }) : new Response(null, { status: 403 }))
  await expect(syncBasemap(new AbortController().signal)).rejects.toThrow('municipality')
  const { checked } = areaSnapshot()
  expect(checked).toBeGreaterThan(previous.checked)
  const failed = { checked, lastSuccess: 1234, changed: 0, loadedBytes: 0, incomplete: true }
  expect(areaSnapshot()).toMatchObject({ ...failed, count: 4, total: 4, phase: 'failed' })
  expect(await idbGet('native-station-raster-check')).toMatchObject(failed)
})

it('a catalogue answered from the device copy fails the check instead of confirming the area', async () => {
  const previous = { checked: 1234, lastSuccess: 1234, changed: 0, loadedBytes: 0, incomplete: false }
  await idbSet('native-station-raster-check', previous)
  await idbSet('kp-front-station-objects', { generatedAt: '2026-12-06T00:00:00Z', canCapture: false, objects: [] })
  publishArea({ ...previous, count: 4, total: 4, bytes: 20, last: 1234 })
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: false } })
  vi.stubGlobal('fetch', async (url: string) => url.endsWith('/api/config') ? Response.json({ map: {} }) : new Response(null, { status: 503 }))
  await expect(syncBasemap(new AbortController().signal)).rejects.toThrow('catalogue')
  expect(areaSnapshot()).toMatchObject({ lastSuccess: 1234, incomplete: true, count: 4, total: 4, phase: 'failed' })
})

it('a run from the device copy of the area that fetched nothing keeps the last real check', async () => {
  const url = 'https://example.test/fresh'
  const previous = { checked: 1234, lastSuccess: 1234, changed: 0, loadedBytes: 0, incomplete: false }
  publishArea({ ...areaSnapshot(), ...previous })
  vi.stubGlobal('fetch', async () => new Response(new Blob(['x'], { type: 'image/png' }), { headers: { 'content-type': 'image/png' } }))
  await copyArea([url], async () => true)
  const fresh = areaSnapshot().checked
  expect(fresh).toBeGreaterThan(1234)
  publishArea({ ...areaSnapshot(), ...previous })
  await copyArea([url], async () => false, undefined, false)
  expect(areaSnapshot()).toMatchObject({ ...previous, count: 1, total: 1, phase: 'complete' })
})
