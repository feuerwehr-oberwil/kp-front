// The browser's half of the column form. The fixture is the backend's (tests/test_compact_reference
// writes exactly these columns from exactly these plain answers); all of it is made up.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fixture from '../../backend/tests/fixtures/compact_reference.json'
import { fetchLayerFile, heldLayerFile, layerFileUrl, layerWarmUrl, plainReference } from './compactReference'

describe('plainReference', () => {
  it.each(Object.entries(fixture))('reads the %s columns back to the plain answer', (_, { plain, compact }) => {
    expect(plainReference(compact)).toEqual(plain)
  })
  it('gives an older server’s plain answer back untouched', () => {
    for (const { plain } of Object.values(fixture)) expect(plainReference(plain)).toBe(plain)
    expect(plainReference(null)).toBeNull()
  })
  it('refuses columns it does not know', () => {
    expect(() => plainReference({ compact: 'geo/2' })).toThrow('unknown columns')
  })
})

describe('a map layer’s file', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const LAYER = '/api/reference/geo:wasser'

  it('asks for the columns of a station layer, and only of one', () => {
    expect(layerFileUrl(LAYER)).toBe(`${LAYER}?form=c1`)
    expect(layerFileUrl(`${LAYER}?bbox=1,2,3,4`)).toBe(`${LAYER}?bbox=1,2,3,4&form=c1`)
    expect(layerFileUrl('/api/reference/geo%3Awasser?v=2')).toBe('/api/reference/geo%3Awasser?v=2&form=c1')
    expect(layerFileUrl('/layers/own.geojson')).toBe('/layers/own.geojson')
  })
  // The whole layers have a cache of their own, which the cut-outs of a few Einsätze cannot push them out of
  it.each([
    ['the service worker', '../../vite.config.ts', /urlPattern: \/(.+)\/,\s+handler: '\w+',\s+options: \{\s+cacheName: 'station-geodata'/],
    ['the iPhone app', '../../ios/App/App/Station/KpRules.swift', /#"(.+)"#, \.copyThenFresh\(KpCache\(name: "station-geodata"/],
  ])('%s keeps a whole layer apart from the cut-outs', (_, file, rule) => {
    const pattern = new RegExp(rule.exec(readFileSync(new URL(file, import.meta.url), 'utf8'))?.[1] ?? 'no rule')
    for (const whole of [LAYER, `${LAYER}?v=2`]) for (const url of [whole, layerFileUrl(whole)]) expect(pattern.test(url), url).toBe(true)
    for (const other of [layerFileUrl(`${LAYER}?bbox=1,2,3,4`), `${LAYER}/tiles?v=1`, '/api/reference/gwr?form=c1']) expect(pattern.test(other), other).toBe(false)
  })
  it('opens the copy an older build kept when nothing else answers', async () => {
    const old = new Response('{}')
    const fetchMock = vi.fn(async (_url: string) => { throw new TypeError('Failed to fetch') })
    vi.stubGlobal('fetch', fetchMock)
    // a page without https has no store
    await expect(fetchLayerFile(LAYER)).rejects.toThrow('Failed to fetch')
    vi.stubGlobal('caches', { match: async (url: string) => (url === LAYER ? old : undefined) })
    expect(await fetchLayerFile(LAYER)).toBe(old)
    await expect(fetchLayerFile('/layers/own.geojson')).rejects.toThrow('Failed to fetch')
    // the copy comes from the store: nothing is asked for in its larger form
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${LAYER}?form=c1`, `${LAYER}?form=c1`, '/layers/own.geojson'])
  })
  it('opens the whole layer for a cut-out this device does not have', async () => {
    const looked: string[] = []
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    vi.stubGlobal('caches', { match: async (url: string) => { looked.push(url); return url.includes('bbox') ? undefined : new Response('whole') } })
    expect(await (await fetchLayerFile(`${LAYER}?v=2&bbox=1,2,3,4`)).text()).toBe('whole')
    expect(looked).toEqual([
      `${LAYER}?v=2&bbox=1,2,3,4&form=c1`, `${LAYER}?v=2&bbox=1,2,3,4`, `${LAYER}?v=2&form=c1`,
    ])
  })
  it('stops when the caller gave up', async () => {
    const fetchMock = vi.fn(async () => { throw new DOMException('gone', 'AbortError') })
    vi.stubGlobal('fetch', fetchMock)
    await expect(fetchLayerFile(LAYER, { signal: AbortSignal.abort() })).rejects.toThrow('gone')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it('downloads the cut-out only while the whole layer is not on the device', async () => {
    const cut = `${LAYER}?bbox=1,2,3,4`
    expect(await layerWarmUrl(LAYER, cut)).toBe(`${cut}&form=c1`) // no store at all
    vi.stubGlobal('caches', { match: async (url: string) => (url === `${LAYER}?form=c1` ? new Response('{}') : undefined) })
    expect(await layerWarmUrl(LAYER, cut)).toBe(`${LAYER}?form=c1`)
    expect(await (await heldLayerFile(cut))?.text()).toBe('{}')
    vi.stubGlobal('caches', { match: async () => { throw new Error('SecurityError') } })
    expect(await layerWarmUrl(LAYER, cut)).toBe(`${cut}&form=c1`)
  })
  it('counts a layer as held in either form', async () => {
    const held = new Set<string>([`${LAYER}?form=c1`, '/api/reference/geo:gas'])
    vi.stubGlobal('caches', { match: async (url: string) => (held.has(url) ? new Response(url) : undefined) })
    expect(await (await heldLayerFile(LAYER))?.text()).toBe(`${LAYER}?form=c1`)
    expect(await (await heldLayerFile('/api/reference/geo:gas'))?.text()).toBe('/api/reference/geo:gas')
    expect(await heldLayerFile('/api/reference/geo:strom')).toBeUndefined()
  })
})
