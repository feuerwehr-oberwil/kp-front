// «Karte & Objekte» — what the page «Dieses Gerät» lists on home in a browser (docs/karte-objekte.md ·
// Offline; WebDevicePage · `readiness`): what this device
// really holds for the viewer. Every row is PROBED when the page opens (lib/karte/availability) — the catalogue and
// the register answers in IndexedDB, the plan PDFs and the base map in the service worker's
// caches, plus the native app's plan folder — and nothing reads «●» on a guess. No «ganze Station
// herunterladen» in the browser: that would be several GB (owner, 16.10.2026); the native app
// syncs every plan and the Einsatzgebiet's base map (lib/native).

import { useEffect, useState } from 'react'
import { appConfig } from '../../config/appConfig'
import { storedBuildings } from '../../lib/karte/stationBuildings'
import { storedAddresses } from '../../lib/karte/stationAddresses'
import { warmRegisters } from '../../lib/karte/stationRegisterWarmup'
import { cx } from '../../lib/cx'
import { fmtFileSize } from '../../lib/format'
import { fmtDay } from '../../lib/buildingCard'
import { isStandalone } from '../../lib/installPrompt'
import { isNativeApp } from '../../lib/nativePlatform'
import { estimateStorage } from '../../lib/storageBudget'
import { storedBuildingCount, storedStationObjects, type StationObject } from '../../lib/api/stationReference'
import { cacheProbeable, deviceRows, planKey, planLamp, type DeviceFacts, type DeviceRow as Row, type Lamp } from '../../lib/karte/availability'
import { heldPlanPages } from './useKarteOffline'
import { ListCard, ListRow } from '../ListRow'
import { DeviceRow } from './DevicePage'
import page from './DevicePage.module.css'
import s from './Karte.module.css'
import { useReportOfflineState } from '../panels/deviceState'

export function LampDot({ lamp, className }: { lamp: Lamp; className?: string }) {
  return <span className={cx(s.lamp, lamp === 'part' && s.lampPart, lamp === 'online' && s.lampOff, className)} aria-hidden />
}

/** True while the native app waits for its one-time plan folder pick (the page's «Ordner wählen»). */
async function nativeFolderMissing() {
  if (!isNativeApp()) return false
  try { return (await import('../../lib/native/planSync')).snapshot().phase === 'folder' } catch { return false }
}

/** Plans of the whole catalogue that open on this device — their PDF or their tiles
 *  (lib/karte/availability · planLamp; a tiled sheet opened online never stores its PDF). */
async function heldPlanCount(objects: readonly StationObject[]): Promise<DeviceFacts['plans']> {
  const plans = objects.flatMap((o) => o.plans)
  // the native plan folder answers without a service worker (lib/native/planSync)
  if (!cacheProbeable() && !isNativeApp()) return null
  const [held, folderMissing] = await Promise.all([heldPlanPages(plans), nativeFolderMissing()])
  return { held: plans.filter((p) => planLamp({ ...held[planKey(p)], meta: null }) !== 'online').length, total: plans.length, folderMissing }
}

const ROW_ICON: Record<string, string> = {
  catalogue: 'search', map: 'map', plans: 'doc', buildings: 'building', hazmat: 'warn', address: 'pin', storage: 'storage',
}

export function KarteDeviceRows({ offline, objects, map }: {
  offline: boolean
  /** the catalogue the viewer shows (for the plan count) */
  objects: readonly StationObject[]
  /** the base map of the current view, from the viewer's own coverage probe: undefined while it runs,
   *  null when it cannot tell */
  map: DeviceFacts['map'] | undefined
}) {
  const C = appConfig.copy.karte.device
  const [facts, setFacts] = useState<Omit<DeviceFacts, 'offline' | 'map'> | null>(null)
  useEffect(() => {
    let alive = true
    const probe = async () => {
      const [stored, buildings, plans, budget, register, gwr] = await Promise.all([
        storedStationObjects(), storedBuildingCount(), heldPlanCount(objects), estimateStorage(), storedAddresses(), storedBuildings(),
      ])
      if (!alive) return
      setFacts({
        catalogue: stored ? { count: stored.objects.length, generatedAt: stored.generatedAt ?? null } : null,
        addresses: register && { count: register.rows.length, generatedAt: register.generatedAt },
        areaBuildings: gwr && { count: Object.keys(gwr.rows).length, generatedAt: gwr.generatedAt },
        buildings,
        plans,
        storageFree: budget?.free ?? null,
      })
    }
    // …and once more when the registers have come: right after a login they are still on their way
    void probe().then(async () => {
      if (offline) return
      await warmRegisters()
      if (alive) await probe()
    })
    return () => { alive = false }
  }, [objects, offline])
  const rows = facts ? deviceRows({ ...facts, offline, map: map ?? null }, C, { day: fmtDay, size: fmtFileSize }) : null
  // without the catalogue nothing is found offline, a full device keeps nothing new, and with no map or
  // no plan at all the device is not ready – nor with a map nobody can check (zoomed too far out). A part of them is normal: a browser holds what was looked at
  const lacks = (r: Row) => r.lamp !== 'device' && (r.key === 'catalogue' || r.key === 'storage'
    || (r.key === 'map' && map === 'far') || (r.lamp === 'online' && (r.key === 'map' || (r.key === 'plans' && facts?.plans?.total !== 0))))
  // the state of the device (panels/deviceState); the map's own probe answers a moment later
  useReportOfflineState(!rows || map === undefined ? null
    : rows.some((r) => r.key === 'catalogue' && r.lamp === 'online') ? 'red'
      : !isStandalone() || rows.some(lacks) ? 'warn' : 'ok')
  const { offlineScreen: c, devicePage: d } = appConfig.copy.karte
  return <>
    <ListCard role="list">
      {rows ? rows.filter((r) => r.key !== 'weather').map((r) => {
        const matters = lacks(r)
        return <DeviceRow key={r.key} role="listitem" data-lamp={r.lamp} icon={ROW_ICON[r.key]} title={r.title} sub={r.sub}
          status={r.lamp === 'device' ? 'ready' : matters ? 'warn' : 'quiet'}
          word={r.lamp === 'device' ? C.lampWord.device
            : matters && ((r.key === 'map' && (map == null || map === 'far')) || (r.key === 'plans' && !facts?.plans)) ? c.notChecked
              : r.lamp === 'part' ? c.partial : matters ? c.unavailable : ''} />
      }) : <ListRow title={<span className={s.skeleton} style={{ display: 'block', width: '60%' }} />} />}
    </ListCard>
    <p className={page.note}>{d.onlineOnly} {isNativeApp() ? C.footNative : C.foot}</p>
  </>
}
