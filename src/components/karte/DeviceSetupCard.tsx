// The first start of the native app: one card on the Karte while the offline data loads by itself
// and the alarm waits for its permission. It goes for good once both are ready, or with «Später»;
// what is still open then stays in the readiness dot, and an alarm that is off with AlarmNudgeCard.
import { useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'
import { LATER_DAYS, alarmReady, patchReadinessStore } from '../../lib/alarmReadiness'
import { cx } from '../../lib/cx'
import { Icon } from '../../lib/icons'
import { useOfflineFacts } from '../../lib/native/offlineReadiness'
import { offlineSummary } from '../../lib/native/offlineSummary'
import { choosePlanFolder, snapshot, subscribe } from '../../lib/native/planSync'
import { finishSetup, openOfflineScreen, useFinishSetup } from '../../lib/openOfflineScreen'
import { nudgeHeight } from '../../lib/publishHeight'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { toast } from '../../lib/ui'
import { useNetworkLink } from '../../lib/useOnline'
import { Button } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { fixLabel, nativeAlarmIssue, readinessReason, useAlarmFixes } from './useAlarmFixes'
import { useAlarmReadiness, useRecordAlarmCheck } from './useAlarmReadiness'
import k from './Karte.module.css'
import s from './DeviceSetupCard.module.css'

export default function DeviceSetupCard({ phone }: { phone: boolean }) {
  const { device: { alarm: a }, offlineScreen: c, planCopy: p } = appConfig.copy.karte
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const online = useNetworkLink()
  const facts = useOfflineFacts(0, false)
  const data = offlineSummary(plan, area, facts?.rows)
  const { rows, store, available, linkSession, role, refresh } = useAlarmReadiness()
  const { run } = useAlarmFixes(refresh)
  const alarmSet = available === true && !store.optedOut && alarmReady(rows)
  // no alarm to set up: a build without push, a link session, or «Mitteilungen ausschalten»
  const noAlarm = available === false || linkSession || store.optedOut
  const done = data.ready && (alarmSet || noAlarm)
  useRecordAlarmCheck(alarmSet, store.lastCheck)
  useFinishSetup(done)
  if (done) return null

  const folder = plan.phase === 'folder'
  // One stage at a time: the plans by their number, as in the readiness sheet, then the map (one large
  // file, no number of its own) and the registers. What holds that stage up takes the place of its name.
  const phase = !data.plansReady ? plan.phase : !data.mapReady ? area.phase : undefined
  const trouble = data.ready ? undefined : !online || phase === 'offline' ? c.offline
    : phase === 'failed' || (data.plansReady && data.mapReady && data.failed) ? c.syncFailed
      : phase === 'paused' ? c.plansPaused : phase === 'unavailable' ? c.noMap
        // «complete» without one tile: the run ended before it could load (lib/native/basemapSync)
        : phase === 'partial' || (data.plansReady && phase === 'complete') ? c.mapWaits : undefined
  const loading = !trouble && !folder && !data.ready
  const percent = loading && !data.plansReady && plan.total ? Math.min(99, Math.floor(100 * plan.held / plan.total)) : undefined
  const part = !data.plansReady ? p.plans : !data.mapReady ? c.serviceArea : c.registerWord
  const { issue, fix } = nativeAlarmIssue(rows)
  const label = fixLabel(fix, a)
  const later = () => { patchReadinessStore({ laterUntil: Date.now() + LATER_DAYS * 24 * 3600 * 1000 }); finishSetup() }
  return <section ref={nudgeHeight} className={cx(k.alarmCard, phone && k.alarmCardPhone, s.setupCard)} aria-label={c.setup} data-alarm-nudge="setup">
    <ListCard>
      <ListRow endInTitle title={data.ready ? c.data : c.loadData} sub={trouble ?? (loading ? part : undefined)} onClick={() => openOfflineScreen()}
        end={data.ready ? <span data-status="ready">{c.readyWord}</span> : loading && (percent != null ? percent + ' %' : c.running)}
        lead={trouble && <Icon id="warn" />}>
        {percent != null && <progress aria-label={c.loadData} max={100} value={percent} />}
      </ListRow>
      {folder && <ListRow title={p.pick} sub={p.setup} lead={<Icon id="doc" />}
        onClick={() => void choosePlanFolder().catch(() => toast(p.folderError, { tone: 'fail' }))} />}
      {!noAlarm && <ListRow title={c.alarmLabel} lead={<Icon id="bell" />}
        sub={alarmSet ? undefined : available === null ? c.pending : issue && readinessReason(issue, role)}
        end={alarmSet ? <span data-status="ready">{c.readyWord}</span>
          : available && label && <Button variant="primary" onClick={() => void run(fix)}>{label}</Button>} />}
    </ListCard>
    <div className={k.alarmActs}><Button variant="quiet" onClick={later}>{a.later}</Button></div>
  </section>
}
