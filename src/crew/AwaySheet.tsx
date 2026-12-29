// «Abwesend …»: until the member is back, for a while, until a time, or planned ahead. A time is
// picked with the app's own wheel. ⚠️ It never stops an alarm: the sheet says so.
import { useState } from 'react'
import { Button, IconButton } from '../components/Button'
import { ListCard, ListRow } from '../components/ListRow'
import { DateTimeField } from '../components/TimeField'
import { crewText } from '../config/copy/crew'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { serverNow } from '../lib/serverClock'
import { toast } from '../lib/ui'
import { dayRange } from '../lib/zeitplanFormat'
import type { CrewStatus } from './api'
import { backToAutomatic, goAway, iso } from './availability'
import { attempt, useCrew } from './context'
import { when } from './words'
import s from './Crew.module.css'

/** How far ahead the wheels reach. */
const DAYS_AHEAD = 180

function tomorrowMorning(now: number): string {
  const d = new Date(now)
  d.setDate(d.getDate() + 1)
  d.setHours(6, 0, 0, 0)
  return d.toISOString()
}

export function AwaySheet({ status, automatic, onClose }: { status: CrewStatus; automatic: boolean; onClose: () => void }) {
  const { api, store, state } = useCrew()
  const [now] = useState(serverNow)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const A = crewText().away
  const C = crewText()
  const watching = !!state.phone?.area.on
  const days = dayRange(new Date(now), new Date(now + DAYS_AHEAD * 86_400_000))

  const change = async (act: () => Promise<CrewStatus>, close = true) => {
    setBusy(true)
    const ok = await attempt(async () => store.setStatus(await act()))
    setBusy(false)
    if (ok && close) onClose()
    return ok
  }
  const twoHours = iso(now + 2 * 3_600_000)
  const morning = tomorrowMorning(now)
  const wrong = !!from && !!to && to <= from
  const plan = async () => {
    if (await change(() => api.addAbsence({ from, to }), false)) {
      setFrom('')
      setTo('')
      toast(A.saved, { tone: 'success' })
    }
  }
  return (
    <Sheet open onClose={onClose} title={A.title} fit>
      <div className={s.stack}>
        {!automatic && <Button variant="go" size="lg" block disabled={busy} onClick={() => void change(() => backToAutomatic(api, status, state.phone?.area))}>{watching ? A.automatic : C.status.again}</Button>}
        <ListCard>
          <ListRow title={watching ? A.untilBack : A.untilSaid} sub={watching ? A.untilBackSub : undefined} disabled={busy} onClick={() => void change(() => goAway(api, null))} />
          <ListRow title={A.hours} sub={fillTemplate(A.until, { when: when(twoHours, now) })} disabled={busy} onClick={() => void change(() => goAway(api, twoHours))} />
          <ListRow title={A.tomorrow} sub={fillTemplate(A.until, { when: when(morning, now) })} disabled={busy} onClick={() => void change(() => goAway(api, morning))} />
          <ListRow title={A.pick} chevron={false}
            end={<DateTimeField ariaLabel={A.pick} days={days} opensOn={twoHours} onCommit={(until) => { if (until && Date.parse(until) > now) void change(() => goAway(api, until)) }} />} />
        </ListCard>
        <p className="ip-hint">{A.note}</p>
        <h3 className="eyebrow">{A.plan}</h3>
        <div className={s.span}>
          <label>{A.from}<DateTimeField ariaLabel={`${A.plan}: ${A.from}`} days={days} value={from} opensOn={morning} onCommit={(v) => setFrom(v ?? '')} /></label>
          <label>{A.to}<DateTimeField ariaLabel={`${A.plan}: ${A.to}`} days={days} value={to} opensOn={from || morning} onCommit={(v) => setTo(v ?? '')} /></label>
          <Button disabled={busy || !from || !to || wrong} onClick={() => void plan()}>{A.add}</Button>
        </div>
        {wrong && <p className="form-warn" role="alert">{A.order}</p>}
        {status.absences.length > 0 && (
          <>
            <h3 className="eyebrow">{A.planned}</h3>
            <ListCard>
              {status.absences.map((a) => (
                <ListRow key={a.id} title={`${when(a.from, now)} – ${when(a.to, now)}`}
                  end={<IconButton label={A.remove} disabled={busy} onClick={() => void change(() => api.dropAbsence(a.id), false)}><Icon id="trash" /></IconButton>} />
              ))}
            </ListCard>
          </>
        )}
      </div>
    </Sheet>
  )
}
