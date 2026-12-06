// Native station downloads. Every progress bar uses verified files or committed raster tiles.
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, fmtFileSize, formatTime } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { Capacitor } from '@capacitor/core'
import { choosePlanFolder, pausePlans, plansUsable, snapshot, subscribe, sync } from '../../lib/native/planSync'
import { folder } from '../../lib/native/planSync/files'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { AlarmReadinessRows } from './AlarmReadiness'
import { LampDot } from './KarteDevice'
import { useOfflineFacts, refreshDevice } from '../../lib/native/offlineReadiness'
import s from './OfflineScreen.module.css'

function Dataset({ title, state, ready, count, total, bytes, totalBytes, sub, children }: {
  title: string; state: string; ready: boolean; count: number; total: number; bytes: number
  totalBytes?: number; sub?: string; children?: ReactNode
}) {
  const c = appConfig.copy.karte.offlineScreen
  return <ListCard className={s.card}>
    <div className={s.line}><LampDot lamp={ready ? 'device' : 'part'} /><strong>{title}</strong><span className={s.chip}>{state}</span></div>
    {(total > 0 || ready) && <>
      <div className={s.meta}><span>{fillTemplate(c.counts, { n: count, m: total })}</span><span>{fmtFileSize(bytes)}{totalBytes != null && !ready && ' / ' + fmtFileSize(totalBytes)}</span></div>
      <progress aria-label={title} max={total || 1} value={total ? count : 1} />
    </>}
    {sub && <small>{sub}</small>}{children && <div className={s.actions}>{children}</div>}
  </ListCard>
}

export default function OfflineScreen({ setup, onSetup, onDetails, onClose }: {
  setup: boolean; onSetup: () => void; onDetails: () => void; onClose: () => void
}) {
  const c = appConfig.copy.karte.offlineScreen
  const p = appConfig.copy.karte.planCopy
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  useScreenBack(setup ? onDetails : onClose, { foreground: true })
  const facts = useOfflineFacts(setup, revision)
  const refresh = async () => {
    setRefreshing(true)
    try { await refreshDevice() } finally { setRefreshing(false); setRevision(n => n + 1) }
  }
  const folderError = () => toast(p.folderError, { tone: 'fail' })
  const needsFolder = plan.phase === 'folder'
  const canRepick = Capacitor.getPlatform() === 'android' && plan.folderName && plan.phase !== 'running'
  const pick = (needsFolder || canRepick) && <Button onClick={() => void choosePlanFolder().catch(folderError)}>{needsFolder ? p.pick : c.repick}</Button>
  const last = (time: number) => time ? fillTemplate(c.last, { t: formatTime(new Date(time)) }) : ''
  const planSub = [plan.folderName, plan.phase === 'failed' && p[plan.reason], plan.skippedDeletes && p.short, last(plan.last)].filter(Boolean).join(' · ')
  // every tile cached = ready offline, even when the last refresh failed or waited for Wi-Fi
  const ready = area.total > 0 && area.count === area.total
  const plansReady = plansUsable(plan)
  const downloads = <>
    <Dataset title={p.plans} state={plansReady ? c.complete : c[plan.phase]} ready={plansReady} {...plan} sub={planSub}>
      {!setup && pick}
      {!needsFolder && <>
        {plan.folderName && <Button onClick={() => void folder.show().catch(folderError)}>{p.show}</Button>}
        <Button onClick={() => plan.phase === 'running' ? pausePlans() : void sync()}>{plan.phase === 'running' ? c.pause : p.sync}</Button>
      </>}
    </Dataset>
    <Dataset title={p.area} state={area.phase === 'running' ? c.running : ready ? c.complete : area.phase ? c[area.phase] : area.total ? c.partial : c.pending} ready={ready} {...area} sub={last(area.last)} />
  </>
  const budget = facts?.budget
  const registerBytes = facts?.registerBytes
  const planBytes = plan.installedBytes ?? (plan.total > 0 || plan.phase === 'complete' ? plan.bytes : undefined)
  const mapBytes = area.total > 0 ? area.bytes : undefined
  const sizes = [
    { label: p.plans, bytes: planBytes },
    { label: appConfig.copy.karte.tools.map, bytes: mapBytes },
    { label: c.registers, bytes: registerBytes },
  ]
  const stored = sizes.reduce((sum, item) => sum + (item.bytes ?? 0), 0)
  const partial = sizes.some(item => item.bytes == null) || !facts?.layersMeasured
  const storedLabel = partial ? fillTemplate(c.atLeast, { size: fmtFileSize(stored) }) : fmtFileSize(stored)
  const registers = <div className={s.grid}>{facts?.rows.map(r => <ListCard key={r.key} className={s.tile}>
    <div className={s.line}><LampDot lamp={r.lamp} /><strong>{r.title}</strong></div><small>{r.sub}</small>
  </ListCard>)}</div>
  return <main className={s.screen} aria-label={setup ? c.setup : c.title}>
    <header><IconButton label={c.back} onClick={setup ? onDetails : onClose}><Icon id="chevron-left" /></IconButton>
      <h1>{setup ? c.setup : c.title}</h1>{!setup && <Button icon={<Icon id="rotate" />} disabled={refreshing} onClick={() => void refresh()}>{c.all}</Button>}
    </header>
    <div className={s.body} key={String(setup)}>
      {setup ? <ListCard className={s.card}>
        <strong>{c.hero}</strong><small>{c.intro}</small>
        <div className={s.meta}>{plan.totalBytes != null && <span>{p.plans} {fmtFileSize(plan.totalBytes)}</span>}
          {budget && <span>{fillTemplate(c.appFree, { free: fmtFileSize(budget.free) })}</span>}</div>
      </ListCard> : <ListCard className={s.card}><div className={s.line}><strong>{sizes.some(item => item.bytes != null) ? storedLabel : c.pending}</strong><small>{c.storage}</small></div>
        <div className={s.stack} aria-hidden>{sizes.map(item => <i key={item.label} style={{ flexGrow: item.bytes ?? 0 }} />)}</div>
        <div className={s.meta}>{sizes.map(item => item.bytes != null && <span key={item.label}>{item.label} {fmtFileSize(item.bytes)}</span>)}</div>
        {budget && <small>{fillTemplate(c.appFree, { free: fmtFileSize(budget.free) })}</small>}
      </ListCard>}
      {setup ? <>
        <ListCard><ListRow lead="1" title={p.pick} sub={plan.folderName || p.setup} end={pick} /></ListCard>
        <h2>2 · {c.load}</h2>
        {downloads}
        <details><summary>{c.registers}</summary>{registers}</details>
        <details><summary>3 · {appConfig.copy.karte.device.alarm.title}</summary><AlarmReadinessRows /></details>
        <ListCard><ListRow lead="4" title={c.verify} sub={c.check} /></ListCard>
        <Button variant="primary" onClick={onDetails}>{c.finish}</Button>
      </> : <>
        {downloads}
        <h2>{c.registers}</h2>{registers}
        <small>{[c.cadence, plan.last && fillTemplate(c.plansLast, { t: formatTime(new Date(plan.last)) })].filter(Boolean).join(' · ')}</small><Button onClick={onSetup}>{c.setup}</Button>
      </>}
    </div>
  </main>
}
