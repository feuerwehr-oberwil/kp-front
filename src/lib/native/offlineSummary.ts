// Weather always needs a network. Only configured offline sources participate in device readiness.
import { plansUsable, type snapshot } from './planSync'
import type { AreaStatus } from '../stationRasterStatus'
import type { Lamp } from '../karte/availability'

type Plan = ReturnType<typeof snapshot>
type Source = { key: string; lamp: Lamp; required: boolean; issue?: string }

export function offlineSummary(plan: Plan, area: AreaStatus, sources?: readonly Source[]) {
  const plansReady = plansUsable(plan)
  const mapReady = area.total > 0 && area.count === area.total
  const registersReady = !!sources?.length && sources.every(row => !row.required || row.lamp === 'device')
  const ready = plansReady && mapReady && registersReady
  const failed = (!plansReady && plan.phase === 'failed') || (!mapReady && area.phase === 'failed')
    || !!sources?.some(row => row.required && row.lamp !== 'device' && row.issue === 'failed')
  const issue = ready ? 'ready' : failed ? 'failed' : !plansReady ? 'plans' : !mapReady ? 'map' : 'registers'
  return { plansReady, mapReady, registersReady, ready, failed, issue } as const
}

/** Physical offline verification is manual. It becomes current only after downloads and alarm setup. */
export function setupStep(folderGranted: boolean, dataReady: boolean, alarmReady: boolean) {
  if (!folderGranted) return 1
  if (!dataReady) return 2
  return alarmReady ? 4 : 3
}
