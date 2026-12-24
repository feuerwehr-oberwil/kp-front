// Station-wide native raster copy. Reuse the plan scheduler and the renderer’s exact URL templates.
import { builtinLayers } from '../../data/demoIncident'
import { apiGet, ApiError, eitherSignal, timeoutSignal } from '../api'
import { loadStationObjects } from '../api/stationReference'
import { keyCartoTileTemplates, retinaCartoTileTemplates } from '../carto'
import { loadDeploymentConfig, getDeploymentConfig, referenceLayersFromConfig } from '../deploymentConfig'
import { idbRead, idbSet } from '../idb'
import { pruneStationTiles, stationTile, storeStationTile } from './stationTileStore'
import { estimateStorage } from '../storageBudget'
import { areaSnapshot, publishArea, type AreaStatus } from '../stationRasterStatus'
import { canDownloadArea } from './areaNetwork'
import { emptyArea, extendArea, margin, planArea } from './basemapArea'
import type { LngLatBounds } from '../offlineTiles'

async function stationBounds(signal: AbortSignal) {
  const bounds = emptyArea()
  const municipalities = getDeploymentConfig().map?.serviceArea?.municipalities ?? []
  if (municipalities.length) {
    for (const bfs of municipalities) {
      const url = 'https://api3.geo.admin.ch/rest/services/api/MapServer/ch.swisstopo.swissboundaries3d-gemeinde-flaeche.fill/'
      const res = await fetch(url + bfs + '?geometryFormat=geojson&sr=4326&returnGeometry=true', { signal: eitherSignal(timeoutSignal(15000), signal) })
      if (!res.ok) throw new Error('municipality')
      const part = emptyArea()
      extendArea(part, (await res.json()).feature)
      if (!Number.isFinite(part.west)) throw new Error('missing boundary')
      extendArea(bounds, [[part.west, part.south], [part.east, part.north]])
    }
  } else {
    // a cached catalogue cannot confirm the area: the check failed, the held tiles stay as they are
    const { value, source } = await loadStationObjects()
    if (source !== 'network') throw new Error('catalogue')
    for (const object of value.objects) extendArea(bounds, [object.lng, object.lat])
    for (const { geojson } of referenceLayersFromConfig()) {
      if (geojson?.startsWith('/api/reference/')) extendArea(bounds, await apiGet<unknown>(geojson, { signal }))
    }
  }
  if (!Number.isFinite(bounds.west)) throw new Error('empty area')
  return municipalities.length ? bounds : margin(bounds)
}

const resultKey = 'native-station-raster-check'
// Read again after async tile operations: the radio can change state mid-copy.
const linkOffline = () => navigator.onLine === false

/** Count committed records, then refresh only missing or expired images with three workers.
 *  `confirmed` is false when the area came from the device copy (no server asked): such a run
 *  recounts and may fill gaps, but a run that fetched nothing is not a new check. */
