// For an officer, under the names on the alarm page: how many of each alarm group are available, which
// ones were called, and the one to call next. The station works all of it out and sends it to officers only.
import { ListGroup, ListRow } from '../components/ListRow'
import { crewText } from '../config/copy/crew'
import { cx } from '../lib/cx'
import { fillTemplate } from '../lib/format'
import { Icon } from '../lib/icons'
import type { AlarmGroup } from './api'
import s from './Crew.module.css'

export function AlarmGroups({ groups, next }: { groups: readonly AlarmGroup[]; next: string | null }) {
  const C = crewText().alarm
  return (
    <ListGroup label={C.alarmGroups}>
      {groups.map((g) => (
        <ListRow key={g.key} className={cx(s.alarmGroup, g.alarmed && s.called)} lead={<Icon id={g.alarmed ? 'bell' : 'people'} />} title={g.name}
          sub={g.alarmed ? C.groupCalled : g.key === next ? <strong className={s.next}>{C.groupNext}</strong> : undefined}
          end={<span aria-label={fillTemplate(C.groupCountLong, { here: g.available, all: g.total })}>{fillTemplate(C.groupCount, { here: g.available, all: g.total })}</span>} />
      ))}
    </ListGroup>
  )
}
