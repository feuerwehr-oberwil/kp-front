// The station's own map on the device: the base map and the air photo, as the station's server cut
// them out of swisstopo's download files (backend app/offline_map). Each comes as one file and is
// kept tile by tile under the address the map asks for, so the map needs no other code offline.
// Runs at the start and on `kp-native-sync` (lib/nativeMapWarmup); its state is stationRasterStatus.
import { Capacitor } from '@capacitor/core'
import { builtinLayers } from '../../data/demoIncident'
import { apiRequestRaw, ApiError, throwResponseError } from '../api'
import { idbRead, idbSet } from '../idb'
import { fillTileTemplate } from '../offlineTiles'
import { areaSnapshot, publishArea, type AreaStatus } from '../stationRasterStatus'
import { estimateStorage } from '../storageBudget'
import { tileUrls } from '../tileStore'
import { canDownloadArea } from './areaNetwork'
import { pruneStationTiles, stationTile, storeStationTile } from './stationTileStore'

type Check = Pick<AreaStatus, 'checked' | 'changed' | 'loadedBytes' | 'incomplete' | 'lastSuccess'>
/** Per map the version the device holds and the addresses of its tiles. */
type Held = Partial<Record<string, { etag: string; urls: string[] }>>

const CHECK_KEY = 'native-station-raster-check'
const HELD_KEY = 'native-station-maps'
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000
/** The record of an Einsatz must always find room: nothing is loaded below this. Android's web view
 *  can clear all its data once the phone has less than 2 GB free. */
const freeFloor = () => Capacitor.getPlatform() === 'android' ? 2_500_000_000 : 500_000_000

// Read again after async work: the radio can change state in the middle.
const linkOffline = () => navigator.onLine === false

/** The maps of this station and the address of their tiles; none outside swisstopo's area. */
function maps(): { id: string; layer: string; template: string; type: string }[] {
  const bases = builtinLayers()
  const street = bases.find((l) => l.base && l.vector)
  const photo = bases.find((l) => l.id === 'base-air')
  return street?.tiles?.[0] && photo?.tiles?.[0] ? [
    { id: 'map:base', layer: street.id, template: street.tiles[0], type: 'application/x-protobuf' },
    { id: 'map:photo', layer: photo.id, template: photo.tiles[0], type: 'image/jpeg' },
  ] : []
}

/** Per base layer whether its whole map is on this device – a full phone can have dropped tiles of it since the
 *  download. Empty when the record cannot be read. A map the station's server does not offer, or one that `known`
 *  has already, is left out. */
export async function heldMaps(known: ReadonlyMap<string, unknown> = new Map()): Promise<Map<string, 'held' | 'missing'>> {
  const out = new Map<string, 'held' | 'missing'>()
  const wanted = maps().filter(({ layer }) => !known.has(layer))
  const kept = wanted.length ? await idbRead<Held>(HELD_KEY) : null
  if (!kept?.ok) return out
  // an Einsatz saved for offline can take a tile over as its own (lib/tileStore): it still is on the device
  const [own, map] = kept.value ? await Promise.all([tileUrls('station'), tileUrls('map')]) : [[], []]
  if (!own || !map) return out
  const tiles = new Set([...own, ...map])
  for (const { id, layer } of wanted) {
    const urls = kept.value?.[id]?.urls
    if (urls) out.set(layer, urls.every((url) => tiles.has(url)) ? 'held' : 'missing')
    else if (areaSnapshot().phase !== 'unavailable') out.set(layer, 'missing')
  }
  return out
}

/** One downloaded map as its tiles (the format is in backend app/offline_map). */
export function unpackMap(file: ArrayBuffer, template: string, type: string): { url: string; body: Blob }[] {
  let at = 4 + new DataView(file).getUint32(0)
  const { tiles } = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, at - 4))) as { tiles: [number, number, number, number][] }
  if (tiles.reduce((sum, [, , , size]) => sum + size, at) !== file.byteLength) throw new Error('incomplete map file')
  return tiles.map(([z, x, y, size]) => ({ url: fillTileTemplate(template, z, x, y), body: new Blob([file.slice(at, at += size)], { type }) }))
}

