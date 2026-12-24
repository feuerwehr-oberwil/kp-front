// «Karte & Objekte» — the «Offline» part of «Dieses Gerät» on home (docs/karte-objekte.md ·
// Offline; SettingsSheet · `readiness`, a sheet of its own until 13.11.2026, M9): what this device
// really holds for the viewer. The sheet opens scrolled to it from the bar's «Offline» chip and
// from the «Keine Basiskarte» Meldung. Every row is PROBED when the sheet opens (lib/karte/availability) — the catalogue and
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
import { cacheProbeable, deviceRows, planKey, planLamp, type DeviceFacts, type Lamp } from '../../lib/karte/availability'
import { heldPlanPages } from './useKarteOffline'
import { ListCard, ListRow } from '../ListRow'
import s from './Karte.module.css'
import { useReportOfflineState } from '../panels/deviceState'

export function LampDot({ lamp, className }: { lamp: Lamp; className?: string }) {
  return <span className={cx(s.lamp, lamp === 'part' && s.lampPart, lamp === 'online' && s.lampOff, className)} aria-hidden />
}

/** True while the native app waits for its one-time plan folder pick (the readiness pill's «Ordner wählen»). */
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

export function KarteDeviceRows({ offline, objects, map }: {
  offline: boolean
  /** the catalogue the viewer shows (for the plan count) */
  objects: readonly StationObject[]
  /** the base map of the current view, from the viewer's own coverage probe */
  map: DeviceFacts['map']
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
  const rows = facts ? deviceRows({ ...facts, offline, map }, C, { day: fmtDay, size: fmtFileSize }) : null
  // the Einstellungen' summary (panels/deviceState): no catalogue on the device = nothing to find
  // offline, the operator is needed; a browser tab or low storage is a hint
  useReportOfflineState(!rows ? null
    : rows.some((r) => r.key === 'catalogue' && r.lamp === 'online') ? 'red'
      : !isStandalone() || rows.some((r) => r.key === 'storage' && r.lamp === 'part') ? 'warn' : 'ok')
  return (
    <div className={s.deviceRows}>
      <p className={s.deviceLead}>{offline ? C.leadOffline : C.leadOnline}</p>
      {rows ? (
        <ListCard role="list">
          {rows.map((r) => (
            <ListRow key={r.key} role="listitem" data-lamp={r.lamp} lead={<LampDot lamp={r.lamp} />} title={r.title}
              sub={<>{r.sub}<span className="sr-only">{C.lampWord[r.lamp]}</span></>} />
          ))}
        </ListCard>
      ) : (
        <ListCard><ListRow title={<span className={s.skeleton} style={{ display: 'block', width: '60%' }} />} /></ListCard>
      )}
      {!isStandalone() && <div className={cx(s.note, s.amber)}><span>{C.browserTab}</span></div>}
      <div className={s.src}>{isNativeApp() ? C.footNative : C.foot}</div>
    </div>
  )
}
