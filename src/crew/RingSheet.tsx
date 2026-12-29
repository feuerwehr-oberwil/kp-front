// «Mannschaft alarmieren» (docs/crew.md · «Ringing by hand»): an operator rings groups or people of
// the station's own list, then reads who comes. It opens no Einsatz.
import { useCallback, useState } from 'react'
import { Button } from '../components/Button'
import { Chip } from '../components/Chip'
import { ListCard, ListGroup, ListRow } from '../components/ListRow'
import { SearchField } from '../components/SearchField'
import { ShellLoader } from '../components/ShellLoader'
import { crewText } from '../config/copy/crew'
import { ApiError, apiGet } from '../lib/api'
import type { Out } from '../lib/api/wire'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import type { IncidentMeta } from '../lib/incidents'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { matchesAnyQuery, searchQuery } from '../lib/search'
import { confirmDialog } from '../lib/ui'
import { useFetched } from '../lib/useFetched'
import { useResumingPoll } from '../lib/useResumingPoll'
import { otherMode, outcomeKey, reach, ringsAnew, sendOrder, STATION_ALARMS, type Member, type Mode, type Order, type StationAlarm } from './ring'
import { when } from './words'
import s from './Crew.module.css'

const HITS = 5
const LAST = 5
const phoneCount = (n: number) => (n === 1 ? crewText().ring.phoneOne : fillTemplate(crewText().ring.phones, { n }))
const leftOut = (without: number, off: number) => {
  const C = crewText().ring
  return [without > 0 && fillTemplate(C.without, { n: without }), off > 0 && fillTemplate(C.off, { n: off })].filter(Boolean).join(' · ')
}
const ANSWERS_EVERY = { pollMs: 5_000, resumeGapMs: 2_000 }

type Shown = Pick<StationAlarm, 'id' | 'title'> & { mode?: StationAlarm['mode']; order?: Order }

/** `alarm`: opens on who comes to it instead of a new order. */
export default function RingSheet({ incident, alarm, onClose }: { incident: IncidentMeta | null; alarm?: StationAlarm | null; onClose: () => void }) {
  const [shown, setShown] = useState<Shown | null>(alarm ?? null)
  return shown
    ? <WhoComes alarm={shown} onAnother={() => setShown(null)} onClose={onClose} />
    : <Compose incident={incident} onShow={setShown} onClose={onClose} />
}

function Compose({ incident, onShow, onClose }: { incident: IncidentMeta | null; onShow: (a: Shown) => void; onClose: () => void }) {
  const groups = useFetched(() => apiGet<Out<'TargetGroup'>[]>('/api/crew/dispatch/groups'))
  const members = useFetched(() => apiGet<Member[]>('/api/crew/members'))
  const station = useFetched(async () => {
    const { sender, alarms } = await apiGet<Out<'StationAlarmsOut'>>(STATION_ALARMS)
    const now = Date.now()
    return { sender, alarms: alarms.filter((a) => a.kind === 'alarm').slice(0, LAST).map((a) => ({ ...a, when: when(a.dispatched_at, now) })) }
  })
  const [to, setTo] = useState<readonly string[]>([])
  const [people, setPeople] = useState<readonly string[]>([])
  const [query, setQuery] = useState('')
  const [title, setTitle] = useState(incident?.title ?? '')
  const [address, setAddress] = useState(incident?.address ?? '')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** learned from a refused order; newer than the station's list */
  const [present, setPresent] = useState<Mode | null>(null)
  const C = crewText().ring

  const all = members.data ?? []
  const q = searchQuery(query)
  const hits = q ? all.filter((m) => !people.includes(m.person_id) && matchesAnyQuery(q, m.name)).slice(0, HITS) : []
  const { phones, withoutPhone, off } = reach(all, { groups: to, people })
  const picked = to.length + people.length > 0

  /** What to say before the order, so that nobody trusts a trial. Null = the mode is not known: nothing is
   *  promised. */
  const says = (mode: Mode | null) => {
    if (!mode) return station.data && !station.data.sender ? C.neverSaid : C.modeUnknown
    return mode === 'live' ? '' : mode === 'off' ? C.senderOff : C.notLive
  }
  const mode = present ?? station.data?.sender?.mode ?? null
  const silent = (mode || station.data || station.failed) && says(mode)

  const ring = async () => {
    const text = {
      title: title.trim(), address: address.trim(), text: note.trim(), group_keys: [...to], person_ids: [...people],
      // the pin belongs to the Einsatz's address, not to another one typed here
      ...(incident && address === (incident.address ?? '') ? { lat: incident.lat, lng: incident.lng } : { lat: null, lng: null }),
    }
    let now = mode, changed = false
    for (;;) {
      const anew = ringsAnew(text)
      if (!await confirmDialog({
        title: fillTemplate(C.ask, { phones: phoneCount(phones) }), message: [changed && C.modeChanged, anew && C.anew, says(now) || C.askText].filter(Boolean).join(' '), danger: true, confirmLabel: C.confirm,
        subject: { text: [text.title, text.address].filter(Boolean).join(', ') },
      })) return
      // the ten minutes ended while the question stood
      if (ringsAnew(text) !== anew) continue
      setBusy(true)
      setError('')
      try {
        // ⚠️ an unknown mode goes out as «live»: a sender that is live rings, any other refuses and names its own
        const { alarm_id, ...order } = await sendOrder(text, now ?? 'live')
        return onShow({ id: alarm_id, title: text.title, order })
      } catch (e) {
        setBusy(false)
        const other = otherMode(e)
        if (!other) {
          const status = e instanceof ApiError ? e.status : 0
          return setError(status === 0 || status >= 500 ? (status === 503 ? C.notSetUp : C.lost) : [C.refused, e instanceof ApiError && e.detail].filter(Boolean).join(' '))
        }
        setPresent(other)
        now = other
        changed = true
      }
    }
  }
  const toggle = (key: string) => setTo(to.includes(key) ? to.filter((k) => k !== key) : [...to, key])
  const left = leftOut(withoutPhone, off)

  return (
    <Sheet open onClose={onClose} title={C.title} fit
      footer={<div className={cx(s.stack, s.ringFoot)}>
        {/* beside the button, so that it is seen on every phone without a scroll */}
        {silent && <p className={cx(s.note, 'form-warn')} data-sender="">{silent}</p>}
        {error && <p className="form-warn" role="alert">{error}</p>}
        <Button variant="danger" size="lg" block icon={<Icon id="bell" />} disabled={busy || !phones || !title.trim()} onClick={() => void ring()}>{fillTemplate(C.go, { phones: phoneCount(phones) })}</Button>
      </div>}>
      <div className={s.stack}>
        {(groups.failed || members.failed) && <p className="form-warn" role="alert">{crewText().offline}</p>}
        {(!groups.data || !members.data) && !groups.failed && !members.failed && <ShellLoader />}
        <div role="group" aria-label={C.groups} className={s.choices}>
          {groups.data?.map((g) => <Chip key={g.key} selected={to.includes(g.key)} onClick={() => toggle(g.key)}>{g.name} · {g.people}</Chip>)}
          {people.map((id) => {
            const name = all.find((m) => m.person_id === id)?.name ?? id
            return <Chip key={id} selected icon={<Icon id="close" />} aria-label={fillTemplate(C.remove, { name })} onClick={() => setPeople(people.filter((p) => p !== id))}>{name}</Chip>
          })}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder={C.person} aria-label={C.person} />
        {hits.length > 0 && (
          <ListCard>{hits.map((m) => <ListRow key={m.person_id} lead={<Icon id="plus" />} title={m.name} chevron={false} onClick={() => { setPeople([...people, m.person_id]); setQuery('') }} />)}</ListCard>
        )}
        <div role="group" aria-label={C.templatesLabel} className={s.choices}>
          {C.templates.map((t) => <Chip key={t} outlined onClick={() => setTitle(incident?.title ? `${t}: ${incident.title}` : t)}>{t}</Chip>)}
        </div>
        <label className="ip-field"><span>{C.subject}</span><input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="ip-field"><span>{C.address}</span><input value={address} maxLength={200} onChange={(e) => setAddress(e.target.value)} /></label>
        <label className="ip-field"><span>{C.text}</span><textarea className="ip-textarea" rows={2} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} /></label>
        <div role="status" className={s.counts}>
          {!picked ? C.pick : phones ? <strong>{fillTemplate(C.reach, { phones: phoneCount(phones) })}</strong> : <strong>{C.nobody}</strong>}
          {left && <div>{left}</div>}
        </div>
        {!!station.data?.alarms.length && (
          <ListGroup label={C.last}>
            {station.data.alarms.map((a) => (
              <ListRow key={a.id} title={a.title} sub={[a.when, a.mode === 'live' ? fillTemplate(C.counts, { coming: a.counts.coming, no: a.counts.not_coming, open: a.counts.open }) : C.shadow].join(' · ')} onClick={() => onShow(a)} />
            ))}
          </ListGroup>
        )}
      </div>
    </Sheet>
  )
}

