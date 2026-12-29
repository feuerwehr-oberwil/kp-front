// Over the Einsätze on a member's own phone: an alarm that waits for their answer. A tap opens it;
// the ✕ puts it aside on this screen. Loaded only on a phone where a member signed in (main.tsx).
import { useState } from 'react'
import { IconButton } from '../components/Button'
import { crewText } from '../config/copy/crew'
import { Icon } from '../lib/icons'
import { crewPhone } from '../lib/native/crewPhone'
import { useResumingPoll, WATCH_POLL_MS, WATCH_RESUME_GAP_MS } from '../lib/useResumingPoll'
import { asking } from './alarms'
import { crewApi } from './api'
import { useStore } from './context'
import { openMyMessages, openMyPage } from './start'
import { createCrewStore } from './store'
import s from './Crew.module.css'

function create() {
  const store = createCrewStore(crewApi, crewPhone())
  // a tapped message, also the tap that started the app
  store.subscribe(() => { if (store.get().called?.id === null) openMyMessages() })
  return store
}

export default function AlarmBar() {
  const [store] = useState(create)
  const { ready, out, ending, alarms, now } = useStore(store)
  const [aside, setAside] = useState<readonly string[]>([])
  useResumingPoll(ready && (!out || ending), store.refresh, { pollMs: WATCH_POLL_MS, resumeGapMs: WATCH_RESUME_GAP_MS })
  const alarm = asking(alarms, now).find((a) => !a.test && !aside.includes(a.id))
  if (!alarm) return null
  const C = crewText().alarm
  return (
    <div className={s.bar} role="alert">
      <button type="button" className={s.call} onClick={openMyPage}>
        <Icon id="bell" />
        <span><small>{C.unanswered}</small><strong>{alarm.title}</strong>{alarm.address}</span>
      </button>
      <IconButton label={crewText().back} onClick={() => setAside([...aside, alarm.id])}><Icon id="close" /></IconButton>
    </div>
  )
}
