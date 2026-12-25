import { useEffect, useState } from 'react'
import { visibleInterval } from '../visibleInterval'
import { markSetupShown } from '../openOfflineScreen'
// Probe local records without starting a network request. The refresh button uses the same
// read-through loaders and raster scheduler as the signed-in field app.
import { appConfig } from '../../config/appConfig'
import { loadStationObjects, storedStationObjects, withRetiredKinds, storedBuildingCount, type StationObjects } from '../api/stationReference'
import { loadAddressRegister, storedAddresses } from '../karte/stationAddresses'
import { loadBuildings, storedBuildings } from '../karte/stationBuildings'
import { cacheProbeable, deviceRows } from '../karte/availability'
import { getDeploymentConfig, referenceLayersFromConfig } from '../deploymentConfig'
import { estimateStorage } from '../storageBudget'
import { fmtDay } from '../buildingCard'
import { fillTemplate, fmtFileSize } from '../format'
import type { ReadThroughSource } from '../idb'
import { ApiError } from '../api'
import { heldLayerFile } from '../compactReference'
import { sync } from './planSync'

type RegisterKey = 'address' | 'buildings' | 'catalogue'
type RegisterResult = { signature: string; changed: boolean } | 'offline' | 'failed'
const results = new Map<RegisterKey, RegisterResult>()
const catalogueSignature = (value: StationObjects) => JSON.stringify(withRetiredKinds(value).objects)

async function refreshRegister<T extends { generatedAt?: string | null }>(key: RegisterKey, read: () => Promise<T | null>,
  load: () => Promise<{ source: ReadThroughSource; value: T; error?: unknown } | void>, signature: (value: T) => string | null | undefined = value => value.generatedAt) {
  try {
    const before = await read()
    const result = await load()
    if (!result) return
    if (result.source !== 'network') throw result.error
    const after = signature(result.value)
    if (after) results.set(key, { signature: after, changed: !before || signature(before) !== after })
  } catch (error) {
    const offline = navigator.onLine === false || error instanceof TypeError || (error instanceof ApiError && error.status === 0 && error.timedOut === false)
    results.set(key, offline ? 'offline' : 'failed')
  }
}

let refreshing: Promise<unknown> | undefined
export function refreshDevice() {
  if (!refreshing) {
    results.clear()
    const plans = sync()
    if (navigator.onLine === false) return plans
    window.dispatchEvent(new Event('kp-native-sync'))
    refreshing = Promise.allSettled([plans, refreshRegister('address', storedAddresses, loadAddressRegister),
      refreshRegister('buildings', storedBuildings, loadBuildings), refreshRegister('catalogue', storedStationObjects, loadStationObjects, catalogueSignature)])
      .finally(() => { refreshing = undefined })
  }
  return refreshing
}

async function readOfflineFacts(revision: number, measureStorage: boolean) {
  const [objects, buildings, register, addresses, budget] = await Promise.all([
    storedStationObjects(), storedBuildingCount(), storedBuildings(), storedAddresses(), measureStorage ? estimateStorage() : null,
  ])
  const c = appConfig.copy.karte
  const rows = deviceRows({
    offline: !navigator.onLine, map: null, plans: null, buildings, storageFree: null,
    catalogue: objects && { count: objects.objects.length, generatedAt: objects.generatedAt ?? null },
    addresses: addresses && { count: addresses.rows.length, generatedAt: addresses.generatedAt },
    areaBuildings: register && { count: Object.keys(register.rows).length, generatedAt: register.generatedAt },
  }, c.device, { day: fmtDay, size: fmtFileSize }).filter(r => r.key !== 'plans' && r.key !== 'map')
  const layers = referenceLayersFromConfig().flatMap(l => l.geojson?.startsWith('/api/reference/geo:') ? [l.geojson] : [])
  const held = cacheProbeable() ? await Promise.all(layers.map(url => heldLayerFile(url, { cacheName: 'station-geodata' }).catch(() => null))) : null
  const layerSizes = await Promise.all((measureStorage ? held ?? [] : []).map(async response => {
    if (!response) return response === null ? null : 0
    const length = response.headers.get('content-length')
    if (length && /^\d+$/.test(length) && !response.headers.has('content-encoding')) return Number(length)
    return response.blob().then(blob => blob.size, () => null)
  }))
  const layersMeasured = !layers.length || (held !== null && layerSizes.every(size => size !== null))
  const layerBytes = layerSizes.reduce<number>((sum, size) => sum + (size ?? 0), 0)
  const count = held?.filter(Boolean).length ?? 0
  rows.push({ key: 'layers', title: c.tools.layers,
    lamp: count && count === layers.length ? 'device' : count ? 'part' : 'online',
    sub: held ? fillTemplate(c.offlineScreen.counts, { n: count, m: layers.length }) : c.device.mapUnknown })
  // Actual serialized register payloads. IndexedDB allocation overhead is not exposed.
  const registerBytes = measureStorage ? [objects, register, addresses].reduce((sum, record) =>
    sum + (record ? new Blob([JSON.stringify(record)]).size : 0), layerBytes) : undefined
  const keys = ['catalogue', 'address', 'buildings', 'layers', 'hazmat', 'weather'] as const
  const metadata = {
    catalogue: { count: objects?.objects.length, date: objects?.generatedAt },
    address: { count: addresses?.rows.length, date: addresses?.generatedAt },
    buildings: { count: register ? Object.keys(register.rows).length : buildings || undefined, date: register?.generatedAt },
  }
  return { revision, rows: keys.flatMap(key => {
    const row = rows.find(item => item.key === key)
    if (!row) return []
    const meta = key === 'catalogue' || key === 'address' || key === 'buildings' ? metadata[key] : null
    const date = fmtDay(meta?.date).slice(0, 6)
    const result = key === 'catalogue' || key === 'address' || key === 'buildings' ? results.get(key) : undefined
    const signature = typeof result === 'object' && key === 'catalogue' && objects ? catalogueSignature(objects) : meta?.date
    const compared = typeof result === 'object' && result.signature === signature ? result : undefined
    const countText = meta?.count?.toLocaleString('fr-CH')
    const baseSub = key === 'layers' && held ? fillTemplate(c.offlineScreen.counts, { n: count, m: layers.length })
      : [countText, date && fillTemplate(c.device.catalogueStand, { d: date })].filter(Boolean).join(' · ')
    const sub = compared?.changed ? [countText, fillTemplate(c.offlineScreen.newStand, { d: date })].filter(Boolean).join(' · ')
      : compared ? [baseSub, c.offlineScreen.unchanged].filter(Boolean).join(' · ') : baseSub
    return [{ ...row, sub, baseSub, issue: typeof result === 'string' ? result : undefined, compared: !!compared, required: key !== 'weather' && (key !== 'buildings' || getDeploymentConfig().map?.buildingRegister !== false)
      && (key !== 'layers' || layers.length > 0),
      title: key === 'layers' ? c.tools.layers : c.offlineScreen[key] }]
  }), budget, registerBytes, layersMeasured }
}

/** Re-probe local registers on return and after refresh. The map dot skips storage measurements. */
export function useOfflineFacts(setup: boolean, revision: number, measureStorage = true) {
  const [facts, setFacts] = useState<Awaited<ReturnType<typeof readOfflineFacts>>>()
  useEffect(() => { if (setup) markSetupShown() }, [setup])
  useEffect(() => {
    let active = true
    const stop = visibleInterval(() => {
      void readOfflineFacts(revision, measureStorage).then(next => { if (active) setFacts(next) })
    }, 30000)
    return () => { active = false; stop() }
  }, [revision, measureStorage])
  return facts
}
