import { ListCard, ListGroup, ListRow } from '../components/ListRow'
import { ShellLoader } from '../components/ShellLoader'
import { crewText } from '../config/copy/crew'
import { fillTemplate } from '../lib/format'
import { useFetched } from '../lib/useFetched'
import { useCrew } from './context'
import { CrewPage } from './CrewPage'
import { when } from './words'
import s from './Crew.module.css'

/** «Wer ist da»: numbers per alarm group for everybody. The station sends the names to officers only. */
export function PeopleScreen({ onBack }: { onBack: () => void }) {
  const { api, state } = useCrew()
  const { data, failed } = useFetched(api.availability)
  const C = crewText().people
  return (
    <CrewPage title={C.title} onBack={onBack}>
      {failed && !data && <p className="form-warn" role="alert">{crewText().offline}</p>}
      {!data && !failed && <ShellLoader />}
      {data && (
        <ListCard>
          {data.groups.map((g) => (
            <ListRow key={g.key} title={g.name} sub={g.unknown > 0 ? fillTemplate(C.unknown, { n: g.unknown }) : undefined} end={fillTemplate(C.group, { here: g.available, away: g.away })} />
          ))}
        </ListCard>
      )}
      {data?.people && (
        <ListGroup label={C.names} count={data.people.length}>
          {data.people.map((p) => (
            <ListRow key={p.person_id} title={p.name}
              end={p.available === null ? C.noWord : p.available ? <span className={s.good}>{C.here}</span> : p.until ? fillTemplate(C.awayUntil, { when: when(p.until, state.now) }) : C.away} />
          ))}
        </ListGroup>
      )}
    </CrewPage>
  )
}
