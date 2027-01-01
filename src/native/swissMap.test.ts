// The phone apps' street base in the places that expect picture tiles.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { firstMapStyle } from '../lib/baseRasters'
import { builtinLayers } from '../data/demoIncident'
import { adoptSessionConfig } from '../lib/deploymentConfig'
import { paperBase } from '../lib/krokiPayload'
import { MAP_MAX_ZOOM, mapMaxZoom } from '../lib/mapView'
import { predownloadArea } from '../lib/offlineTiles'
import { pickerBaseStyle } from '../lib/pickerBaseStyle'
import { vectorBaseLayers } from './swissMap'

vi.mock('../lib/swissMap', () => import('./swissMap'))

const street = () => builtinLayers()[0]
beforeEach(() => { adoptSessionConfig({ map: { defaultView: { center: [7.55, 47.51] } } }) })
afterEach(() => vi.unstubAllGlobals())

it('a station in Switzerland draws swisstopo, one abroad keeps CARTO, under the same id', () => {
  expect(street()).toMatchObject({ id: 'base-carto', vector: true, attribution: '© swisstopo', labels: undefined, nightTiles: undefined })
  adoptSessionConfig({ map: { defaultView: { center: [11.58, 48.14] } } })
  expect(street()).toMatchObject({ id: 'base-carto', label: 'Carto', labels: true })
  expect(street().vector).toBeUndefined()
})

it('a map is born with exactly the layers MapLayers draws, under their ids', () => {
  for (const night of [false, true]) {
    const born = firstMapStyle([street()], { isVisible: () => true, online: false, night })
    expect(Object.keys(born.sources)).toEqual(['s-base-carto'])
    const drawn = vectorBaseLayers('s-base-carto', 'l-base-carto', night)
    expect(born.layers.map(({ id }) => id)).toEqual(drawn.map(({ id }) => id))
    expect(born.layers.map(({ paint }) => paint)).toEqual(drawn.map(({ paint }) => paint))
  }
  expect(firstMapStyle([street()], { isVisible: () => false, online: true, night: false }).layers).toEqual([])
})

it('is sharp at every zoom, in the small maps too, and never goes to paper as pictures', () => {
  expect(mapMaxZoom(street(), true)).toBe(MAP_MAX_ZOOM)
  expect(pickerBaseStyle(true)).toMatchObject({ sources: { base: { type: 'vector', maxzoom: 14 } } })
  expect(pickerBaseStyle(true).layers.length).toBeGreaterThan(20)
  expect(paperBase(builtinLayers())).toMatchObject({ tiles: [expect.stringContaining('voyager/{z}/{x}/{y}.png')], maxzoom: 20 })
})

it('an Einsatz download takes the last vector level once, and the photo on every level', async () => {
  const asked: string[] = []
  vi.stubGlobal('fetch', async (url: string) => { asked.push(url); return new Response('tile') })
  const photo = builtinLayers().find((l) => l.id === 'base-air')?.tiles ?? []
  await predownloadArea({ templates: street().tiles ?? [], overlayTemplates: [photo], bounds: { west: 7.55, east: 7.551, south: 47.51, north: 47.511 } })
  const zooms = (host: string) => [...new Set(asked.filter((u) => u.includes(host)).map((u) => Number(/\/(\d+)\/\d+\/\d+\.\w+$/.exec(u)?.[1])))]
  expect(zooms('vectortiles')).toEqual([14])
  expect(zooms('wmts')).toEqual([14, 15, 16, 17])
})
