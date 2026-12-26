// The phone apps' answer to «is this device ready?»: the connection first, then the alarm, then what
// it holds offline. The sign on the Karte and the page (OfflineScreen) both read it here.
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime, localeDate } from '../../lib/format'
import type { snapshot } from '../../lib/native/planSync'
import type { offlineSummary } from '../../lib/native/offlineSummary'
import type { AreaStatus } from '../../lib/stationRasterStatus'
import type { DeviceState } from './DevicePage'
import type { AlarmTrouble } from './useAlarmFixes'

/** Keep yesterday's answer distinguishable from one received today. */
export function checkTime(timestamp: number) {
  const date = new Date(timestamp)
  const time = formatTime(date)
  return date.toDateString() === new Date().toDateString() ? time : localeDate(date) + ' ' + time
}

/** No connection: what that means, and when the server last answered. */
export function downState(okAt: number | null, held = false): DeviceState {
  const { devicePage: d, offlineScreen: c, device: { alarm: a } } = appConfig.copy.karte
  return { kind: 'down', head: d.down, word: d.down,
    sub: [d.downSub, (okAt ? fillTemplate(c.lastAnswer, { t: checkTime(okAt) }) : a.connectionNever) + '.', held && d.held].filter(Boolean).join(' ') }
}

const share = (done: number, total: number) => total > 0 ? Math.min(99, Math.floor(100 * done / total)) : undefined

export function deviceVerdict({ connection, okAt, trouble, known, data, plan, area }: {
  connection: 'ready' | 'down' | null
  okAt: number | null
  trouble: AlarmTrouble | null
  /** the alarm and the registers have been looked at; until then nothing is called missing */
  known: boolean
  data: ReturnType<typeof offlineSummary>
  plan: ReturnType<typeof snapshot>
  area: AreaStatus
}): DeviceState {
  const { devicePage: d, offlineScreen: c, planCopy: p, device: { alarm: a } } = appConfig.copy.karte
  if (connection === 'down') return downState(okAt, data.ready)
  if (trouble) return { kind: 'warn', head: trouble.head, sub: trouble.sub, word: d.signAlarm }
  if (data.failed) return { kind: 'warn', head: c.syncFailed, word: d.signSync,
    sub: !data.plansReady && plan.phase === 'failed' ? p[plan.reason] : d.below }
  const plans = !data.plansReady && plan.phase === 'running'
  if (plans || (data.plansReady && !data.mapReady && area.phase === 'running')) {
    const verifying = plans && !!plan.work?.total && plan.work.done >= plan.work.total
    const percent = verifying ? undefined : plans ? share(plan.held, plan.total) : share(area.count, area.total)
    const part = plans ? [p.plans, plan.total > 0 && fillTemplate(c.counts, { n: Math.min(plan.held, plan.total), m: plan.total })].filter(Boolean).join(' ') : d.map
    return { kind: 'load', head: verifying ? c.checking : c.loadData, sub: fillTemplate(d.loadingSub, { part }), percent,
      word: percent === undefined ? c.running : percent + ' %' }
  }
  if (!data.ready && known && plan.phase !== 'pending') {
    const reason = !data.plansReady ? plan.phase === 'folder' ? p.setup : plan.phase === 'paused' ? c.plansPaused : d.below
      : !data.mapReady ? area.phase === 'unavailable' ? c.noMap : area.phase === 'partial' || area.phase === 'complete' ? c.mapWaits : d.below : d.below
    return { kind: 'warn', head: a.offlineMissing, sub: reason, word: d.signData }
  }
  if (!data.ready || !known || !connection) return { kind: 'pending', head: c.pending, word: c.pending }
  return { kind: 'ready', head: d.ready, word: d.ready, sub: [d.readyBoth, plan.last > 0 && fillTemplate(c.checked, { t: checkTime(plan.last) })].filter(Boolean).join(' · ') }
}
