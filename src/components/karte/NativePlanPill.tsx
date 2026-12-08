// The native sheet combines the alarm poll, local files and the device's alarm permissions.
import { useState, useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { snapshot, subscribe } from '../../lib/native/planSync'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { openOfflineScreen } from '../../lib/openOfflineScreen'
import { Sheet } from '../../lib/overlays'
import { Button } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { ReadinessTrigger } from './AlarmReadiness'
import { fixLabel, nativeAlarmIssue, readinessReason, useAlarmFixes } from './useAlarmFixes'
import { offlineSummary } from '../../lib/native/offlineSummary'
import { useAlarmReadiness, useRecordAlarmCheck } from './useAlarmReadiness'
import { useOfflineFacts } from '../../lib/native/offlineReadiness'
import { checkTime, deviceVerdict } from './deviceVerdict'
import { Icon } from '../../lib/icons'
import s from './OfflineScreen.module.css'

export default function NativePlanPill({ phone }: { phone: boolean }) {
  const [open, setOpen] = useState(false)
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const { state, okAt } = useAlarmPollHealth()
  const alarm = useAlarmReadiness()
  const fixes = useAlarmFixes(alarm.refresh)
  const facts = useOfflineFacts(false, 0, false)
  const data = offlineSummary(plan, area, facts?.rows)
  const { tone, word, count, loading } = deviceVerdict(state, alarm.deviceReady, data, plan)
  useRecordAlarmCheck(open && tone === 'ready', alarm.store.lastCheck)
  if (!state) return null
  const { device: { alarm: a }, offlineScreen: c, planCopy: p } = appConfig.copy.karte
  const verifying = plan.phase === 'running' && !!plan.work?.total && plan.work.done >= plan.work.total
  const percent = loading && !verifying && plan.held < plan.total ? Math.min(100, Math.floor(100 * plan.held / plan.total)) : undefined
  const { missing, issue, fix } = nativeAlarmIssue(alarm.rows)
  const label = fixLabel(fix, a)
  const alarmWord = alarm.available === false ? c.keyless : alarm.store.optedOut ? a.optedOut : alarm.deviceReady ? c.readyWord
    : missing.length > 1 ? fillTemplate(a.missingMany, { n: missing.length }) : issue ? a.missingOne : c.pending
  const alarmSub = issue && readinessReason(issue, alarm.role)
  const checking = (verifying && data.ready) || (loading && percent === undefined)
  const offlineWord = checking ? c.checking : data.ready ? c.readyWord : data.failed ? c.failed : loading ? c.running + ' ' + percent + ' %'
    : data.issue === 'plans' && plan.phase !== 'complete' ? c[plan.phase] : c.partial
  const offlineSub = loading ? fillTemplate(c.storedPlans, { count }) : data.issue === 'registers' ? c.registerWord
    : !data.plansReady ? plan.phase === 'failed' ? p[plan.reason] : plan.phase === 'folder' ? p.pick : count : !data.mapReady ? c.serviceArea : c.registerWord
  const row = (name: string, end: string, status: typeof tone, sub?: string, progress?: number) =>
    <ListRow endInTitle title={name} end={<span data-status={status}>{end}</span>} sub={sub}
      lead={<i aria-hidden className={s.lamp} data-status={status} />}>
      {progress !== undefined && <progress aria-label={name} max={100} value={progress} />}
    </ListRow>
  return <><ReadinessTrigger data-native-device="" aria-haspopup="dialog" phone={phone} tone={tone} word={word} onClick={() => setOpen(true)} />
    <Sheet open={open} onClose={() => setOpen(false)} fit title={appConfig.copy.settings.deviceGroup}
      sheetClassName={s.deviceSheet} footer={<>
        {tone === 'ready' && <Button onClick={() => void fixes.test()}>{a.testShort}</Button>}
        {state === 'ready' && !alarm.deviceReady && alarm.available && (alarm.store.optedOut
          ? <Button variant="primary" onClick={() => void fixes.optIn()}>{a.optIn}</Button>
          : label && <Button variant="primary" onClick={() => void fixes.run(fix)}>{label}</Button>)}
        {state === 'ready' && alarm.deviceReady && data.failed && <Button onClick={() => { setOpen(false); openOfflineScreen('retry') }}>{c.retry}</Button>}
        <Button variant="quiet" className={s.details} onClick={() => { setOpen(false); openOfflineScreen() }}>{c.details}<Icon id="chevron" /></Button>
      </>}>
      <div className={s.verdict} data-status={tone}><i className={s.lamp} />{word}</div>
      <div className="set-ready"><ListCard>
        {row(a.connection, state === 'ready' ? c.connected : c.disconnected, state, state === 'down' ? okAt ? fillTemplate(c.lastAnswer, { t: checkTime(okAt) }) : a.connectionNever : undefined)}
        {row(c.data, offlineWord, data.ready ? 'ready' : 'warn', data.ready ? undefined : offlineSub, percent)}
        {/* no connection: the verdict says alarms do not arrive, so the alarm row cannot say «bereit» */}
        {state === 'down' ? row(c.alarmLabel, c.alarmUnreachable, 'down')
          : row(c.alarmLabel, alarmWord, alarm.deviceReady ? 'ready' : 'warn', alarm.available && !alarm.deviceReady ? alarm.store.optedOut ? a.optedOutSub : alarmSub : undefined)}
      </ListCard></div>
    </Sheet>{fixes.guideEl}
  </>
}
