// Native Karte readiness sheet. Alarm connectivity and offline file coverage have separate states.
import { useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import { snapshot, subscribe } from '../../lib/native/planSync'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { openOfflineScreen } from '../../lib/openOfflineScreen'
import { Button } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { StationRasterRow } from './StationRasterRow'
import { ReadinessPill } from './AlarmReadiness'
import { offlineSummary } from '../../lib/native/offlineSummary'
import { useAlarmReadiness } from './useAlarmReadiness'
import { refreshDevice } from '../../lib/native/offlineReadiness'

export default function NativePlanPill({ phone }: { phone: boolean }) {
  const state = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const p = appConfig.copy.karte.planCopy
  const c = appConfig.copy.karte.offlineScreen
  // ready = usable offline: every plan in the folder and every tile cached, whatever the last refresh did
  const { plansReady, mapReady } = offlineSummary(state, area)
  const { deviceReady } = useAlarmReadiness()
  return <ReadinessPill phone={phone} device={{ offline: plansReady && mapReady, alarm: deviceReady }}>{close => <>
    <ListCard>
      <ListRow title={p.plans} sub={state.total > 0 ? fillTemplate(c.counts, { n: state.held, m: state.total }) : state.folderName}
        lead={state.total > 0 && <span className="num">{Math.round(100 * state.held / state.total)} %</span>}
        end={plansReady ? p.ready : state.phase === 'complete' ? c.pending : c[state.phase]} />
      <StationRasterRow />
      <ListRow title={c.details} onClick={() => { close(); openOfflineScreen() }} />
    </ListCard>
    <Button onClick={() => void refreshDevice()}>{p.sync}</Button>
  </>}</ReadinessPill>
}
