import { Icon } from '../lib/icons'
import { appConfig } from '../config/appConfig'
import { fillTemplate, formatTime } from '../lib/format'
import { cx } from '../lib/cx'
import type { KpRueckDetails, KpRueckLink } from '../lib/incidents'
import { assignedNotHere } from '../lib/useKpRueckDetails'
import type { AttendanceState, Person } from '../types'
import { Button } from './Button'
import { RankBadge } from './RankBadge'
import s from './Anwesenheit.module.css'

/** «Von KP Rück zugeteilt» above the crew list: the names KP Rück put on its card, dashed like
 *  «Anrückend», because assigned is not present. «da» is the ordinary check-in, and for a name the
 *  Mannschaftsliste does not have the ordinary Gast. A name that only looks like a member's gets no «da». Without a connection the list stays with its time.
 *  Nothing assigned → nothing rendered. */
export function KpRueckAssigned({ details, link, people, attendance, canEdit, onMarkPresent, onAddGuest }: {
  details: KpRueckDetails
  link: KpRueckLink
  people: Person[]
  attendance: AttendanceState
  canEdit: boolean
  onMarkPresent: (p: Person) => void
  onAddGuest?: (name: string, note?: string, from?: { kpRueck?: string }) => void
}) {
  const K = appConfig.copy.kpRueck
  if (!details.people.length && !details.vehicles.length) return null
  const waiting = assignedNotHere(details.people, people, attendance)
  const at = link.as_of && formatTime(new Date(link.as_of))
  return (
    <section className={s.anr} aria-label={K.assigned}>
      <div className={s.kprHead}>
        <span className={s.anrTitle}>
          {K.assigned}
          {waiting.length > 0 && <span className={s.anrCount}>{waiting.length}</span>}
        </span>
        {details.vehicles.length > 0 && (
          <span className={s.anrSummary}>
            {fillTemplate(details.vehicles.length === 1 ? K.vehicle : K.vehicles, { names: details.vehicles.join(', ') })}
          </span>
        )}
        {at && <span className={s.anrSource}>{fillTemplate(link.silent ? K.silent : K.asOf, { t: at })}</span>}
      </div>
      <div className={s.anrBody}>
        {waiting.length > 0 && (
          <ul className={cx(s.anrList, link.silent && s.kprPale)}>
            {waiting.map(({ name, person, nameOfMember, ref }, index) => {
              const label = fillTemplate(appConfig.copy.anrueckend.checkInLabel, { name })
              const checkIn = person ? () => onMarkPresent(person) : !nameOfMember && onAddGuest ? () => onAddGuest(name, undefined, { kpRueck: ref }) : undefined
              return (
                <li key={person?.id ?? (ref || `${name}:${index}`)} className={s.anrRow}>
                  <div className={s.anrWho}>
                    {person && <RankBadge rank={person.rank} />}
                    <span className={s.name}>{name}</span>
                    {nameOfMember && <small className="ip-hint">{K.nameOnly}</small>}
                  </div>
                  {canEdit && checkIn && (
                    <Button className={s.anrDa} icon={<Icon id="check" />} onClick={checkIn} aria-label={label} title={label}>
                      {appConfig.copy.anrueckend.checkIn}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <p className={cx('ip-hint', s.anrFoot)}>{link.silent ? K.silentHint : waiting.length > 0 ? K.assignedHint : K.allHere}</p>
      </div>
    </section>
  )
}
