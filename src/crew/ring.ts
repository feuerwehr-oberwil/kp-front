// Whom an alarm by hand rings, and what this device remembers of the alarms it rang.
import type { Out } from '../lib/api/wire'

export type Member = Out<'MemberOut'>

export interface Chosen { groups: readonly string[]; people: readonly string[] }

/** What the station's list says before the sender is asked: the people it would ring, their phones,
 *  and who is left out (no phone, or not switched on for alarms). */
export function reach(members: readonly Member[], chosen: Chosen) {
  const meant = members.filter((m) => chosen.people.includes(m.person_id) || m.groups.some((g) => chosen.groups.includes(g)))
  const on = meant.filter((m) => m.rings)
  const phones = on.map((m) => m.devices.filter((d) => d.platform !== 'web').length)
  return {
    people: phones.filter((n) => n > 0).length,
    phones: phones.reduce((a, n) => a + n, 0),
    withoutPhone: phones.filter((n) => n === 0).length,
    off: meant.length - on.length,
  }
}

export interface Rung extends Pick<Out<'DispatchOut'>, 'mode' | 'phones' | 'without_phone' | 'outcome'> {
  id: string
  title: string
  at: string
  /** the order went out before and its answer got lost: «none» then means «already rung» */
  again: boolean
}

const KEY = 'kp-front:crew-rung'
const KEEP_MS = 24 * 3_600_000

/** The alarms of the last day that were rung here. ⚠️ No route lists them all. */
export function rungHere(now = Date.now()): Rung[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Rung[]
    return list.filter((r) => now - Date.parse(r.at) < KEEP_MS)
  } catch { return [] }
}
export function keepRung(rung: Rung): void {
  try { localStorage.setItem(KEY, JSON.stringify([rung, ...rungHere().filter((r) => r.id !== rung.id)].slice(0, 5))) } catch { /* the sheet still shows it */ }
}

/** Which sentence says how it went; never a plain «sent». */
export function outcomeKey(r: Pick<Rung, 'mode' | 'outcome' | 'again'>): 'notLive' | 'again' | 'none' | 'partial' | 'all' {
  if (r.mode !== 'live') return 'notLive'
  if (r.outcome === 'none') return r.again ? 'again' : 'none'
  return r.outcome
}
