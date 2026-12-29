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
import { keepRung, outcomeKey, reach, rungHere, type Member, type Rung } from './ring'
import { when } from './words'
import s from './Crew.module.css'

const HITS = 5
const phoneCount = (n: number) => (n === 1 ? crewText().ring.phoneOne : fillTemplate(crewText().ring.phones, { n }))
const ANSWERS_EVERY = { pollMs: 5_000, resumeGapMs: 2_000 }

export default function RingSheet({ incident, onClose }: { incident: IncidentMeta | null; onClose: () => void }) {
  const [rung, setRung] = useState<Rung | null>(null)
  return rung
    ? <WhoComes rung={rung} onAnother={() => setRung(null)} onClose={onClose} />
    : <Compose incident={incident} onRung={setRung} onClose={onClose} />
}

function Compose({ incident, onRung, onClose }: { incident: IncidentMeta | null; onRung: (r: Rung) => void; onClose: () => void }) {
  const groups = useFetched(() => apiGet<Out<'TargetGroup'>[]>('/api/crew/dispatch/groups'))
  const members = useFetched(() => apiGet<Member[]>('/api/crew/members'))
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
  const [earlier] = useState(() => { const now = Date.now(); return rungHere(now).map((r) => ({ ...r, when: when(r.at, now) })) })
  const C = crewText().ring

  const all = members.data ?? []
  const q = searchQuery(query)
  const hits = q ? all.filter((m) => !people.includes(m.person_id) && matchesAnyQuery(q, m.name)).slice(0, HITS) : []
  const { phones, withoutPhone, off } = reach(all, { groups: to, people })
  const picked = to.length + people.length > 0

  const ring = async () => {
    if (!await confirmDialog({
      title: fillTemplate(C.ask, { phones: phoneCount(phones) }), message: C.askText, danger: true, confirmLabel: C.confirm,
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
      const done: Rung = { ...said, id: alarm_id, title: body.title, at: new Date().toISOString(), again }
      keepRung(done)
      onRung(done)
    } catch (e) {
      const status = e instanceof ApiError ? e.status : 0
      setError(status === 0 || status >= 500 ? (status === 503 ? C.notSetUp : C.lost) : [C.refused, e instanceof ApiError && e.detail].filter(Boolean).join(' '))
      setBusy(false)
    }
  }
  const toggle = (key: string) => setTo(to.includes(key) ? to.filter((k) => k !== key) : [...to, key])
  const left = [withoutPhone > 0 && fillTemplate(C.without, { n: withoutPhone }), off > 0 && fillTemplate(C.off, { n: off })].filter(Boolean).join(' · ')

  return (
    <Sheet open onClose={onClose} title={C.title} fit
      footer={<Button variant="danger" size="lg" block icon={<Icon id="bell" />} disabled={busy || !phones || !title.trim()} onClick={() => void ring()}>{fillTemplate(C.go, { phones: phoneCount(phones) })}</Button>}>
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
        {error && <p className="form-warn" role="alert">{error}</p>}
        {earlier.length > 0 && (
          <ListGroup label={C.last}>
            {earlier.map((r) => <ListRow key={r.id} title={r.title} end={r.when} onClick={() => onRung(r)} />)}
          </ListGroup>
        )}
      </div>
    </Sheet>
  )
}

function WhoComes({ rung, onAnother, onClose }: { rung: Rung; onAnother: () => void; onClose: () => void }) {
  const [answers, setAnswers] = useState<Out<'AnswersOut'> | null>(null)
  const load = useCallback(async () => setAnswers(await apiGet<Out<'AnswersOut'>>(`/api/crew/alarms/${encodeURIComponent(rung.id)}/answers`)), [rung.id])
  useResumingPoll(true, load, ANSWERS_EVERY)
  const C = crewText().ring
  const key = outcomeKey(rung)
  const order = { coming: 0, not_coming: 1 }
  const people = [...answers?.people ?? []].sort((a, b) => (a.answer ? order[a.answer] : 2) - (b.answer ? order[b.answer] : 2))
  return (
    <Sheet open onClose={onClose} title={rung.title} fit footer={<Button size="lg" block onClick={onAnother}>{C.another}</Button>}>
      <div className={s.stack}>
        <p role="status" className={cx(s.note, key !== 'all' && 'form-warn')} data-outcome={key}>{fillTemplate(C[key], { phones: phoneCount(rung.phones), without: rung.without_phone })}</p>
        {answers && <p className={s.counts}>{fillTemplate(C.counts, { coming: answers.counts.coming, no: answers.counts.not_coming, open: answers.counts.open })}</p>}
        {people.length > 0 ? (
          <ListGroup label={C.who}>
            {people.map((p) => (
              <ListRow key={p.person_id} title={p.name}
                end={p.answer === 'coming' ? <span className={s.good}>{C.coming}</span> : p.answer ? C.notComing : p.rang ? C.heard : C.open} />
            ))}
          </ListGroup>
        ) : <p className={s.lead}>{C.waiting}</p>}
      </div>
    </Sheet>
  )
}
