// «Mannschaft alarmieren» (docs/alarm-server.md · «Alarm by hand»): an editor rings groups of the alarm
// server or people of the own Mannschaft, then reads who comes. It opens no Einsatz.
import { useCallback, useState } from 'react'
import { Button } from '../Button'
import { Chip } from '../Chip'
import { ListCard, ListGroup, ListRow } from '../ListRow'
import { SearchField } from '../SearchField'
import { ShellLoader } from '../ShellLoader'
import { ringText } from '../../config/copy/ring'
import { ApiError, apiGet } from '../../lib/api'
import type { Out } from '../../lib/api/wire'
import { cx } from '../../lib/cx'
import { fillTemplate, hhmm } from '../../lib/format'
import { listPersonnel, type IncidentMeta } from '../../lib/incidents'
import { Icon } from '../../lib/icons'
import { Sheet } from '../../lib/overlays'
import { matchesAnyQuery, searchQuery } from '../../lib/search'
import { confirmDialog } from '../../lib/ui'
import { useFetched } from '../../lib/useFetched'
import { useResumingPoll } from '../../lib/useResumingPoll'
import { modeOf, otherMode, outcomeKey, sendOrder, type Mode, type Order, type OrderText } from './ring'
import s from './Ring.module.css'

const HITS = 5
const ANSWERS_EVERY = { pollMs: 5_000, resumeGapMs: 2_000 }
const STATION_EVERY = { pollMs: 30_000, resumeGapMs: 5_000 }

const count = (n: number, one: string, many: string) => (n === 1 ? one : fillTemplate(many, { n }))
const phoneCount = (n: number) => count(n, ringText().phoneOne, ringText().phones)

type Sent = { title: string; order: Order }
/** An order without an answer: `key` is its words, which make it this order at the backend too. */
type Lost = { key: string; title: string }

/** ⚠️ They stay until the same order is confirmed, whatever happens to another one. */
const LostOrders = ({ lost }: { lost: readonly Lost[] }) =>
  lost.map(({ key, title }) => <p key={key} className="form-warn" role="alert">{fillTemplate(ringText().lost, { title })}</p>)

export default function RingSheet({ incident, onClose }: { incident: IncidentMeta | null; onClose: () => void }) {
  const [sent, setSent] = useState<Sent | null>(null)
  const [lost, setLost] = useState<readonly Lost[]>([])
  return sent
    ? <WhoComes {...sent} lost={lost} onAnother={() => setSent(null)} onClose={onClose} />
    : <Compose incident={incident} lost={lost} setLost={setLost} onSent={setSent} onClose={onClose} />
}

