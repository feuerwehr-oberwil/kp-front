// Station-wide native raster copy. Reuse the plan scheduler and the renderer’s exact URL templates.
import { layers } from '../../data/demoIncident'
import { apiGet, eitherSignal, timeoutSignal } from '../api'
import { loadStationObjects } from '../api/stationReference'
import { keyCartoTileTemplates, retinaCartoTileTemplates } from '../carto'
import { loadDeploymentConfig, getDeploymentConfig, referenceLayersFromConfig } from '../deploymentConfig'
import { idbRead, idbSet } from '../idb'
import { pruneStationTiles, stationTile, storeStationTile } from './stationTileStore'
import { estimateStorage } from '../storageBudget'
import { areaSnapshot, publishArea } from '../stationRasterStatus'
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
    const { value } = await loadStationObjects()
    for (const object of value.objects) extendArea(bounds, [object.lng, object.lat])
    for (const { geojson } of referenceLayersFromConfig()) {
      if (geojson?.startsWith('/api/reference/')) extendArea(bounds, await apiGet<unknown>(geojson, { signal }))
    }
  }
  if (!Number.isFinite(bounds.west)) throw new Error('empty area')
  return municipalities.length ? bounds : margin(bounds)
}

/** Count committed records, then refresh only missing or expired images with three workers. */
export async function copyArea(urls: string[], allow: () => Promise<boolean>, signal?: AbortSignal) {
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
  publishArea({ ...status, phase: 'running' })
  await pruneStationTiles(wanted)
  const budget = await estimateStorage()
  // Reserve growth before yielding to a concurrent writer.
  const reserve = budget ? Math.max(500_000_000, budget.quota * 0.1) : 0
  let remaining = Math.min(240_000_000 - status.bytes, budget ? budget.free - reserve : Infinity)
  let index = 0
  let stopped = false
  let failed = false
  async function work() {
    while (!signal?.aborted && !stopped && index < pending.length) {
      if (!await allow()) { stopped = true; break }
      const item = pending[index++]
      if (!item) break
      try {
        const res = await fetch(item.url, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: eitherSignal(timeoutSignal(10000), signal) })
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) { failed = true; continue }
        const body = await res.blob()
        const at = Date.now()
        const growth = Math.max(0, body.size - item.bytes)
        if (growth > remaining) { stopped = true; break }
        remaining -= growth
        if (!body.size || !await storeStationTile(item.url, body, at)) { stopped = true; break }
        if (!item.bytes) status.count++
        status.bytes += body.size - item.bytes
        status.last = at
        if (index % 16 === 0) publishArea({ ...status, phase: 'running' })
      } catch { failed = true }
    }
  }
  await Promise.all([work(), work(), work()])
  if (!signal?.aborted) publishArea({ ...status, phase: failed ? 'failed' : stopped ? 'partial' : 'complete' })
}

export async function syncBasemap(signal: AbortSignal) {
  try { await refreshArea(signal) } catch (error) {
    if (!signal.aborted) publishArea({ ...areaSnapshot(), phase: 'failed' })
    throw error
  }
}

async function refreshArea(signal: AbortSignal) {
  const key = 'native-station-raster-bounds'
  const cached = await idbRead<LngLatBounds>(key)
  let bounds = cached.ok ? cached.value : null
  if (await canDownloadArea()) {
    await loadDeploymentConfig()
    bounds = await stationBounds(signal)
    if (signal.aborted) return
    await idbSet(key, bounds)
  }
  if (!bounds) return
  const groups = layers.filter(l => l.id === 'base-carto' || l.id === 'base-air')
    .map(l => keyCartoTileTemplates(retinaCartoTileTemplates(l)))
    .flatMap(l => [l.tiles ?? [], l.nightTiles ?? []].filter(g => g.length))
  const plan = planArea(bounds, groups)
  if (!plan.urls.length) return
  performance.clearMarks('station-raster-estimate')
  performance.mark('station-raster-estimate', { detail: {
    tiles: plan.urls.length, bytes: plan.estimatedBytes, minZoom: 8, maxZoom: plan.maxZoom,
  } })
  await copyArea(plan.urls, canDownloadArea, signal)
}
