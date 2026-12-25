// The browser's half of the column form. The fixture is the backend's (tests/test_compact_reference
// writes exactly these columns from exactly these plain answers); all of it is made up.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fixture from '../../backend/tests/fixtures/compact_reference.json'
import { fetchLayerFile, heldLayerFile, layerFileUrl, plainReference } from './compactReference'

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
    const fetchMock = vi.fn(async (url: string) => {
      if (url !== LAYER) throw new TypeError('Failed to fetch')
      return old
    })
    vi.stubGlobal('fetch', fetchMock)
    expect(await fetchLayerFile(LAYER)).toBe(old)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${LAYER}?form=c1`, LAYER])
    // a file with one form has no second address to try
    await expect(fetchLayerFile('/layers/own.geojson')).rejects.toThrow('Failed to fetch')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })
  it('counts a layer as held in either form', async () => {
    const held = new Set<string>([`${LAYER}?form=c1`, '/api/reference/geo:gas'])
    vi.stubGlobal('caches', { match: async (url: string) => (held.has(url) ? new Response(url) : undefined) })
    expect(await (await heldLayerFile(LAYER))?.text()).toBe(`${LAYER}?form=c1`)
    expect(await (await heldLayerFile('/api/reference/geo:gas'))?.text()).toBe('/api/reference/geo:gas')
    expect(await heldLayerFile('/api/reference/geo:strom')).toBeUndefined()
  })
})
