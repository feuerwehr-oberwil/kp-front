// Native station downloads. Use verified files and committed tiles to judge offline readiness.
import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { Capacitor } from '@capacitor/core'
import { appConfig } from '../../config/appConfig'
import { alarmReady } from '../../lib/alarmReadiness'
import { fillTemplate, fmtFileSize, formatTime } from '../../lib/format'
import { Icon } from '../../lib/icons'
import { choosePlanFolder, pausePlans, snapshot, subscribe, sync } from '../../lib/native/planSync'
import { folder } from '../../lib/native/planSync/files'
import { useOfflineFacts, refreshDevice } from '../../lib/native/offlineReadiness'
import { offlineSummary, setupStep } from '../../lib/native/offlineSummary'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useScreenBack } from '../../lib/useScreenBack'
import { Button, IconButton } from '../Button'
import { ListCard, ListGroup, ListRow } from '../ListRow'
import { ShellLoader } from '../ShellLoader'
import { AlarmReadinessRows } from './AlarmReadiness'
import { useAlarmReadiness } from './useAlarmReadiness'
import { LampDot } from './KarteDevice'
import s from './OfflineScreen.module.css'

const join = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' · ')
function StatusRow({ title, word, sub, count, total, ready, failed }: {
  title: string; word: string; sub: string; count: number; total: number; ready: boolean; failed: boolean
}) {
  return <ListRow title={title} sub={sub} end={word} lead={<span aria-hidden className={s.dot} data-tone={ready ? 'ok' : failed ? 'error' : 'wait'} />}>
    {!ready && total > 0 && <progress aria-label={title} max={total} value={count} />}
  </ListRow>
}

/** Numbered stages share a rail. Only completed prerequisites earn a check. */
function Step({ n, current, title, children }: { n: number; current: number; title: string; children: ReactNode }) {
  return <li className={s.step} data-state={n < current ? 'done' : n === current ? 'current' : 'future'} aria-current={n === current ? 'step' : undefined}>
    <span className={s.number}>{n < current ? <Icon id="check" /> : n}</span>
    <div className={s.stepContent}><h2>{title}</h2>{children}</div>
  </li>
}

