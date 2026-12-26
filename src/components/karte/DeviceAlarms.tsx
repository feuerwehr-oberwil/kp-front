// The alarm part of «Dieses Gerät», the same in the phone apps and in the browser.
import { appConfig } from '../../config/appConfig'
import { fillTemplate } from '../../lib/format'
import type { useAlarmPollHealth } from '../../lib/alarmPollHealth'
import { ListCard, ListGroup } from '../ListRow'
import { AlarmReadinessRows } from './AlarmReadiness'
import { DeviceRow } from './DevicePage'
import { checkTime } from './deviceVerdict'
import s from './DevicePage.module.css'

/** «Alarme»: without a connection that comes first, for the setup below it says nothing about it. */
export function DeviceAlarms({ poll, linkSession }: { poll: Pick<ReturnType<typeof useAlarmPollHealth>, 'state' | 'okAt'>; linkSession: boolean }) {
  const { devicePage: d, offlineScreen: c, device: { alarm: a } } = appConfig.copy.karte
  if (linkSession) return null
  return <ListGroup label={d.alarmGroup} bare className={s.alarms}>
    {poll.state === 'down' && <ListCard><DeviceRow icon="cloud-off" title={a.connection} status="down" word={c.disconnected}
      sub={poll.okAt ? fillTemplate(a.connectionDown, { t: checkTime(poll.okAt) }) : a.connectionNever} /></ListCard>}
    <AlarmReadinessRows />
  </ListGroup>
}