export async function copyArea(urls: string[], allow: () => Promise<boolean>, signal?: AbortSignal, confirmed = true) {
  const { checked, changed: lastChanged, loadedBytes: lastBytes, incomplete, lastSuccess } = areaSnapshot()
  const previous = { checked, changed: lastChanged, loadedBytes: lastBytes, incomplete, lastSuccess }
  const now = Date.now()
  const wanted = new Set(urls)
  const pending: { url: string; bytes: number }[] = []
  const status = { count: 0, total: wanted.size, bytes: 0, last: 0 }
  for (const url of wanted) {
    if (signal?.aborted) return
    const held = await stationTile(url)
    if (held) {
      status.count++
      status.bytes += held.bytes
      status.last = Math.max(status.last, held.at)
    }
    if (!held || now - held.at >= 30 * 86400000) pending.push({ url, bytes: held?.bytes ?? 0 })
  }
  if (linkOffline()) {
    if (!signal?.aborted) publishArea({ ...previous, ...status, phase: 'offline' })
    return
  }
  let changed = 0
  let loadedBytes = 0
  const progress = () => publishArea({ ...previous, ...status, phase: 'running',
    work: { items: pending.length, done: changed, total: pending.length } })
  if (signal?.aborted) return
  progress()
  await pruneStationTiles(wanted)
  const budget = await estimateStorage()
  // Reserve growth before yielding to a concurrent writer.
  const reserve = budget ? Math.max(500_000_000, budget.quota * 0.1) : 0
  let remaining = Math.min(240_000_000 - status.bytes, budget ? budget.free - reserve : Infinity)
  let index = 0
  let stopped = false
  let failed = false
  let unreachable = false
  async function work() {
    while (!signal?.aborted && !stopped && index < pending.length) {
      if (!await allow()) { stopped = true; break }
      const item = pending[index++]
      if (!item) break
      try {
        const res = await fetch(item.url, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: eitherSignal(timeoutSignal(10000), signal) })
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) { failed = true; continue }
        const body = await res.blob()
        loadedBytes += body.size
        const at = Date.now()
        const growth = Math.max(0, body.size - item.bytes)
        if (growth > remaining) { stopped = true; break }
        remaining -= growth
        if (!body.size || !await storeStationTile(item.url, body, at)) { stopped = true; break }
        if (!item.bytes) status.count++
        status.bytes += body.size - item.bytes
        status.last = at
        changed++
        if (!signal?.aborted && (pending.length < 16 || changed % 16 === 0)) progress()
      } catch (error) {
        if (error instanceof TypeError) { unreachable = true; stopped = true }
        else {
          failed = true
          if (error instanceof DOMException && error.name === 'TimeoutError') stopped = true
        }
      }
    }
  }
  await Promise.all([work(), work(), work()])
  if (!signal?.aborted && !confirmed && !changed && !failed && !unreachable) {
    publishArea({ ...previous, ...status, phase: pending.length ? 'partial' : 'complete' })
    return
  }
  if (!signal?.aborted) {
    const offline = unreachable || linkOffline()
    const checked = Date.now()
    const result = { checked, changed, loadedBytes, incomplete: failed || stopped || offline,
      lastSuccess: failed || stopped || offline ? lastSuccess : checked }
    publishArea({ ...status, ...result, phase: offline ? 'offline' : failed ? 'failed' : stopped ? 'partial' : 'complete' })
    await idbSet(resultKey, result)
  }
}

export async function syncBasemap(signal: AbortSignal) {
  const saved = await idbRead<Pick<AreaStatus, 'checked' | 'loadedBytes' | 'changed' | 'incomplete' | 'lastSuccess'>>(resultKey)
  if (signal.aborted) return
  const before = areaSnapshot()
  publishArea({ ...before, ...(saved.ok && saved.value), phase: linkOffline() ? 'offline' : 'running', work: undefined })
  const stop = () => publishArea({ ...areaSnapshot(), phase: before.phase === 'running' ? undefined : before.phase, work: undefined })
  signal.addEventListener('abort', stop, { once: true })
  try {
    await refreshArea(signal)
    if (!signal.aborted && areaSnapshot().phase === 'running') stop()
  } catch (error) {
    if (!signal.aborted) {
      const offline = linkOffline() || error instanceof TypeError || (error instanceof ApiError && error.status === 0 && error.timedOut === false)
      const state = areaSnapshot()
      const result = { checked: Date.now(), lastSuccess: state.lastSuccess, changed: 0, loadedBytes: 0, incomplete: true }
      publishArea({ ...state, ...result, phase: offline ? 'offline' : 'failed', work: undefined })
      await idbSet(resultKey, result)
    }
    throw error
  } finally { signal.removeEventListener('abort', stop) }
}

async function refreshArea(signal: AbortSignal) {
  const key = 'native-station-raster-bounds'
  const cached = await idbRead<LngLatBounds>(key)
  let bounds = cached.ok ? cached.value : null
  const confirmed = await canDownloadArea()
  if (confirmed) {
    await loadDeploymentConfig()
    bounds = await stationBounds(signal)
    if (signal.aborted) return
    await idbSet(key, bounds)
  }
  if (!bounds) return
  const groups = builtinLayers().filter(l => l.id === 'base-carto' || l.id === 'base-air')
    .map(l => keyCartoTileTemplates(retinaCartoTileTemplates(l)))
    .flatMap(l => [l.tiles ?? [], l.nightTiles ?? []].filter(g => g.length))
  const plan = planArea(bounds, groups)
  if (!plan.urls.length) return
  performance.clearMarks('station-raster-estimate')
  performance.mark('station-raster-estimate', { detail: {
    tiles: plan.urls.length, bytes: plan.estimatedBytes, minZoom: 8, maxZoom: plan.maxZoom,
  } })
  await copyArea(plan.urls, canDownloadArea, signal, confirmed)
}
