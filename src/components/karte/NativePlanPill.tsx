// Loaded only by the native Karte header. Plan readiness augments a healthy alarm indicator.
import { useSyncExternalStore } from 'react'
import { appConfig } from '../../config/appConfig'
import { fillTemplate, formatTime } from '../../lib/format'
import { snapshot, subscribe, sync } from '../../lib/native/planSync'
import { StationRasterRow } from './StationRasterRow'
import { areaSnapshot, subscribeArea } from '../../lib/stationRasterStatus'
import { folder } from '../../lib/native/planSync/files'
import { toast } from '../../lib/ui'
import { Button } from '../Button'
import { ListCard, ListRow } from '../ListRow'
import { ReadinessPill } from './AlarmReadiness'
import s from './Karte.module.css'

export default function NativePlanPill({ phone }: { phone: boolean }) {
  const state = useSyncExternalStore(subscribe, snapshot)
  const area = useSyncExternalStore(subscribeArea, areaSnapshot)
  const c = appConfig.copy.karte.planCopy
  const needsFolder = state.phase === 'folder'
  const complete = state.phase === 'complete'
  const sub = complete ? fillTemplate(c.complete, { n: String(state.count), t: formatTime(new Date(state.last)) })
    : needsFolder ? c.setup : state.phase === 'failed' ? fillTemplate(c.failed, { r: c[state.reason] })
    : fillTemplate(c.running, { n: String(state.count), m: String(state.total) })
  const folderError = () => toast(c.folderError, { tone: 'fail' })
  return <ReadinessPill phone={phone} offlineWord={complete && area.total > 0 && area.count === area.total ? c.ready : undefined}>
    <strong className={s.alarmEyebrow}>{c.heading}</strong>
    <ListCard><ListRow title={c.plans} sub={sub} lead={<span aria-hidden className={complete ? s.alarmDot : `${s.alarmDot} ${s.alarmWarn}`} />} /><StationRasterRow /></ListCard>
    {state.skippedDeletes && <p>{c.short}</p>}
    <div className={s.alarmSumEnd}>
      {needsFolder ? <Button onClick={() => void folder.pick().then(sync).catch(folderError)}>{c.pick}</Button> :
        <><Button disabled={state.phase === 'running'} onClick={() => void sync()}>{c.sync}</Button>
          <Button onClick={() => void folder.show().catch(folderError)}>{c.show}</Button></>}
    </div>
  </ReadinessPill>
}
