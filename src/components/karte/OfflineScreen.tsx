// Native station downloads. Use verified files and committed tiles to judge offline readiness.
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { appConfig } from '../../config/appConfig'
import { alarmReady } from '../../lib/alarmReadiness'
import { fillTemplate, fmtFileSize, formatTime, localeDate } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { choosePlanFolder, pausePlans, snapshot, subscribe, sync } from '../../lib/native/planSync'
import { folder } from '../../lib/native/planSync/files'
import { useOfflineFacts, refreshDevice } from '../../lib/native/offlineReadiness'
import { offlineSummary, setupStep } from '../../lib/native/offlineSummary'
import { areaSnapshot, subscribeArea, type SyncCheck } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useNetworkLink } from '../../lib/useOnline'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListCard, ListGroup, ListRow } from '../ListRow'
import { ShellLoader } from '../ShellLoader'
import { AlarmReadinessRows } from './AlarmReadiness'
import { useAlarmReadiness } from './useAlarmReadiness'
import { LampDot } from './KarteDevice'
import s from './OfflineScreen.module.css'

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ')

/** Include the date when a stored check was outside today's local calendar day. */
function checkTime(timestamp: number) {
  const date = new Date(timestamp)
  const time = formatTime(date)
  return date.toDateString() === new Date().toDateString() ? time : localeDate(date) + ' ' + time
}

/** A manifest can shrink while its old inventory is still visible. */
function coverage(template: string, count: number, total: number) {
  return fillTemplate(template, { n: Math.min(count, total).toLocaleString('fr-CH'), m: total.toLocaleString('fr-CH') })
}

function StatusRow({ title, word, sub, check, checking, ready, failed, tiles, offline, history }: {
  title: string; word: string; sub: string; check: SyncCheck; checking: boolean; ready: boolean; failed: boolean; tiles?: boolean; offline?: boolean; history?: string
}) {
  const c = appConfig.copy.karte.offlineScreen
  const [initialCheck] = useState(check.checked)
  const finished = !checking && !!check.checked && check.checked !== initialCheck
  const work = checking && check.work?.total ? check.work : undefined
  const percent = work && Math.min(100, Math.floor(100 * work.done / work.total))
  const updated = tiles && check.changed === 1 ? c.changedTile : fillTemplate(tiles ? c.changedTiles : c.changedPlans, { n: check.changed ?? 0 })
  const result = history ?? (!!check.checked && join(fillTemplate(c.checked, { t: checkTime(check.checked) }),
    check.changed ? updated : !check.removed && !check.incomplete && c.noChanges,
    !!check.removed && fillTemplate(c.removed, { n: check.removed }),
    !!check.loadedBytes && fillTemplate(c.loaded, { size: fmtFileSize(check.loadedBytes) }), check.incomplete && c.partial))
  const activity = work ? join(work.items === 1 ? c.oneLoading : fillTemplate(c.loading, { n: work.items }), percent + ' %') : c.checking
  return <ListRow endInTitle title={title} sub={<span key={check.checked} className={finished ? s.result : undefined}>{sub}{!checking && !offline && result && <span className={s.checkLine}>{result}</span>}</span>}
    end={checking ? activity : word} lead={checking ? <Icon id="rotate" className={s.spin} /> :
      <span key={check.checked} aria-hidden className={s.dot} data-tone={ready ? 'ok' : failed ? 'error' : 'wait'}>
        {finished && !failed && !check.incomplete && <span className={s.pop}><Icon id="check" /></span>}
      </span>}>
    {work && <progress aria-label={title} max={work.total} value={work.done} />}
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
  const alarmsReady = available === true && !store.optedOut && alarmReady(rows)
  const [expanded, setExpanded] = useState(false)
  const [registersOpen, setRegistersOpen] = useState(false)
  const current = setupStep(!!folderName, ready, alarmsReady)
  return <>
    <ListCard className={s.summary}><h2>{c.hero}</h2><small>{c.intro}</small>{intro}</ListCard>
    <ol className={s.steps}>
      <Step n={1} current={current} title={p.pick}>{folderName && <small>{folderName}</small>}{pick && <ListCard>{pick}</ListCard>}</Step>
      <Step n={2} current={current} title={c.load}><ListCard>{downloads}
        <ListRow title={c.registers} sub={registers} aria-expanded={registersOpen} onClick={() => setRegistersOpen(!registersOpen)} />
        {registersOpen && registerRows}{actions}</ListCard></Step>
      <Step n={3} current={current} title={a.title}>
        <ListCard><ListRow title={alarmsReady ? a.ready : available === null ? c.pending : a.notReady} lead={<Icon id="bell" />}
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)} /></ListCard>
        {expanded && <AlarmReadinessRows nativeSheet />}
      </Step>
      <Step n={4} current={current} title={c.verify}><small>{c.check}</small></Step>
    </ol>
  </>
}

