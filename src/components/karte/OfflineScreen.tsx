// Native station downloads. Use verified files and committed tiles to judge offline readiness.
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { appConfig } from '../../config/appConfig'
import { alarmReady } from '../../lib/alarmReadiness'
import { fillTemplate, fmtFileSize } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { choosePlanFolder, pausePlans, snapshot, subscribe } from '../../lib/native/planSync'
import { folder } from '../../lib/native/planSync/files'
import { useOfflineFacts, refreshDevice } from '../../lib/native/offlineReadiness'
import { offlineSummary, setupStep } from '../../lib/native/offlineSummary'
import { areaSnapshot, subscribeArea, type SyncCheck } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useNetworkLink } from '../../lib/useOnline'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListCard, ListGroup, ListRow } from '../ListRow'
import { checkTime, deviceVerdict } from './deviceVerdict'
import { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { fixLabel, nativeAlarmIssue } from './useAlarmFixes'
import { AlarmReadinessRows } from './AlarmReadiness'
import { useAlarmReadiness } from './useAlarmReadiness'
import s from './OfflineScreen.module.css'

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ')

/** A manifest can shrink while its old inventory is still visible. */
function coverage(template: string, count: number, total: number) {
  return fillTemplate(template, { n: Math.min(count, total).toLocaleString('fr-CH'), m: total.toLocaleString('fr-CH') })
}

function StatusRow({ title, word, sub, check, checking, ready, offline, history }: {
  title: string; word: string; sub: string; check: SyncCheck; checking: boolean; ready: boolean; offline?: boolean; history?: string
}) {
  const c = appConfig.copy.karte.offlineScreen
  const work = checking && check.work?.total ? check.work : undefined
  const percent = work && work.done < work.total ? Math.floor(100 * work.done / work.total) : undefined
  const status = ready && !work ? 'ready' : 'warn'
  return <ListRow endInTitle title={title} sub={<>{sub}{!checking && !offline && history && <span className={s.checkLine}>{history}</span>}</>}
    end={<span data-status={status}>{percent !== undefined ? percent + ' %' : checking ? c.checking : word}</span>}
    lead={<i aria-hidden className={s.lamp} data-status={status} />}>
    {percent !== undefined && <progress aria-label={title} max={100} value={percent} />}
  </ListRow>
}

/** Numbered stages share a rail. Only completed prerequisites earn a check. */
function Step({ n, current, title, children }: { n: number; current: number; title: string; children: ReactNode }) {
  return <li className={s.step} data-state={n < current ? 'done' : n === current ? 'current' : 'future'} aria-current={n === current ? 'step' : undefined}>
    <span className={s.number} aria-hidden={n < current || undefined}>{n < current ? <Icon id="check" /> : n}</span>
    <div className={s.stepContent}><h2>{title}{n < current && <span className="sr-only"> – {appConfig.copy.karte.offlineScreen.stepDone}</span>}</h2>{children}</div>
  </li>
}

function Guide({ folderName, pick, downloads, actions, ready, registers, registerRows, intro }: {
  folderName?: string; pick: ReactNode; downloads: ReactNode; actions: ReactNode; ready: boolean; registers: string; registerRows: ReactNode; intro: ReactNode
}) {
  const c = appConfig.copy.karte.offlineScreen
  const p = appConfig.copy.karte.planCopy
  const a = appConfig.copy.karte.device.alarm
  const { rows, store, available } = useAlarmReadiness()
  // a build without push has nothing to set up here (its step says so), so the guide goes on
  const alarmsReady = available === false || (available === true && !store.optedOut && alarmReady(rows))
  const [expanded, setExpanded] = useState(false)
  const [registersOpen, setRegistersOpen] = useState(false)
  const current = setupStep(!!folderName, ready, alarmsReady)
  return <>
    <ListCard className={s.summary}><h2>{c.hero}</h2><small>{c.intro}</small>{intro}</ListCard>
    <ol className={s.steps}>
      <Step n={1} current={current} title={p.pick}>{folderName && <small className={s.folder}>{folderName}</small>}{pick && <ListCard>{pick}</ListCard>}</Step>
      <Step n={2} current={current} title={c.load}><ListCard>{downloads}
        <ListRow title={c.registers} sub={registers} aria-expanded={registersOpen} onClick={() => setRegistersOpen(!registersOpen)} />
        {registersOpen && registerRows}{actions}</ListCard></Step>
      <Step n={3} current={current} title={a.title}>
        {/* a build without push has nothing to set up: its one line says so */}
        {available === false ? <AlarmReadinessRows nativeSheet /> : <>
          <ListCard><ListRow title={alarmsReady ? a.ready : available === null ? c.pending : a.notReady} lead={<Icon id="bell" />}
            aria-expanded={expanded} onClick={() => setExpanded(!expanded)} /></ListCard>
          {expanded && <AlarmReadinessRows nativeSheet />}
        </>}
      </Step>
      <Step n={4} current={current} title={c.verify}><small>{c.check}</small></Step>
    </ol>
  </>
}

export default function OfflineScreen({ setup, onSetup, onDetails, onClose, takeRetryRequest }: {
  takeRetryRequest?: () => boolean; setup: boolean; onSetup: () => void; onDetails: () => void; onClose: () => void
}) {
  const k = appConfig.copy.karte
  const c = k.offlineScreen
  const p = k.planCopy
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const [explanation, setExplanation] = useState(false)
  const [alarmOpen, setAlarmOpen] = useState(false)
  const [fold, setFold] = useState(false)
  const alarm = useAlarmReadiness()
  const a = k.device.alarm
  const alarmAction = alarm.available === false ? c.keyless : alarm.store.optedOut ? a.optIn
    : alarm.available == null ? c.pending : fixLabel(nativeAlarmIssue(alarm.rows).fix, a) ?? a.alarmMissing
  const poll = useAlarmPollHealth()
  const online = useNetworkLink()
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  useScreenBack(setup ? onDetails : onClose, { foreground: true })
  const facts = useOfflineFacts(setup, revision)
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
  const summary = offlineSummary(plansOffline ? { ...plan, phase: 'offline' } : plan,
    mapOffline ? { ...area, phase: 'offline' } : area, sources)
  const refreshingOnline = refreshing && online
  const checkingPlans = running && !plansOffline
  const downloading = checkingPlans && !!plan.work?.items
  const offlineStand = (time?: number) => time ? fillTemplate(c.offlineLast, { t: checkTime(time) }) : ''
  const pick = Capacitor.getPlatform() === 'android' && (missing || plan.folderName) &&
    <ListRow disabled={running} title={missing ? p.pick : c.repick} lead={<Icon id="doc" />} onClick={() => void choosePlanFolder().catch(folderError)} />
  const syncAction = running ? pausePlans : refresh
  const actions = <>
    {(!running || downloading) && <ListRow title={running ? c.pause : summary.failed ? c.retry : p.sync} lead={<Icon id={running ? 'pause' : 'rotate'} />} chevron={false}
      aria-busy={refreshingOnline && !running} disabled={refreshingOnline && !running} onClick={() => void syncAction()} />}
    {!missing && plan.folderName && <ListRow title={p.show} lead={<Icon id="external" />} onClick={() => void folder.show().catch(folderError)} />}
  </>
  const planCount = coverage(c.counts, plan.held, plan.total)
  const last = (time: number) => time ? fillTemplate(c.checked, { t: checkTime(time) }) : ''
  const failed = plan.phase === 'failed'
  const manifestFailed = failed && (plan.reason === 'manifest' || plan.reason === 'unreachable')
  const history = manifestFailed ? (plan.last ? fillTemplate(c.lastChecked, { t: checkTime(plan.last) }) : '') : undefined
  const attempt = !plansOffline && manifestFailed && !!plan.checked && fillTemplate(c.failedAt, { t: checkTime(plan.checked) })
  const planDetail = join(plan.total > 0 && planCount,
    plansOffline ? offlineStand(plan.last) : failed ? p[plan.reason] : !checkingPlans && last(plan.last))
  const planWord = plansOffline ? c.offline : failed && summary.plansReady ? c.notChecked : summary.plansReady ? c.readyWord : c[plan.phase]
  const planRow = <StatusRow title={p.plans} word={planWord} sub={planDetail} check={plan} checking={checkingPlans} offline={plansOffline}
    ready={summary.plansReady} history={join(attempt, history)} />
  const mapFailed = area.phase === 'failed'
  const mapHistory = mapFailed && !area.changed && !area.loadedBytes ? (area.lastSuccess ? fillTemplate(c.lastChecked, { t: checkTime(area.lastSuccess) }) : '') : undefined
  const mapWord = mapOffline ? c.offline : mapFailed ? (summary.mapReady ? c.notChecked : c.failed) : summary.mapReady ? c.readyWord : area.phase && area.phase !== 'complete' ? c[area.phase] : area.total ? c.partial : c.pending
  const mapRow = <StatusRow title={c.serviceArea} word={mapWord} check={area} checking={!mapOffline && area.phase === 'running'} offline={mapOffline} ready={summary.mapReady} history={mapHistory}
    sub={join(!!area.total && (summary.mapReady ? fmtFileSize(area.bytes) : coverage(c.tiles, area.count, area.total)), mapOffline ? offlineStand(area.lastSuccess)
      : area.phase === 'unavailable' ? c.noMap : mapFailed && area.checked ? fillTemplate(c.failedAt, { t: checkTime(area.checked) }) : last(area.checked || area.last))} />
  const verdict = deviceVerdict(online ? poll.state : 'down', alarm.deviceReady, summary, plan)
  const registersOpen = !summary.registersReady || !!fold
  const planBytes = plan.installedBytes ?? (plan.total > 0 || plan.phase === 'complete' ? plan.bytes : undefined)
  const mapBytes = area.total > 0 ? area.bytes : undefined
  const sizes = [
    { label: p.plans, bytes: planBytes }, { label: k.tools.map, bytes: mapBytes }, { label: c.registerWord, bytes: facts?.registerBytes },
  ]
  const total = fmtFileSize(sizes.reduce((sum, item) => sum + (item.bytes ?? 0), 0))
  const stored = sizes.every(item => item.bytes == null) ? c.pending
    : sizes.some(item => item.bytes == null) || !facts?.layersMeasured ? fillTemplate(c.atLeast, { size: total }) : total
  const free = facts?.budget && Number.isFinite(facts.budget.free) && facts.budget.free >= 0 && fillTemplate(c.appFree, { free: fmtFileSize(facts.budget.free) })
  // counts the sources an Einsatz needs offline – Wetter is online-only by design, never «missing»
  const needed = facts?.rows.filter(r => r.required) ?? []
  const registers = facts ? fillTemplate(c.readyCount, { n: needed.filter(r => r.lamp === 'device').length, m: needed.length }) : c.pending
  const registerRows = facts ? facts.rows.map(row => {
    const checking = refreshingOnline && ['address', 'buildings', 'catalogue'].includes(row.key)
    const issue = row.issue === 'failed' && row.lamp === 'device' ? 'notChecked' : row.issue
    const status = checking ? c.checking : current && issue ? c[issue] : row.lamp === 'device' ? c.readyWord : row.lamp === 'part' ? c.partial : k.device.onlineOnly
    const tone = !checking && row.lamp === 'device' ? 'ready' : 'warn'
    return <ListRow endInTitle key={row.key} lead={<i aria-hidden className={s.lamp} data-status={tone} />} title={row.title}
      sub={row.compared && !current ? row.baseSub : row.sub} end={status} />
  }) : <ListRow title={c.pending} />
  return <main ref={node => { if (node && takeRetryRequest?.()) void refresh() }} className={s.screen} aria-label={setup ? c.setup : c.title}>
    <header><IconButton label={c.back} onClick={setup ? onDetails : onClose}><Icon id="chevron-left" /></IconButton>
      <h1>{setup ? c.setup : c.title}</h1>
    </header>
    <div className={s.body} key={String(setup)}>
      {setup ? <Guide folderName={missing ? undefined : plan.folderName} pick={pick} actions={actions} ready={summary.ready}
        registers={registers} registerRows={registerRows} downloads={<>{planRow}{mapRow}</>}
        intro={<><div className={s.introSizes}>
          {plan.totalBytes != null && <span>{p.plans} ≈ {fmtFileSize(plan.totalBytes)}</span>}
          {summary.mapReady && <span>{k.tools.map} ≈ {fmtFileSize(area.bytes)}</span>}
        </div>{free && <small>{free}</small>}</>} /> : <>
        <h2 className={s.verdict} data-status={verdict.tone}><i className={s.lamp} />{verdict.word}</h2>
        <ListGroup label={c.data}>{planRow}{mapRow}
          <ListRow title={c.registerWord} end={registers} lead={<i className={s.lamp} data-status={summary.registersReady ? 'ready' : 'warn'} />}
            aria-expanded={registersOpen} chevron={summary.registersReady} onClick={summary.registersReady ? () => setFold(!fold) : undefined} />
          {registersOpen && registerRows}
        </ListGroup>
        <ListGroup label={c.actions} className={s.actions}>{actions}{pick}
          {!alarm.linkSession && <ListRow title={c.alarmLabel} lead={<Icon id="bell" />} endInTitle
            aria-label={alarm.deviceReady ? c.alarmLabel : c.alarmLabel + ' ' + alarmAction}
            end={!alarm.deviceReady && <span data-status="warn">{alarmAction}</span>}
            aria-expanded={alarmOpen} onClick={() => setAlarmOpen(!alarmOpen)} />}
        </ListGroup>
        {alarmOpen && !alarm.linkSession && <AlarmReadinessRows nativeSheet initiallyOpen />}
        <ListCard><ListRow title={c.storageGroup} lead={<Icon id="info" />} aria-expanded={explanation} onClick={() => setExplanation(!explanation)} />
          {explanation && <><div className={s.explain}><strong>{stored}</strong>
            {poll.okAt != null && <small>{fillTemplate(c.lastAnswer, { t: checkTime(poll.okAt) })}</small>}
            {sizes.map(item => item.bytes != null && <small key={item.label}>{item.label} · {fmtFileSize(item.bytes)}</small>)}
            {plan.skippedDeletes && <small>{p.short}</small>}
            {!!area.total && <small>{coverage(c.tiles, area.count, area.total)}</small>}
            {free && <small>{free}</small>}<strong>{c.how}</strong><small>{c.delta}</small><small>{c.cadence}</small><small>{c.offlineHelp}</small></div>
            <ListRow title={c.setup} lead={<Icon id="gear" />} onClick={onSetup} /></>}
        </ListCard>
      </>}
    </div>
    {setup && <footer><Button variant="primary" block onClick={onDetails}>{c.finish}</Button></footer>}
  </main>
}
