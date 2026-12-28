// The phone apps' sign in the Karte head: the connection, the alarm and what the device holds offline.
import { useSyncExternalStore } from 'react'
import { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { snapshot, subscribe } from '../../lib/native/planSync'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { offlineSummary } from '../../lib/native/offlineSummary'
import { useOfflineFacts } from '../../lib/native/offlineReadiness'
import { DeviceSign } from './DevicePage'
import { deviceVerdict } from './deviceVerdict'
import { alarmTrouble } from './useAlarmFixes'
import { useAlarmReadiness } from './useAlarmReadiness'

export default function NativePlanPill({ onOpen }: { onOpen: () => void }) {
  const plan = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const { state, okAt } = useAlarmPollHealth()
  const alarm = useAlarmReadiness()
  const facts = useOfflineFacts(0, false)
  if (!state) return null
  const verdict = deviceVerdict({ connection: state, okAt, plan, area, data: offlineSummary(plan, area, facts?.rows),
    trouble: alarmTrouble(alarm, true), known: !!facts && alarm.available !== null })
  return verdict.kind === 'ready' ? null : <DeviceSign {...verdict} onOpen={onOpen} />
}
