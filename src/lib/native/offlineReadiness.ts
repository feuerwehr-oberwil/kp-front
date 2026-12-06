import { useEffect, useState } from 'react'
import { visibleInterval } from '../visibleInterval'
import { markSetupShown } from '../openOfflineScreen'
// Probe local records without starting a network request. The refresh button uses the same
// read-through loaders and raster scheduler as the signed-in field app.
import { appConfig } from '../../config/appConfig'
import { loadStationObjects, storedStationObjects, storedBuildingCount } from '../api/stationReference'
import { loadAddresses, storedAddresses } from '../karte/stationAddresses'
import { loadBuildings, storedBuildings } from '../karte/stationBuildings'
import { cacheProbeable, deviceRows } from '../karte/availability'
import { getDeploymentConfig, referenceLayersFromConfig } from '../deploymentConfig'
import { estimateStorage } from '../storageBudget'
import { fmtDay } from '../buildingCard'
import { fillTemplate, fmtFileSize } from '../format'
import { sync } from './planSync'

export async function refreshDevice() {
  window.dispatchEvent(new Event('kp-native-sync'))
  await Promise.allSettled([sync(), loadAddresses(), loadBuildings(), loadStationObjects()])
}

async function readOfflineFacts() {
  const [objects, buildings, register, addresses, budget] = await Promise.all([
    storedStationObjects(), storedBuildingCount(), storedBuildings(), storedAddresses(), estimateStorage(),
  ])
  const c = appConfig.copy.karte
  const rows = deviceRows({
    offline: !navigator.onLine, map: null, plans: null, buildings, storageFree: null,
    catalogue: objects && { count: objects.objects.length, generatedAt: objects.generatedAt ?? null },
    addresses: addresses && { count: addresses.rows.length, generatedAt: addresses.generatedAt },
    areaBuildings: register && { count: Object.keys(register.rows).length, generatedAt: register.generatedAt },
  }, c.device, { day: fmtDay, size: fmtFileSize }).filter(r => r.key !== 'plans' && r.key !== 'map')
  const layers = referenceLayersFromConfig().flatMap(l => l.geojson?.startsWith('/api/reference/geo:') ? [l.geojson] : [])
  const held = cacheProbeable() ? await Promise.all(layers.map(url => caches.match(url, { cacheName: 'station-geodata' }).catch(() => null))) : null
  const layerSizes = await Promise.all((held ?? []).map(async response => {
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
  const registerBytes = [objects, register, addresses].reduce((sum, record) =>
    sum + (record ? new Blob([JSON.stringify(record)]).size : 0), 0)
  const keys = ['catalogue', 'address', 'buildings', 'layers', 'hazmat', 'weather'] as const
  const metadata = {
    catalogue: { count: objects?.objects.length, date: objects?.generatedAt },
    address: { count: addresses?.rows.length, date: addresses?.generatedAt },
    buildings: { count: register ? Object.keys(register.rows).length : buildings || undefined, date: register?.generatedAt },
  }
  return { rows: keys.flatMap(key => {
    const row = rows.find(item => item.key === key)
    if (!row) return []
    const meta = key === 'catalogue' || key === 'address' || key === 'buildings' ? metadata[key] : null
    const date = fmtDay(meta?.date).slice(0, 6)
    const sub = key === 'layers' && held ? fillTemplate(c.offlineScreen.counts, { n: count, m: layers.length })
      : [meta?.count?.toLocaleString('fr-CH'), date && fillTemplate(c.device.catalogueStand, { d: date })].filter(Boolean).join(' · ')
    return [{ ...row, sub, required: key !== 'weather' && (key !== 'buildings' || getDeploymentConfig().map?.buildingRegister !== false)
      && (key !== 'layers' || layers.length > 0),
      title: key === 'layers' ? c.tools.layers : c.offlineScreen[key] }]
  }), budget, registerBytes: registerBytes + layerBytes, layersMeasured }
}

/** Re-probe visible register tiles on return to the screen and after a manual refresh. */
export function useOfflineFacts(setup: boolean, revision: number) {
  const [facts, setFacts] = useState<Awaited<ReturnType<typeof readOfflineFacts>>>()
  useEffect(() => { if (setup) markSetupShown() }, [setup])
  useEffect(() => {
    let active = true
    const stop = visibleInterval(() => {
      void readOfflineFacts().then(next => { if (active) setFacts(next) })
    }, 30000)
    return () => { active = false; stop() }
  }, [revision])
  return facts
}