/** What the device really holds of these tiles. */
async function count(urls: readonly string[]) {
  const status = { count: 0, total: urls.length, bytes: 0, last: 0 }
  for (const url of urls) {
    const tile = await stationTile(url)
    if (!tile) continue
    status.count++
    status.bytes += tile.bytes
    status.last = Math.max(status.last, tile.at)
  }
  return status
}

export async function syncBasemap(signal: AbortSignal) {
  const [check, kept] = await Promise.all([idbRead<Check>(CHECK_KEY), idbRead<Held>(HELD_KEY)])
  const wanted = maps()
  // a map the station no longer has drops out here
  const held: Held = Object.fromEntries(wanted.flatMap(({ id }) => { const one = kept.ok && kept.value?.[id]; return one ? [[id, one]] : [] }))
  const urls = () => Object.values(held).flatMap((map) => map?.urls ?? [])
  let last: Check = (check.ok && check.value) || {}
  /** A map the device has not got yet is missing like a tile: one map alone never counts as whole. */
  const measure = async () => {
    const found = await count(urls())
    return { ...found, total: found.total && found.total + wanted.filter(({ id }) => !held[id]).length }
  }
  let status = await measure()
  const publish = (phase: AreaStatus['phase'], work?: AreaStatus['work']) => { if (!signal.aborted) publishArea({ ...last, ...status, phase, work }) }
  if (!wanted.length) return publish('unavailable')
  if (linkOffline()) return publish('offline')
  if (!await canDownloadArea()) return publish(status.count === status.total ? 'complete' : 'partial')

  const run = { changed: 0, loadedBytes: 0 }
  /** End of a run: remembered, so the next start still knows when the map was last checked. */
  const finish = async (phase: 'complete' | 'partial' | 'failed' | 'offline' | 'unavailable') => {
    if (signal.aborted) return
    const checked = Date.now()
    last = { ...run, checked, incomplete: phase !== 'complete', lastSuccess: phase === 'complete' ? checked : last.lastSuccess }
    publish(phase)
    await idbSet(CHECK_KEY, last)
  }
  // a stopped run leaves no «running» behind
  const stop = () => publishArea({ ...areaSnapshot(), phase: undefined, work: undefined })
  signal.addEventListener('abort', stop, { once: true })
  publish('running')
  try {
    let missing = false
    for (const { id, template, type } of wanted) {
      const mine = held[id]
      const whole = !!mine && (await count(mine.urls)).count === mine.urls.length
      const answer = await apiRequestRaw(`/api/reference/${id}`, { signal, headers: whole ? { 'If-None-Match': mine.etag } : {} }, DOWNLOAD_TIMEOUT_MS)
      if (signal.aborted) return
      if (answer.status === 304) continue
      if (answer.status === 404) { missing = true; continue }
      if (!answer.ok) await throwResponseError(answer)
      const budget = await estimateStorage()
      if (budget && budget.free < freeFloor()) return await finish('partial')
      const file = await answer.arrayBuffer()
      const tiles = unpackMap(file, template, type)
      run.loadedBytes += file.byteLength
      const at = Date.now()
      for (const [i, tile] of tiles.entries()) {
        if (signal.aborted) return
        if (!await storeStationTile(tile.url, tile.body, at)) { status = await measure(); return await finish('partial') }
        run.changed++
        if (i % 32 === 0) publish('running', { items: tiles.length, done: i, total: tiles.length })
      }
      held[id] = { etag: answer.headers.get('etag') ?? '', urls: tiles.map((tile) => tile.url) }
      await idbSet(HELD_KEY, held)
    }
    await pruneStationTiles(new Set(urls()))
    status = await measure()
    await finish(missing ? 'unavailable' : status.count === status.total ? 'complete' : 'partial')
  } catch (error) {
    await finish(linkOffline() || (error instanceof ApiError && error.status === 0 && error.timedOut === false) ? 'offline' : 'failed')
    throw error
  } finally { signal.removeEventListener('abort', stop) }
}
