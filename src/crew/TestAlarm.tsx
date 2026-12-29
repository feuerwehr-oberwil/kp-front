import { useState } from 'react'
import { Button } from '../components/Button'
import { crewText } from '../config/copy/crew'
import { ApiError } from '../lib/api'
import type { CrewPhoneState } from '../lib/native/crewPhone'
import { serverNow } from '../lib/serverClock'
import { useLate } from '../lib/useLate'
import { useCrew } from './context'
import s from './Crew.module.css'

/** The station rings this phone after 10 s. One that hears nothing for this long says so. */
const SILENT_MS = 30_000

/** The proof that this phone rings: the alarm goes the whole way through the station. */
export function TestAlarm({ phone }: { phone: CrewPhoneState }) {
  const { api, state } = useCrew()
  const [since, setSince] = useState<number | null>(null)
  const [problem, setProblem] = useState('')
  const T = crewText().test
  const heard = since === null ? undefined : state.alarms.find((a) => a.test && Date.parse(a.at) >= since)
  const missing = useLate(since !== null && !heard && !problem, SILENT_MS)

  const start = async () => {
    setProblem('')
    // a little earlier: the station stamps the alarm with its own clock
    setSince(serverNow() - 5_000)
    try { await api.testAlarm(phone.deviceId) } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      setSince(null)
      setProblem(status === 409 ? T.noToken : status === 503 ? T.off : status === 429 ? T.tooMany : crewText().offline)
    }
  }
  const said = problem || (heard ? T.arrived : missing ? T.missing : since !== null ? T.coming : T.text)
  return (
    <div className={s.stack}>
      <p className={s.lead} role="status">{said}</p>
      <Button variant={heard ? 'secondary' : 'primary'} size="lg" block disabled={since !== null && !heard && !missing} onClick={() => void start()}>{T.start}</Button>
    </div>
  )
}
