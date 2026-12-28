// «Dieses Gerät» in the phone apps. Use verified files and committed tiles to judge offline readiness.
import { useState, useSyncExternalStore } from 'react'
import { Capacitor } from '@capacitor/core'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, fmtFileSize } from '../../lib/format'
import { choosePlanFolder, pausePlans, snapshot, subscribe } from '../../lib/native/planSync'
import { folder } from '../../lib/native/planSync/files'
import { useOfflineFacts, refreshDevice } from '../../lib/native/offlineReadiness'
import { offlineSummary } from '../../lib/native/offlineSummary'
import { areaSnapshot, subscribeArea, type SyncCheck } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useNetworkLink } from '../../lib/useOnline'
import { ListCard, ListGroup, ListRow } from '../ListRow'
import { DeviceAnswer, DeviceFrame, DeviceRow, RowIcon, type DeviceAction } from './DevicePage'
import { DeviceAlarms } from './DeviceAlarms'
import { checkTime, deviceVerdict } from './deviceVerdict'
import { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { useAlarmReadiness } from './useAlarmReadiness'
import { alarmTrouble, useAlarmAction } from './useAlarmFixes'
import s from './DevicePage.module.css'

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ')

/** A manifest can shrink while its old inventory is still visible. */
function coverage(template: string, count: number, total: number) {
  return fillTemplate(template, { n: Math.min(count, total).toLocaleString('fr-CH'), m: total.toLocaleString('fr-CH') })
}

/** Plans or map: what is on the device, or how far the running download is. */
function SyncRow({ icon, title, word, sub, check, checking, ready }: {
  icon: string; title: string; word: string; sub: string; check: SyncCheck; checking: boolean; ready: boolean
}) {
  const work = checking && check.work?.total ? check.work : undefined
  const percent = work && work.done < work.total ? Math.floor(100 * work.done / work.total) : undefined
  if (percent === undefined) {
    const c = appConfig.copy.karte.offlineScreen
    // all there, but the last check did not get through: said, not coloured
    const quiet = checking || word === c.pending || (ready && word === c.notChecked)
    return <DeviceRow icon={icon} title={title} sub={sub} status={quiet ? 'quiet' : ready ? 'ready' : 'warn'} word={checking ? c.checking : word} />
  }
  return <ListRow endInTitle title={title} sub={sub} lead={<RowIcon id={icon} />} end={percent + ' %'}>
    <progress aria-label={title} max={100} value={percent} />
  </ListRow>
}

export default function OfflineScreen({ onClose }: { onClose: () => void }) {
  const k = appConfig.copy.karte
  const c = k.offlineScreen
  const d = k.devicePage
  const p = k.planCopy
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const [explained, setExplained] = useState(false)
  const [fold, setFold] = useState(false)
  const alarm = useAlarmReadiness()
  const poll = useAlarmPollHealth()
  const online = useNetworkLink()
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const facts = useOfflineFacts(revision)
  const refresh = async () => {
    setRefreshing(true)
    try { await refreshDevice() } finally { setRefreshing(false); setRevision(n => n + 1) }
  }
  const folderError = () => toast(p.folderError, { tone: 'fail' })
  const missing = plan.phase === 'folder'
  const running = plan.phase === 'running'
  const plansOffline = !missing && (!online || plan.phase === 'offline')
  const mapOffline = !online || area.phase === 'offline'
  const current = !refreshing && facts?.revision === revision
  // Cached coverage still applies while the next check replaces the previous result.
  const sources = current ? facts.rows : facts?.rows.map(row => ({ ...row, issue: undefined }))
  const plans = plansOffline ? { ...plan, phase: 'offline' as const } : plan
  const map = mapOffline ? { ...area, phase: 'offline' as const } : area
  const summary = offlineSummary(plans, map, sources)
  const refreshingOnline = refreshing && online
  const checkingPlans = running && !plansOffline
  const downloading = checkingPlans && !!plan.work?.items
  const offlineStand = (time?: number) => time ? fillTemplate(c.offlineLast, { t: checkTime(time) }) : ''
  const last = (time?: number) => time ? fillTemplate(c.checked, { t: checkTime(time) }) : ''

  const trouble = alarmTrouble(alarm, true)
  const verdict = deviceVerdict({ connection: online ? poll.state : 'down', okAt: poll.okAt, trouble,
    known: !!facts && alarm.available !== null, data: summary, plan: plans, area: map })
  const { action: alarmAction, guideEl } = useAlarmAction(trouble, alarm.refresh)
  const pick = () => void choosePlanFolder().catch(folderError)
  const android = Capacitor.getPlatform() === 'android'
  // one button on the card: what helps most. The sync keeps a row of its own while something else has it
  const sync: DeviceAction | null = running
    ? downloading ? { label: c.pause, icon: 'pause', onClick: () => void pausePlans() } : null
    : { label: summary.failed ? c.retry : p.sync, icon: 'rotate', busy: refreshingOnline, onClick: () => void refresh() }
  const first = verdict.kind === 'down' ? null : alarmAction ?? (android && missing ? { label: p.pick, icon: 'doc', primary: true, onClick: pick } : null)

  const failed = plan.phase === 'failed'
  const manifestFailed = failed && (plan.reason === 'manifest' || plan.reason === 'unreachable')
  const planWord = plansOffline ? c.offline : failed && summary.plansReady ? c.notChecked : summary.plansReady ? c.readyWord : c[plan.phase]
  const planSub = join(plan.total > 0 && coverage(c.counts, plan.held, plan.total),
    ...(plansOffline ? [offlineStand(plan.last)]
      : failed ? [p[plan.reason], manifestFailed && !!plan.checked && fillTemplate(c.failedAt, { t: checkTime(plan.checked) }),
        manifestFailed && !!plan.last && fillTemplate(c.lastChecked, { t: checkTime(plan.last) })]
        : [!checkingPlans && last(plan.last)]))
  const mapFailed = area.phase === 'failed'
  const mapWord = mapOffline ? c.offline : mapFailed ? (summary.mapReady ? c.notChecked : c.failed) : summary.mapReady ? c.readyWord : area.phase && area.phase !== 'complete' ? c[area.phase] : area.total ? c.partial : c.pending
  const mapSub = join(!!area.total && (summary.mapReady ? d.mapWhole : coverage(c.tiles, area.count, area.total)),
    ...(mapOffline ? [offlineStand(area.lastSuccess)] : area.phase === 'unavailable' ? [c.noMap]
      : mapFailed ? [!!area.checked && fillTemplate(c.failedAt, { t: checkTime(area.checked) }), !!area.lastSuccess && fillTemplate(c.lastChecked, { t: checkTime(area.lastSuccess) })]
        : [last(area.checked || area.last)]))

  // the sources an Einsatz needs offline – Wetter is online-only by design, never «missing»
  const needed = facts?.rows.filter(r => r.required) ?? []
  const registersOpen = !!facts && (!summary.registersReady || fold)
  const registerRows = facts?.rows.filter(row => row.key !== 'weather').map(row => {
    const checking = refreshingOnline && ['address', 'buildings', 'catalogue'].includes(row.key)
    const issue = row.issue === 'failed' && row.lamp === 'device' ? 'notChecked' : row.issue
    const word = checking ? c.checking : current && issue ? c[issue] : row.lamp === 'device' ? c.readyWord : row.lamp === 'part' ? c.partial : k.device.onlineOnly
    return <DeviceRow key={row.key} className={s.part} title={row.title} sub={row.compared && !current ? row.baseSub : row.sub} word={word}
      status={checking ? 'quiet' : row.lamp !== 'device' ? row.required ? 'warn' : 'quiet' : current && issue ? 'quiet' : 'ready'} />
  })

  const sizes = [
    { key: s.plans, label: p.plans, bytes: plan.installedBytes ?? (plan.total > 0 || plan.phase === 'complete' ? plan.bytes : undefined) },
    { key: s.map, label: d.map, bytes: area.total > 0 ? area.bytes : undefined },
    { key: s.registers, label: d.registers, bytes: facts?.registerBytes },
  ]
  const known = sizes.flatMap(size => size.bytes == null ? [] : [{ ...size, bytes: size.bytes }])
  const total = known.reduce((sum, size) => sum + size.bytes, 0)
  const stored = !known.length ? c.pending
    : known.length < sizes.length || !facts?.layersMeasured ? fillTemplate(c.atLeast, { size: fmtFileSize(total) }) : fmtFileSize(total)
  const free = facts?.budget && Number.isFinite(facts.budget.free) && facts.budget.free >= 0 && fillTemplate(c.appFree, { free: fmtFileSize(facts.budget.free) })

  return <main className={`${s.page} ${s.native}`} aria-label={appConfig.copy.settings.deviceGroup}>
    <DeviceFrame onClose={onClose}>
      <DeviceAnswer state={verdict} action={first ?? sync} />
      <div>
        <ListGroup label={d.offlineGroup}>
          <SyncRow icon="doc" title={p.plans} word={planWord} sub={planSub} check={plan} checking={checkingPlans} ready={summary.plansReady} />
          <SyncRow icon="map" title={d.map} word={mapWord} sub={mapSub} check={area} checking={!mapOffline && area.phase === 'running'} ready={summary.mapReady} />
          <DeviceRow icon="search" title={d.registers} word={facts ? summary.registersReady ? c.readyWord : c.partial : c.pending}
            status={!facts ? 'quiet' : summary.registersReady ? 'ready' : 'warn'}
            sub={facts && fillTemplate(c.readyCount, { n: needed.filter(r => r.lamp === 'device').length, m: needed.length })}
            aria-expanded={registersOpen} onClick={facts && summary.registersReady ? () => setFold(!fold) : undefined} />
          {registersOpen && registerRows}
        </ListGroup>
        <p className={s.note}>{d.onlineOnly}</p>
      </div>
      <DeviceAlarms poll={online ? poll : { ...poll, state: 'down' }} linkSession={alarm.linkSession} />
      <ListGroup label={d.storageGroup} end={stored} bare>
        <ListCard className={s.store}>
          <span className={s.bar} aria-hidden>{known.map(size => <i key={size.key} className={size.key} style={{ width: `${total ? 100 * size.bytes / total : 0}%` }} />)}</span>
          <span className={s.legend}>{known.map(size => <span key={size.key}><i className={size.key} aria-hidden />{size.label} {fmtFileSize(size.bytes)}</span>)}</span>
          {free && <small>{free}</small>}
          {plan.skippedDeletes && <small>{p.short}</small>}
        </ListCard>
      </ListGroup>
      <ListCard>
        {first && sync && <ListRow title={sync.label} lead={<RowIcon id={sync.icon} />} chevron={false} aria-busy={sync.busy} disabled={sync.busy} onClick={sync.onClick} />}
        {!missing && plan.folderName && <ListRow title={d.showPlans} lead={<RowIcon id="external" />} onClick={() => void folder.show().catch(folderError)} />}
        {android && (missing ? first?.onClick !== pick : plan.folderName) && <ListRow disabled={running} title={missing ? p.pick : c.repick} lead={<RowIcon id="doc" />} onClick={pick} />}
        <ListRow title={c.how} lead={<RowIcon id="info" />} aria-expanded={explained} onClick={() => setExplained(!explained)} />
        {explained && <div className={s.explain}><p>{c.delta}</p><p>{c.cadence}</p><p>{c.offlineHelp}</p><p>{c.check}</p></div>}
      </ListCard>
    </DeviceFrame>
    {guideEl}
  </main>
}