function Guide({ folderName, pick, downloads, actions, ready, registers, intro }: {
  folderName?: string; pick: ReactNode; downloads: ReactNode; actions: ReactNode; ready: boolean; registers: string; intro: ReactNode
}) {
  const c = appConfig.copy.karte.offlineScreen
  const p = appConfig.copy.karte.planCopy
  const a = appConfig.copy.karte.device.alarm
  const { rows, store, available } = useAlarmReadiness()
  const alarmsReady = available === true && !store.optedOut && alarmReady(rows)
  const [expanded, setExpanded] = useState(false)
  const current = setupStep(!!folderName, ready, alarmsReady)
  return <>
    <ListCard className={s.summary}><h2>{c.hero}</h2><small>{c.intro}</small>{intro}</ListCard>
    <ol className={s.steps}>
      <Step n={1} current={current} title={p.pick}>{folderName && <small>{folderName}</small>}{pick && <ListCard>{pick}</ListCard>}</Step>
      <Step n={2} current={current} title={c.load}><ListCard>{downloads}
        <ListRow title={c.registers} sub={registers} />{actions}</ListCard></Step>
      <Step n={3} current={current} title={a.title}>
        <ListCard><ListRow title={alarmsReady ? a.ready : available === null ? c.pending : a.notReady} lead={<Icon id="bell" />}
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)} /></ListCard>
        {expanded && <AlarmReadinessRows />}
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
  const [revision, setRevision] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  useScreenBack(setup ? onDetails : onClose, { foreground: true })
  const facts = useOfflineFacts(setup, revision)
  const summary = offlineSummary(plan, area, facts?.rows)
  const refresh = async () => {
    setRefreshing(true)
    try { await refreshDevice() } finally { setRefreshing(false); setRevision(n => n + 1) }
  }
  const folderError = () => toast(p.folderError, { tone: 'fail' })
  const missing = plan.phase === 'folder'
  const running = plan.phase === 'running'
  const pick = Capacitor.getPlatform() === 'android' && !running && (missing || plan.folderName) &&
    <ListRow title={missing ? p.pick : c.repick} lead={<Icon id="doc" />} onClick={() => void choosePlanFolder().catch(folderError)} />
  const actions = !missing && <>
    <ListRow title={running ? c.pause : p.sync} lead={<Icon id={running ? 'pause' : 'rotate'} />} chevron={false}
      onClick={() => running ? pausePlans() : void sync()} />
    {plan.folderName && <ListRow title={p.show} lead={<Icon id="external" />} onClick={() => void folder.show().catch(folderError)} />}
  </>
  const planCount = fillTemplate(c.counts, { n: plan.count, m: plan.total })
  const last = (time: number) => time ? fillTemplate(c.last, { t: formatTime(new Date(time)) }) : ''
  const failed = plan.phase === 'failed'
  const planDetail = join(failed && p[plan.reason], (plan.total > 0 || summary.plansReady) && planCount,
    (plan.total > 0 || summary.plansReady) && fmtFileSize(plan.bytes), plan.folderName, !!plan.skippedDeletes && p.short)
  const planWord = summary.plansReady ? c.complete : running && plan.total ? c.running + ' ' + Math.round(plan.count * 100 / plan.total) + ' %' : c[plan.phase]
  const planRow = <StatusRow title={p.plans} word={planWord} sub={planDetail} count={plan.count} total={plan.total} ready={summary.plansReady} failed={failed} />
  const mapWord = summary.mapReady ? c.complete : area.phase ? c[area.phase] : area.total ? c.partial : c.pending
  const mapRow = <StatusRow title={c.serviceArea} word={mapWord} count={area.count} total={area.total} ready={summary.mapReady} failed={area.phase === 'failed'}
    sub={join(!!area.total && fillTemplate(c.tiles, { n: area.count.toLocaleString('fr-CH'), m: area.total.toLocaleString('fr-CH') }),
      !!area.total && fmtFileSize(area.bytes), last(area.last))} />
  const reason = summary.issue === 'failed' ? (!summary.plansReady && failed ? p[plan.reason] : p.area)
    : summary.issue === 'map' ? p.area + ' · ' + mapWord : summary.issue === 'registers' ? c.registers
    : missing ? p.pick : plan.phase === 'paused' ? c.plansPaused : running ? c.loadPlans + (plan.total ? ' (' + planCount + ')' : '') : p.plans + ' · ' + planWord
  const headline = summary.ready ? c.readyLine : summary.failed ? c.failed + ' – ' + reason : fillTemplate(c.notReady, { reason })
  const planBytes = plan.installedBytes ?? (plan.total > 0 || plan.phase === 'complete' ? plan.bytes : undefined)
  const mapBytes = area.total > 0 ? area.bytes : undefined
  const sizes = [
    { label: p.plans, bytes: planBytes }, { label: k.tools.map, bytes: mapBytes }, { label: c.registerWord, bytes: facts?.registerBytes },
  ]
  const total = fmtFileSize(sizes.reduce((sum, item) => sum + (item.bytes ?? 0), 0))
  const stored = sizes.every(item => item.bytes == null) ? c.pending
    : sizes.some(item => item.bytes == null) || !facts?.layersMeasured ? fillTemplate(c.atLeast, { size: total }) : total
  const free = facts?.budget && fillTemplate(c.appFree, { free: fmtFileSize(facts.budget.free) })
  // counts the sources an Einsatz needs offline – Wetter is online-only by design, never «missing»
  const needed = facts?.rows.filter(r => r.required) ?? []
  const registers = facts ? fillTemplate(c.readyCount, { n: needed.filter(r => r.lamp === 'device').length, m: needed.length }) : c.pending
  return <main className={s.screen} aria-label={setup ? c.setup : c.title}>
    <header><IconButton label={c.back} onClick={setup ? onDetails : onClose}><Icon id="chevron-left" /></IconButton>
      <h1>{setup ? c.setup : c.title}</h1>{!setup && <Button variant="quiet" icon={refreshing ? <ShellLoader /> : <Icon id="rotate" />}
        disabled={refreshing} aria-busy={refreshing} onClick={() => void refresh()}>{c.all}</Button>}
    </header>
    <div className={s.body} key={String(setup)}>
      {setup ? <Guide folderName={missing ? undefined : plan.folderName} pick={pick} actions={actions} ready={summary.ready}
        registers={registers} downloads={<>{planRow}{mapRow}</>}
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
        <ListGroup label={c.registers} end={c.searchOffline}>{facts ? facts.rows.map(row => <ListRow key={row.key} lead={<LampDot lamp={row.lamp} />}
          title={row.title} sub={row.sub} end={row.lamp === 'device' ? c.readyWord : row.lamp === 'part' ? c.partial : k.device.onlineOnly} />) : <ListRow title={c.pending} />}</ListGroup>
        <small>{[c.cadence, plan.last && fillTemplate(c.plansLast, { t: formatTime(new Date(plan.last)) })].filter(Boolean).join(' · ')}</small>
        <ListGroup label={c.setupGroup}><ListRow title={c.setup} lead={<Icon id="gear" />} onClick={onSetup} /></ListGroup>
      </>}
    </div>
    {setup && <footer><Button variant="primary" block onClick={onDetails}>{c.finish}</Button></footer>}
  </main>
}
