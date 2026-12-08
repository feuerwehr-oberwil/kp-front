// Both native surfaces use the connection first, then the alarm, then offline coverage.
import { appConfig } from '../../config/appConfig'
import { readinessTone } from '../../lib/alarmPollHealth'
import { fillTemplate, formatTime, localeDate } from '../../lib/format'
import type { snapshot } from '../../lib/native/planSync'
import type { offlineSummary } from '../../lib/native/offlineSummary'

/** Keep yesterday's answer distinguishable from one received today. */
export function checkTime(timestamp: number) {
  const date = new Date(timestamp)
  const time = formatTime(date)
  return date.toDateString() === new Date().toDateString() ? time : localeDate(date) + ' ' + time
}

export function deviceVerdict(connection: 'ready' | 'down' | null, alarm: boolean,
  data: ReturnType<typeof offlineSummary>, plan: ReturnType<typeof snapshot>) {
  const { device: { alarm: a }, offlineScreen: c } = appConfig.copy.karte
  const count = fillTemplate(c.counts, { n: Math.min(plan.held, plan.total), m: plan.total })
  const loading = data.issue === 'plans' && plan.phase === 'running' && plan.total > 0
  const tone = readinessTone(connection ?? 'ready', { offline: data.ready && connection !== null, alarm })
  const word = tone === 'down' ? a.pillDown : !alarm ? a.alarmMissing : data.failed ? c.syncFailed
    : loading ? fillTemplate(c.loadingData, { count }) : !data.ready ? a.offlineMissing : connection ? c.deviceReady : c.pending
  const failed = connection !== 'down' && alarm && data.failed
  return { tone, word, count, loading, failed } as const
}