function Compose({ incident, lost, setLost, onSent, onClose }: {
  incident: IncidentMeta | null; lost: readonly Lost[]; setLost: (lost: readonly Lost[]) => void; onSent: (sent: Sent) => void; onClose: () => void
}) {
  /** `failed`: the last question had no answer; `data` is then of `at` */
  const [station, setStation] = useState<{ data: Out<'AlarmServerState'> | null; at: Date; failed: boolean }>({ data: null, at: new Date(), failed: false })
  const crew = useFetched(() => listPersonnel())
  const [to, setTo] = useState<readonly string[]>([])
  const [people, setPeople] = useState<readonly string[]>([])
  const [query, setQuery] = useState('')
  const [title, setTitle] = useState(incident?.title ?? '')
  const [address, setAddress] = useState(incident?.address ?? '')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** learned from a refused order; newer than what the server said at first */
  const [present, setPresent] = useState<Mode | null>(null)
  const C = ringText()

  const ask = useCallback(async () => {
    const data = await apiGet<Out<'AlarmServerState'>>('/api/alarm-server').catch(() => null)
    const at = new Date()
    setStation((old) => (data && !(data.problem && old.data) ? { data, at, failed: false } : { ...old, failed: true }))
    if (data?.mode) setPresent(null)
  }, [])
  useResumingPoll(true, ask, STATION_EVERY)

  const all = crew.data ?? []
  const groups = station.data?.groups ?? []
  const q = searchQuery(query)
  const hits = q ? all.filter((p) => !people.includes(p.id) && matchesAnyQuery(q, p.displayName)).slice(0, HITS) : []

  // The phones are known per group. Somebody can be in two groups, and a person's phones are not told here:
  // only for a single group is there a number of phones, else the choice itself is named.
  const only = to.length === 1 && !people.length ? groups.find((g) => g.key === to[0]) : undefined
  const target = typeof only?.phones === 'number'
    ? phoneCount(only.phones)
    : [to.length && count(to.length, C.groupOne, C.groupCount), people.length && count(people.length, C.personOne, C.personCount)].filter(Boolean).join(', ')
  const nobody = only?.phones === 0

  /** What to say before the order, so that nobody trusts a trial. */
  const says = (mode: Mode | null) => (!mode ? C.modeUnknown : mode === 'live' ? '' : mode === 'off' ? C.senderOff : C.notLive)
  const mode = present ?? station.data?.mode ?? null
  const silent = (mode || station.data || station.failed) && says(mode)

  const ring = async () => {
    const text: OrderText = {
      incident_id: incident?.id ?? null,
      title: title.trim(), address: address.trim(), text: note.trim(), group_keys: [...to], personnel_ids: [...people],
      // the pin belongs to the Einsatz's address, not to another one typed here
      ...(incident && address === (incident.address ?? '') ? { lat: incident.lat, lng: incident.lng } : { lat: null, lng: null }),
    }
    const key = JSON.stringify(text)
    const others = lost.filter((l) => l.key !== key)
    let now = mode, changed = false
    for (;;) {
      if (!await confirmDialog({
        title: fillTemplate(C.ask, { target }), message: [changed && C.modeChanged, says(now) || C.askText].filter(Boolean).join(' '), danger: true, confirmLabel: C.confirm,
        subject: { text: [text.title, text.address].filter(Boolean).join(', ') },
      })) return
      setBusy(true)
      setError('')
      try {
        // ⚠️ an unknown mode goes out as «live»: a server that is live rings, any other refuses and names its own
        const order = await sendOrder(text, now ?? 'live')
        setLost(others)
        return onSent({ title: text.title, order })
      } catch (e) {
        setBusy(false)
        const other = otherMode(e)
        if (!other) {
          const status = e instanceof ApiError ? e.status : 0
          if (status === 0 || status >= 500) {
            const seen = modeOf(e)
            if (seen) setPresent(seen)
            return setLost([...others, { key, title: text.title }])
          }
          return setError([others.length === lost.length && C.refused, e instanceof ApiError && e.detail].filter(Boolean).join(' '))
        }
        setPresent(other)
        now = other
        changed = true
      }
    }
  }
  const toggle = (key: string) => setTo(to.includes(key) ? to.filter((k) => k !== key) : [...to, key])

  return (
    <Sheet open onClose={onClose} title={C.title} fit
      footer={<div className={cx(s.stack, s.foot)}>
        {/* beside the button, so that it is seen on every phone without a scroll */}
        {silent && <p className={cx(s.note, 'form-warn')} data-mode={mode ?? ''}>{silent}</p>}
        <LostOrders lost={lost} />
        {error && <p className="form-warn" role="alert">{error}</p>}
        <Button variant="danger" size="lg" block icon={<Icon id="bell" />} disabled={busy || !target || nobody || !title.trim()} onClick={() => void ring()}>{target ? fillTemplate(C.go, { target }) : C.confirm}</Button>
      </div>}>
      <div className={s.stack}>
        {(station.failed || crew.failed || station.data?.problem) && (
          <p className="form-warn" role="alert">{station.data && !station.data.problem && !crew.failed ? fillTemplate(C.old, { time: hhmm(station.at) }) : C.offline}</p>
        )}
        {(!station.data || !crew.data) && !station.failed && !crew.failed && <ShellLoader />}
        <div role="group" aria-label={C.groups} className={s.choices}>
          {groups.map((g) => <Chip key={g.key} selected={to.includes(g.key)} onClick={() => toggle(g.key)}>{g.name} · {g.people}</Chip>)}
          {people.map((id) => {
            const name = all.find((p) => p.id === id)?.displayName ?? id
            return <Chip key={id} selected icon={<Icon id="close" />} aria-label={fillTemplate(C.remove, { name })} onClick={() => setPeople(people.filter((p) => p !== id))}>{name}</Chip>
          })}
        </div>
        <SearchField value={query} onChange={setQuery} placeholder={C.person} aria-label={C.person} />
        {hits.length > 0 && (
          <ListCard>{hits.map((p) => <ListRow key={p.id} lead={<Icon id="plus" />} title={p.displayName} chevron={false} onClick={() => { setPeople([...people, p.id]); setQuery('') }} />)}</ListCard>
        )}
        <div role="group" aria-label={C.templatesLabel} className={s.choices}>
          {C.templates.map((t) => <Chip key={t} outlined onClick={() => setTitle(incident?.title ? `${t}: ${incident.title}` : t)}>{t}</Chip>)}
        </div>
        <label className="ip-field"><span>{C.subject}</span><input className="ip-input" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="ip-field"><span>{C.address}</span><input className="ip-input" value={address} maxLength={200} onChange={(e) => setAddress(e.target.value)} /></label>
        <label className="ip-field"><span>{C.text}</span><textarea className="ip-textarea" rows={2} value={note} maxLength={4000} onChange={(e) => setNote(e.target.value)} /></label>
        <div role="status" className={s.counts}>
          {!target ? C.pick : <strong>{nobody ? C.nobody : fillTemplate(C.reach, { target })}</strong>}
          {!!only?.without_phone && <div>{fillTemplate(C.without, { n: only.without_phone })}</div>}
        </div>
      </div>
    </Sheet>
  )
}

