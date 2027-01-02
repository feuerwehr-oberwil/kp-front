import { useCallback, useEffect, useState } from 'react'
import { answerKpRueck, getKpRueckDetails, takeKpRueckPhoto, type KpRueckDetails, type KpRueckLink } from './incidents'
import type { AttendanceState, Person } from '../types'

/** What KP Rück says about this Einsatz (backend app/kp_rueck_link_fields · details): read when the list
 *  poll brings a new state of the link, and after an answer. Offline the last one stays. null without a
 *  connection, and for a session that does not write the record: names and a number are in it. */
export function useKpRueckDetails({ id, link, enabled }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
}) {
  const [read, setRead] = useState<{ id: string; details: KpRueckDetails | null } | null>(null)
  const on = enabled && !!link && link.status !== 'released' && link.status !== 'asking'
  useEffect(() => {
    if (!on) return
    let current = true
    getKpRueckDetails(id).then((details) => { if (current) setRead({ id, details }) }, () => undefined)
    return () => { current = false }
  }, [on, link, id])
  const details = on && read?.id === id ? read.details : null
  /** Does it, then reads again what holds now. Throws when it was refused. */
  const tap = useCallback(async (action: Promise<void>) => {
    try {
      await action
    } finally {
      const now = await getKpRueckDetails(id).catch(() => undefined)
      if (now !== undefined) setRead({ id, details: now })
    }
  }, [id])
  return {
    details,
    /** One tap on a question as it is shown. The first answer counts, in both apps. */
    answer: (field: 'address' | 'contact', take: boolean) => tap(answerKpRueck(id, { field, rev: details?.[field]?.rev ?? '', take })),
    /** Puts a photo of KP Rück into the Verlauf, and so into the Rapport. */
    takePhoto: (photo: string) => tap(takeKpRueckPhoto(id, photo)),
  }
}

export interface AssignedNotHere {
  name: string
  /** The member this is, by an id both apps have. */
  person?: Person
  /** Only the name is known, and a member has it too: whoever it is, the list below records them. */
  nameOfMember: boolean
  /** Who it is in KP Rück: the Gast recorded from here keeps it. */
  ref: string
}

/** Who KP Rück assigned and nobody recorded here, neither present nor left: a check-in takes one off the
 *  list. A Gast counts only when they were recorded from this list: two people can have one name. */
export function assignedNotHere(
  assigned: KpRueckDetails['people'], people: Person[], attendance: AttendanceState,
): AssignedNotHere[] {
  const members = new Map(people.map((p) => [p.id, p]))
  const taken = new Set(Object.values(attendance).map((entry) => entry.kpRueck).filter(Boolean))
  return assigned.flatMap(({ name, personnel_id, ref }) => {
    if (ref && taken.has(ref)) return []
    const person = personnel_id ? members.get(personnel_id) : undefined
    if (person) return attendance[person.id] ? [] : [{ name: person.displayName, person, nameOfMember: false, ref }]
    return [{ name, nameOfMember: people.some((p) => p.displayName === name), ref }]
  })
}
