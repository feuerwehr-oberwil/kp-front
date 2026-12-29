import { useState } from 'react'
import { Button } from '../components/Button'
import { crewText } from '../config/copy/crew'
import { ApiError } from '../lib/api'
import type { CrewPhoneState } from '../lib/native/crewPhone'
import { useLate } from '../lib/useLate'
import { useCrew } from './context'
import s from './Crew.module.css'

/** The station rings this phone after 10 s. One that hears nothing for this long says so. */
const SILENT_MS = 30_000

/** The proof that this phone rings: the alarm goes the whole way through the station. */
export function TestAlarm({ phone }: { phone: CrewPhoneState }) {
  const { api, state } = useCrew()
  /** the tests this phone had before; null = none was started here */
  const [before, setBefore] = useState<readonly string[] | null>(null)
  const [problem, setProblem] = useState('')
  const T = crewText().test
  // ⚠️ only what this phone itself received: the station lists a test also while the phone stays silent
  const here = state.alarms.filter((a) => a.test && a.received)
  const heard = before && here.find((a) => !before.includes(a.id))
  const missing = useLate(!!before && !heard, SILENT_MS)

  const start = async () => {
    setProblem('')
    setBefore(here.map((a) => a.id))
    try { await api.testAlarm(phone.deviceId) } catch (e) {
      const { status, code } = e instanceof ApiError ? e : { status: 0, code: undefined }
      setBefore(null)
      setProblem(code === 'crew_sender_mode' ? T.notLive : status === 409 ? T.noToken : status === 503 ? T.off : status === 429 ? T.tooMany : crewText().offline)
    }
  }
  const said = problem || (heard ? (heard.received?.rang ? T.arrived : T.arrivedSilent) : missing ? T.missing : before ? T.coming : T.text)
  return (
    <div className={s.stack}>
      <p className={s.lead} role="status">{said}</p>
      <Button variant={heard ? 'secondary' : 'primary'} size="lg" block disabled={!!before && !heard && !missing} onClick={() => void start()}>{T.start}</Button>
    </div>
  )
}
