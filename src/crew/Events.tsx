import { useState } from 'react'
import { Button } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { ListCard, ListRow } from '../components/ListRow'
import { ShellLoader } from '../components/ShellLoader'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { downloadBlob } from '../lib/download'
import { Icon } from '../lib/icons'
import { useFetched } from '../lib/useFetched'
import type { CrewEvent } from './api'
import { attempt, useCrew } from './context'
import { CrewPage } from './CrewPage'
import { eventDay, eventLine } from './words'
import s from './Crew.module.css'

/** A Termin: the date tile, what and where, the member's own line. A tap shows the rest of it. */
export function EventRow({ event }: { event: CrewEvent }) {
  const { api, state } = useCrew()
  const [open, setOpen] = useState(false)
  const C = crewText().events
  const day = eventDay(event.start, state.now)
  const more = !!event.text || event.attachments.length > 0
  return (
    <>
      <ListRow className={cx(event.cancelled && s.cancelled)} lead={<span className={s.date}><small>{day.weekday}</small><b>{day.day}</b>{day.month && <small>{day.month}</small>}</span>}
        title={event.title} chevron={false} aria-expanded={more ? open : undefined} onClick={more ? () => setOpen(!open) : undefined}
        sub={<>{event.cancelled && <strong className={s.bad}>{C.cancelled} · </strong>}{eventLine(event)}{event.note && <span className={s.mine}>{event.note}</span>}</>} />
      {open && (
        <div className={s.more}>
          {event.text && <p>{event.text}</p>}
          {event.attachments.map((name) => (
            <Button key={name} icon={<Icon id="doc" />} onClick={() => void attempt(async () => { await downloadBlob(await api.attachment(event.uid, name), name) })}>{name}</Button>
          ))}
        </div>
      )}
    </>
  )
}

export function EventsScreen({ onBack }: { onBack: () => void }) {
  const { api, state } = useCrew()
  const events = useFetched(api.events)
  const C = crewText().events
  // without the station the few of «Meine Seite» are better than nothing
  const list = events.data ?? (events.failed ? state.me?.next_events : null)
  return (
    <CrewPage title={C.all} onBack={onBack}>
      {!list ? <ShellLoader /> : list.length === 0 ? <EmptyState icon="clock" title={C.none} sub={C.noneSub} />
        : <ListCard>{list.map((e) => <EventRow key={e.uid} event={e} />)}</ListCard>}
    </CrewPage>
  )
}
