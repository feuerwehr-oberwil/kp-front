// «Mannschaft alarmieren» (docs/crew.md · «Ringing by hand»): an operator rings groups or people of
// the station's own list, then reads who comes. It opens no Einsatz.
import { useCallback, useState } from 'react'
import { Button } from '../components/Button'
import { Chip } from '../components/Chip'
import { ListCard, ListGroup, ListRow } from '../components/ListRow'
import { SearchField } from '../components/SearchField'
import { ShellLoader } from '../components/ShellLoader'
import { crewText } from '../config/copy/crew'
import { ApiError, apiGet, apiPost } from '../lib/api'
import type { In, Out } from '../lib/api/wire'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { newId } from '../lib/ids'
import type { IncidentMeta } from '../lib/incidents'
import { Icon } from '../lib/icons'
import { Sheet } from '../lib/overlays'
import { matchesAnyQuery, searchQuery } from '../lib/search'
import { confirmDialog } from '../lib/ui'
import { useFetched } from '../lib/useFetched'
import { useResumingPoll } from '../lib/useResumingPoll'
import { outcomeKey, reach, STATION_ALARMS, type Member, type Order, type StationAlarm } from './ring'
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
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** ⚠️ One reference per order, kept until the sender answered: the same order again rings nobody
   *  twice. A changed one is a new alarm. */
  const [order, setOrder] = useState<{ key: string; ref: string } | null>(null)
  const C = crewText().ring

  const all = members.data ?? []
  const q = searchQuery(query)
  const hits = q ? all.filter((m) => !people.includes(m.person_id) && matchesAnyQuery(q, m.name)).slice(0, HITS) : []
  const { phones, withoutPhone, off } = reach(all, { groups: to, people })
  const picked = to.length + people.length > 0

  const sender = station.data?.sender
  // before the order, so that nobody trusts a trial; without an answer of the station nothing is claimed
  const silent = station.data && (!sender ? C.neverSaid : sender.mode === 'live' ? '' : sender.mode === 'off' ? C.senderOff : C.notLive)

  const ring = async () => {
    if (!await confirmDialog({
      title: fillTemplate(C.ask, { phones: phoneCount(phones) }), message: silent || C.askText, danger: true, confirmLabel: C.confirm,
      subject: { text: [title.trim(), address.trim()].filter(Boolean).join(', ') },
    })) return
    const body = {
      title: title.trim(), address: address.trim(), text: text.trim(), group_keys: [...to], person_ids: [...people],
      // the pin belongs to the Einsatz's address, not to another one typed here
      ...(incident && address === (incident.address ?? '') ? { lat: incident.lat, lng: incident.lng } : { lat: null, lng: null }),
    } satisfies Omit<In<'DispatchIn'>, 'external_ref'>
    const key = JSON.stringify(body)
    const again = order?.key === key
    const ref = again ? order.ref : newId('incident')
    setOrder({ key, ref })
    setBusy(true)
    setError('')
    try {
      const { alarm_id, ...said } = await apiPost<Out<'DispatchOut'>>('/api/crew/dispatch', { ...body, external_ref: ref })
      onShow({ id: alarm_id, title: body.title, order: { ...said, again } })
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      setError(status === 0 || status >= 500 ? (status === 503 ? C.notSetUp : C.lost) : [C.refused, e instanceof ApiError && e.detail].filter(Boolean).join(' '))
      setBusy(false)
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
        <label className="ip-field"><span>{C.text}</span><textarea className="ip-textarea" rows={2} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} /></label>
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
  const rank = { coming: 0, not_coming: 1 }
  const people = [...answers?.people ?? []].sort((a, b) => (a.answer ? rank[a.answer] : 2) - (b.answer ? rank[b.answer] : 2))
  return (
    <Sheet open onClose={onClose} title={alarm.title} fit footer={<Button size="lg" block onClick={onAnother}>{C.another}</Button>}>
      <div className={s.stack}>
        {sent && key && <p role="status" className={cx(s.note, key !== 'all' && 'form-warn')} data-outcome={key}>{fillTemplate(C[key], { phones: phoneCount(sent.phones), left: missed ?? '' })}</p>}
        {!sent && alarm.mode === 'shadow' && <p className={s.note}>{C.shadowText}</p>}
        {answers && <p className={s.counts}>{fillTemplate(C.counts, { coming: answers.counts.coming, no: answers.counts.not_coming, open: answers.counts.open })}</p>}
        {people.length > 0 ? (
          <ListGroup label={C.who}>
            {people.map((p) => (
              <ListRow key={p.person_id} title={p.name}
                end={p.answer === 'coming' ? <span className={s.good}>{C.coming}</span> : p.answer ? C.notComing : p.rang ? C.heard : p.received ? C.arrived : C.unheard} />
            ))}
          </ListGroup>
        ) : <p className={s.lead}>{C.waiting}</p>}
      </div>
    </Sheet>
  )
}