function WhoComes({ alarm, onAnother, onClose }: { alarm: Shown; onAnother: () => void; onClose: () => void }) {
  const [answers, setAnswers] = useState<Out<'AnswersOut'> | null>(null)
  const load = useCallback(async () => setAnswers(await apiGet<Out<'AnswersOut'>>(`/api/crew/alarms/${encodeURIComponent(alarm.id)}/answers`)), [alarm.id])
  useResumingPoll(true, load, ANSWERS_EVERY)
  const C = crewText().ring
  const { order: sent } = alarm
  const key = sent && outcomeKey(sent)
  const missed = sent && leftOut(sent.without_phone, sent.not_on_list)
  /** The station may answer in words this version does not know: «unklar», never one of the two. */
  const said = (p: { answer: string | null }) => (p.answer === null ? null : p.answer === 'coming' || p.answer === 'not_coming' ? p.answer : 'unclear')
  const rank = (p: { answer: string | null }) => ['coming', 'not_coming', 'unclear', null].indexOf(said(p))
  const people = [...answers?.people ?? []].sort((a, b) => rank(a) - rank(b))
  return (
    <Sheet open onClose={onClose} title={alarm.title} fit footer={<Button size="lg" block onClick={onAnother}>{C.another}</Button>}>
      <div className={s.stack}>
        {sent && key && <p role="status" className={cx(s.note, key !== 'all' && 'form-warn')} data-outcome={key}>{fillTemplate(C[key], { phones: phoneCount(sent.phones), left: missed ?? '' })}{key === 'again' && missed && ` ${missed}.`}</p>}
        {!sent && alarm.mode === 'shadow' && <p className={s.note}>{C.shadowText}</p>}
        {answers && <p className={s.counts}>{fillTemplate(C.counts, { coming: answers.counts.coming, no: answers.counts.not_coming, open: answers.counts.open })}</p>}
        {people.length > 0 ? (
          <ListGroup label={C.who}>
            {people.map((p) => (
              <ListRow key={p.person_id} title={p.name}
                end={said(p) === 'coming' ? <span className={s.good}>{C.coming}</span> : said(p) === 'not_coming' ? C.notComing : p.answer ? C.unclear : p.rang ? C.heard : p.received ? C.arrived : C.unheard} />
            ))}
          </ListGroup>
        ) : <p className={s.lead}>{C.waiting}</p>}
      </div>
    </Sheet>
  )
}
