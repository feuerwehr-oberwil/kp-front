// «9 kommen · 2 nicht · 11 offen» in the card of a running Einsatz, for operators (docs/crew.md).
import { useCallback, useState } from 'react'
import { crewText } from '../config/copy/crew'
import { apiGet } from '../lib/api'
import type { Out } from '../lib/api/wire'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { useResumingPoll } from '../lib/useResumingPoll'
import { alarmOf, STATION_ALARMS, type StationAlarm } from './ring'
import s from './Crew.module.css'

const EVERY = { pollMs: 10_000, resumeGapMs: 2_000 }

export default function CrewCount({ sourceRef, onOpen }: { sourceRef: string; onOpen: (alarm: StationAlarm) => void }) {
  const [alarm, setAlarm] = useState<StationAlarm | undefined>()
  const load = useCallback(async () => {
    setAlarm(alarmOf(sourceRef, (await apiGet<Out<'StationAlarmsOut'>>(STATION_ALARMS)).alarms))
  }, [sourceRef])
  useResumingPoll(true, load, EVERY)
  if (!alarm) return null
  const { coming, not_coming: no, open } = alarm.counts
  return (
    <button type="button" className={s.countLine} onClick={() => onOpen(alarm)}>
      <Icon id="people" /><span>{fillTemplate(crewText().ring.counts, { coming, no, open })}</span><Icon id="chevron" />
    </button>
  )
}