function WhoComes({ title, order, lost, onAnother, onClose }: Sent & { lost: readonly Lost[]; onAnother: () => void; onClose: () => void }) {
  const [answers, setAnswers] = useState<Out<'AlarmAnswers'> | null>(null)
  const load = useCallback(async () => setAnswers(await apiGet<Out<'AlarmAnswers'>>(`/api/alarm-server/alarms/${encodeURIComponent(order.alarm_id)}/answers`)), [order.alarm_id])
  useResumingPoll(true, load, ANSWERS_EVERY)
  const C = ringText()
  const key = outcomeKey(order)
  const missed = [
    order.without_phone > 0 && fillTemplate(C.without, { n: order.without_phone }),
    order.not_on_list > 0 && fillTemplate(C.off, { n: order.not_on_list }),
    order.unlinked > 0 && fillTemplate(C.unlinked, { n: order.unlinked }),
  ].filter(Boolean).join(' · ')
  /** The server may answer in words this version does not know: «unklar», never one of the two. */
  const said = (p: { answer: string | null }) => (p.answer === null ? null : p.answer === 'coming' || p.answer === 'not_coming' ? p.answer : 'unclear')
  const rank = (p: { answer: string | null }) => ['coming', 'not_coming', 'unclear', null].indexOf(said(p))
  const people = [...answers?.people ?? []].sort((a, b) => rank(a) - rank(b))
  return (
    <Sheet open onClose={onClose} title={title} fit footer={<Button size="lg" block onClick={onAnother}>{C.another}</Button>}>
      <div className={s.stack}>
        <p role="status" className={cx(s.note, key !== 'all' && 'form-warn')} data-outcome={key}>{fillTemplate(C[key], { target: phoneCount(order.phones), left: missed || C.noPhone })}{key === 'again' && missed && ` ${missed}.`}</p>
        <LostOrders lost={lost} />
        {answers && <p className={s.counts}>{fillTemplate(C.counts, { coming: answers.counts.coming, no: answers.counts.not_coming, open: answers.counts.open })}</p>}
        {people.length > 0 ? (
          <ListGroup label={C.who}>
            {people.map((p) => (
              <ListRow key={p.person_id} title={p.name}
                end={said(p) === 'coming' ? <span className={s.good}>{C.coming}</span> : said(p) === 'not_coming' ? C.notComing : p.answer ? C.unclear : p.rang ? C.heard : p.received ? C.arrived : C.unheard} />
            ))}
          </ListGroup>
        ) : !answers && <p className={s.lead}>{C.waiting}</p>}
      </div>
    </Sheet>
  )
}
