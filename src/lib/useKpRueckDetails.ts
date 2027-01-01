import { useCallback, useEffect, useState } from 'react'
import { answerKpRueck, getKpRueckDetails, type KpRueckDetails, type KpRueckLink } from './incidents'
import type { AttendanceState, Person } from '../types'

/** What KP Rück says about this Einsatz (backend app/kp_rueck_link · details): read when the list
 *  poll brings a new state of the link, and after an answer. Offline the last one stays. null without a
 *  connection, and for a session that does not write the record: names and a number are in it. */
export function useKpRueckDetails({ id, link, enabled }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
}) {
  const [read, setRead] = useState<{ id: string; details: KpRueckDetails | null } | null>(null)
  const on = enabled && !!link && link.status !== 'released'
  useEffect(() => {
    if (!on) return
    let current = true
    getKpRueckDetails(id).then((details) => { if (current) setRead({ id, details }) }, () => undefined)
    return () => { current = false }
  }, [on, link, id])
  /** One tap on a value of KP Rück. Throws when it was not saved, or KP Rück says another one by now. */
  const answer = useCallback(async (field: 'address' | 'contact', value: string, take: boolean) => {
    try {
      await answerKpRueck(id, { field, value, take })
    } finally {
      const details = await getKpRueckDetails(id).catch(() => undefined)
      if (details !== undefined) setRead({ id, details })
    }
  }, [id])
  return { details: on && read?.id === id ? read.details : null, answer }
}

/** The names KP Rück assigned that are not recorded here, neither present nor left: a check-in
 *  takes one off the list. `person` is absent for a name the Mannschaftsliste does not have. */
export function assignedNotHere(
  assigned: KpRueckDetails['people'], people: Person[], attendance: AttendanceState,
): { name: string; person?: Person }[] {
  const recorded = new Set(Object.values(attendance).map((a) => a.displayNameSnapshot))
  return assigned.flatMap(({ name, personnel_id }) => {
    const person = people.find((p) => p.id === personnel_id)
    const here = person ? attendance[person.id] : recorded.has(name)
    return here ? [] : [{ name: person?.displayName ?? name, person }]
  })
}