export default function OfflineScreen({ setup, onSetup, onDetails, onClose }: {
  setup: boolean; onSetup: () => void; onDetails: () => void; onClose: () => void
}) {
  const k = appConfig.copy.karte
  const c = k.offlineScreen
  const p = k.planCopy
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const [explanation, setExplanation] = useState(false)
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
  const summary = offlineSummary(plansOffline ? { ...plan, phase: 'offline' } : plan,
    mapOffline ? { ...area, phase: 'offline' } : area, facts?.rows)
  const refreshingOnline = refreshing && online
  const checkingPlans = running && !plansOffline
  const downloading = checkingPlans && !!plan.work?.items
  const offlineStand = (time?: number) => time ? fillTemplate(c.offlineLast, { t: checkTime(time) }) : ''
  const pick = Capacitor.getPlatform() === 'android' && !running && (missing || plan.folderName) &&
    <ListRow title={missing ? p.pick : c.repick} lead={<Icon id="doc" />} onClick={() => void choosePlanFolder().catch(folderError)} />
  const syncAction = running ? pausePlans : setup ? refresh : sync
  const actions = !missing && <>
    {(!running || downloading) && <ListRow title={running ? c.pause : p.sync} lead={<Icon id={running ? 'pause' : 'rotate'} />} chevron={false}
      disabled={setup && refreshing && !running} onClick={() => void syncAction()} />}
    {plan.folderName && <ListRow title={p.show} lead={<Icon id="external" />} onClick={() => void folder.show().catch(folderError)} />}
  </>
  const planCount = coverage(c.counts, plan.count, plan.total)
  const last = (time: number) => time ? fillTemplate(c.last, { t: checkTime(time) }) : ''
  const failed = plan.phase === 'failed'
  const manifestFailed = failed && (plan.reason === 'manifest' || plan.reason === 'unreachable')
  const history = manifestFailed ? (plan.last ? fillTemplate(c.lastChecked, { t: checkTime(plan.last) }) : '') : undefined
  const attempt = !plansOffline && manifestFailed && !!plan.checked && fillTemplate(c.failedAt, { t: checkTime(plan.checked) })
  const planDetail = join(attempt, plansOffline && offlineStand(plan.last), !plansOffline && failed && p[plan.reason],
    (plan.total > 0 || summary.plansReady) && planCount,
    (plan.total > 0 || summary.plansReady) && fmtFileSize(plan.bytes), plan.folderName, !!plan.skippedDeletes && p.short)
  const planWord = plansOffline ? c.offline : failed && summary.plansReady ? c.notChecked : c[plan.phase]
  const planRow = <StatusRow title={p.plans} word={planWord} sub={planDetail} check={plan} checking={checkingPlans} offline={plansOffline}
    ready={summary.plansReady} failed={failed} history={history} />
  const mapFailed = area.phase === 'failed'
  const mapHistory = mapFailed && !area.changed && !area.loadedBytes ? (area.lastSuccess ? fillTemplate(c.lastChecked, { t: checkTime(area.lastSuccess) }) : '') : undefined
  const mapWord = mapOffline ? c.offline : mapFailed ? (summary.mapReady ? c.notChecked : c.failed) : summary.mapReady ? c.complete : area.phase && area.phase !== 'complete' ? c[area.phase] : area.total ? c.partial : c.pending
  const mapRow = <StatusRow title={c.serviceArea} word={mapWord} check={area} checking={!mapOffline && area.phase === 'running'} offline={mapOffline} tiles ready={summary.mapReady} failed={mapFailed} history={mapHistory}
    sub={join(!mapOffline && mapFailed && !!area.checked && fillTemplate(c.failedAt, { t: checkTime(area.checked) }), mapOffline && offlineStand(area.lastSuccess), !!area.total && coverage(c.tiles, area.count, area.total),
      !!area.total && fmtFileSize(area.bytes), !mapOffline && !mapFailed && last(area.last))} />
  const reason = summary.issue === 'failed' ? (!summary.plansReady && failed ? p[plan.reason] : p.area)
    : summary.issue === 'map' ? p.area + ' · ' + mapWord : summary.issue === 'registers' ? c.registers
    : missing ? p.pick : plansOffline ? p.plans + ' · ' + c.offline : plan.phase === 'paused' ? c.plansPaused : downloading ? c.loadPlans + (plan.total ? ' (' + coverage(c.counts, plan.held, plan.total) + ')' : '') : p.plans + ' · ' + (checkingPlans ? c.checking : plan.total ? planWord : c.pending)
  const headline = summary.ready ? c.readyLine : summary.failed ? c.failed + ' – ' + reason : fillTemplate(c.notReady, { reason })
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
    const current = !refreshing && facts.revision === revision
    const finished = current && revision > 0 && row.compared
    const issue = row.issue === 'failed' && row.lamp === 'device' ? 'notChecked' : row.issue
    const lead = checking ? <Icon id="rotate" className={s.spin} /> : <span className={s.registerLead}>
      <LampDot lamp={row.lamp} />{finished && <span key={revision} aria-hidden className={s.pop}><Icon id="check" /></span>}
    </span>
    return <ListRow endInTitle key={row.key} lead={lead} title={row.title}
      sub={<span key={revision} className={finished ? s.result : undefined}>{row.compared && !current ? row.baseSub : row.sub}</span>}
      end={current && issue ? c[issue] : row.lamp === 'device' ? c.readyWord : row.lamp === 'part' ? c.partial : k.device.onlineOnly} />
  }) : <ListRow title={c.pending} />
  return <main className={s.screen} aria-label={setup ? c.setup : c.title}>
    <header><IconButton label={c.back} onClick={setup ? onDetails : onClose}><Icon id="chevron-left" /></IconButton>
      <h1>{setup ? c.setup : c.title}</h1>{!setup && <Button variant="quiet" icon={refreshingOnline ? <ShellLoader /> : <Icon id="rotate" />}
        disabled={refreshingOnline} aria-busy={refreshingOnline} onClick={() => void refresh()}>{c.all}</Button>}
    </header>
    <div className={s.body} key={String(setup)}>
      {setup ? <Guide folderName={missing ? undefined : plan.folderName} pick={pick} actions={actions} ready={summary.ready}
        registers={registers} registerRows={registerRows} downloads={<>{planRow}{mapRow}</>}
        intro={<><div className={s.introSizes}>
          {plan.totalBytes != null && <span>{p.plans} ≈ {fmtFileSize(plan.totalBytes)}</span>}
          {summary.mapReady && <span>{k.tools.map} ≈ {fmtFileSize(area.bytes)}</span>}
        </div>{free && <small>{free}</small>}</>} /> : <>
        <ListCard className={s.summary}>
          <div className={s.headline}><span data-tone={summary.ready ? 'ok' : summary.failed ? 'error' : 'wait'} className={s.dot} /><h2>{headline}</h2></div>
          <div className={s.amount}><strong>{stored}</strong><small>{c.storage}</small></div>
          <div className={s.stack} aria-hidden>{sizes.map(item => <i key={item.label} style={{ flexGrow: item.bytes ?? 0 }} />)}</div>
          <div className={s.legend}>{sizes.map(item => <span key={item.label} hidden={item.bytes == null}>{item.label} {fmtFileSize(item.bytes)}</span>)}</div>
          {free && <small>{free}</small>}
        </ListCard>
        <ListGroup label={p.plans}>{planRow}{actions}{pick}</ListGroup>
        <ListGroup label={k.tools.map}>{mapRow}</ListGroup>
        <ListGroup label={c.registers} end={c.searchOffline}>{registerRows}</ListGroup>
        <ListCard><ListRow title={c.how} aria-expanded={explanation} onClick={() => setExplanation(!explanation)} />
          {explanation && <div className={s.explain}><small>{c.delta}</small><small>{c.cadence}</small><small>{c.offlineHelp}</small></div>}
        </ListCard>
        <ListGroup label={c.setupGroup}><ListRow title={c.setup} lead={<Icon id="gear" />} onClick={onSetup} /></ListGroup>
      </>}
    </div>
    {setup && <footer><Button variant="primary" block onClick={onDetails}>{c.finish}</Button></footer>}
  </main>
}
