// The station's maps on the device: unpacked under the addresses the map asks for, loaded again
// only when they changed or a tile is gone, and honest about every other end.
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearTiles, tileTransaction, tileUrls } from '../tileStore'
import { idbDel } from '../idb'
import { areaSnapshot, publishArea } from '../stationRasterStatus'
import { adoptSessionConfig } from '../deploymentConfig'
import { stationTile, storeStationTile } from './stationTileStore'
import { heldMaps, syncBasemap } from './basemapSync'

// the app build's twin (scripts/native-build)
vi.mock('../swissMap', () => import('../../native/swissMap'))

const BASE = 'https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/14/8531/5723.pbf'
const PHOTO = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/17/68250/45790.jpeg'

/** One map file as the server packs it. */
function pack(...tiles: [z: number, x: number, y: number, body: string][]): Uint8Array<ArrayBuffer> {
  const bytes = (s: string) => new TextEncoder().encode(s)
  const head = bytes(JSON.stringify({ tiles: tiles.map(([z, x, y, body]) => [z, x, y, bytes(body).length]) }))
  const out = [new Uint8Array(4), head, ...tiles.map(([, , , body]) => bytes(body))]
  new DataView(out[0].buffer).setUint32(0, head.length)
  return new Uint8Array(out.flatMap((part) => [...part]))
}

let files: Record<string, { etag: string; body: Uint8Array<ArrayBuffer> } | undefined>
let asked: { path: string; etag: string | null }[]
const sync = () => syncBasemap(new AbortController().signal)

beforeEach(async () => {
  files = {
    'map:base': { etag: 'W/"b1"', body: pack([14, 8531, 5723, 'streets']) },
    'map:photo': { etag: 'W/"p1"', body: pack([17, 68250, 45790, 'photo']) },
  }
  asked = []
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: false } })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const path = url.split('/').pop() ?? ''
    const etag = new Headers(init?.headers).get('if-none-match')
    asked.push({ path, etag })
    const file = files[path]
    if (!file) return new Response(null, { status: 404 })
    return etag === file.etag ? new Response(null, { status: 304 }) : new Response(file.body, { headers: { etag: file.etag } })
  })
  adoptSessionConfig({})
  publishArea({ count: 0, total: 0, bytes: 0, last: 0 })
  await Promise.all([clearTiles(), idbDel('native-station-maps'), idbDel('native-station-raster-check')])
})
afterEach(() => vi.unstubAllGlobals())

it('keeps every tile under the address the map asks for, and asks again without loading', async () => {
  await storeStationTile('https://a.basemaps.cartocdn.com/old.png', new Blob(['old']), 1)
  await sync()
  expect((await stationTile(BASE))?.bytes).toBe('streets'.length)
  expect(await tileUrls('station')).toEqual([BASE, PHOTO])
  expect(areaSnapshot()).toMatchObject({ phase: 'complete', count: 2, total: 2, bytes: 12, changed: 2 })
  await sync()
  expect(asked.slice(2)).toEqual([{ path: 'map:base', etag: 'W/"b1"' }, { path: 'map:photo', etag: 'W/"p1"' }])
  expect(areaSnapshot()).toMatchObject({ phase: 'complete', count: 2, changed: 0, loadedBytes: 0 })
})

it('a new version replaces the tiles of its map, a lost tile loads its map again', async () => {
  await sync()
  files['map:photo'] = { etag: 'W/"p2"', body: pack([17, 1, 2, 'new photo']) }
  await sync()
  expect(await tileUrls('station')).toEqual([BASE, PHOTO.replace('68250/45790', '1/2')])
  await clearTiles()
  await sync()
  expect(asked.slice(-2).map((a) => a.etag)).toEqual([null, null])
  expect(areaSnapshot()).toMatchObject({ phase: 'complete', count: 2 })
})

it('a server without the maps, no network, and a paid connection each say so and keep what is there', async () => {
  await sync()
  files = {}
  await sync()
  expect(areaSnapshot()).toMatchObject({ phase: 'unavailable', count: 2, incomplete: true })
  vi.stubGlobal('navigator', { onLine: false })
  await sync()
  expect(areaSnapshot()).toMatchObject({ phase: 'offline', count: 2 })
  asked = []
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: true } })
  await sync()
  expect(asked).toEqual([])
  expect(areaSnapshot()).toMatchObject({ phase: 'complete', count: 2 })
})

it('one of the two maps alone is not the whole map, also without a network later', async () => {
  files = { 'map:base': files['map:base'] }
  await sync()
  expect(areaSnapshot()).toMatchObject({ phase: 'unavailable', count: 1, total: 2 })
  vi.stubGlobal('navigator', { onLine: false })
  await sync()
  expect(areaSnapshot()).toMatchObject({ phase: 'offline', count: 1, total: 2 })
})

it('a cut-off file is an error and leaves the last map standing', async () => {
  await sync()
  const lastSuccess = areaSnapshot().lastSuccess
  files['map:base'] = { etag: 'W/"b2"', body: pack([14, 1, 1, 'streets']).slice(0, -2) }
  await expect(sync()).rejects.toThrow('incomplete')
  expect(areaSnapshot()).toMatchObject({ phase: 'failed', count: 2, lastSuccess })
  expect(await tileUrls('station')).toEqual([BASE, PHOTO])
})

it('nothing is loaded into a nearly full device, and a station abroad has no such map', async () => {
  vi.stubGlobal('navigator', { onLine: true, connection: { metered: false }, storage: { estimate: async () => ({ quota: 2e9, usage: 1.8e9 }) } })
  await sync()
  expect(areaSnapshot()).toMatchObject({ phase: 'partial', count: 0 })
  asked = []
  adoptSessionConfig({ map: { defaultView: { center: [11.58, 48.14] } } })
  await sync()
  expect(asked).toEqual([])
  expect(areaSnapshot().phase).toBe('unavailable')
})

it('tells per base layer whether its map was downloaded, and leaves out one the server does not offer', async () => {
  const words = async () => [...(await heldMaps()).values()]
  expect(await words()).toEqual(['missing', 'missing'])
  files['map:photo'] = undefined
  await sync()
  expect(await words()).toEqual(['held'])
  await tileTransaction('readwrite', (store) => { store.put({ kind: 'map', at: 1, body: new Blob(['streets']) }, BASE) }) // an Einsatz saved for offline took the tile over
  expect(await words()).toEqual(['held'])
  await clearTiles() // a full phone drops tiles, the record of the download stays
  expect(await words()).toEqual(['missing'])
})
