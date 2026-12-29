// For an officer, under the names on the alarm page: how many of each alarm group are available, and
// which groups were called. ⚠️ Mounted for officers only; nobody else's page asks for these numbers here.
import { useCallback, useState } from 'react'
import { ListGroup, ListRow } from '../components/ListRow'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import { useResumingPoll } from '../lib/useResumingPoll'
import type { Availability } from './api'
import { useCrew } from './context'
import s from './Crew.module.css'

const EVERY = { pollMs: 30_000, resumeGapMs: 5_000 }

/** `called` = the names of the alarmed groups: the station takes them from the same list as these rows. */
export function AlarmGroups({ called }: { called: readonly string[] }) {
  const { api } = useCrew()
  const [groups, setGroups] = useState<Availability['groups']>([])
  const load = useCallback(async () => setGroups((await api.availability()).groups), [api])
  useResumingPoll(true, load, EVERY)
  const C = crewText().alarm
  if (!groups.length) return null
  return (
    <ListGroup label={C.alarmGroups}>
      {groups.map((g) => {
        const isCalled = called.includes(g.name)
        const count = { here: g.available, all: g.available + g.away + g.unknown }
        return (
          <ListRow key={g.key} className={cx(s.alarmGroup, isCalled && s.called)} lead={<Icon id={isCalled ? 'bell' : 'people'} />} title={g.name} sub={isCalled ? C.groupCalled : undefined}
            end={<span aria-label={fillTemplate(C.groupCountLong, count)}>{fillTemplate(C.groupCount, count)}</span>} />
        )
      })}
    </ListGroup>
  )
}
