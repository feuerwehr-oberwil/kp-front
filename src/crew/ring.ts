// Whom an alarm by hand rings, and how an order went.
import type { Out } from '../lib/api/wire'

export type Member = Out<'MemberOut'>
export type StationAlarm = Out<'StationAlarm'>
export const STATION_ALARMS = '/api/crew/station/alarms'

export interface Chosen { groups: readonly string[]; people: readonly string[] }

type Phone = Member['devices'][number]

/** Its member switched the alarms off there. A station that does not know the switch leaves the field out. */
const isMuted = (d: Phone) => 'muted' in d && d.muted === true
const allMuted = (m: Member) => m.devices.length > 0 && m.devices.every(isMuted)
/** An iPhone that rings while its ring switch is on; the station's own `rings` means loud as well. */
const ringsWithSound = (d: Phone) => d.platform === 'ios' && !isMuted(d) && d.checks.notifications && d.checks.battery && !d.checks.loud

/** What the operator's list says about a person's phones; the best one counts. */
export function phoneWord(m: Member): 'off' | 'muted' | 'ready' | 'withSound' | 'silent' | 'invited' | 'noPhone' {
  if (!m.devices.length) return m.invite_open_until ? 'invited' : 'noPhone'
  if (!m.rings) return 'off'
  if (allMuted(m)) return 'muted'
  if (m.phone_ready) return 'ready'
  return m.devices.some(ringsWithSound) ? 'withSound' : 'silent'
}

/** What the station's list says before the sender is asked: the phones it would ring, and how many
 *  people are left out (no phone, or not switched on for alarms, by the station or by themselves). */
export function reach(members: readonly Member[], chosen: Chosen) {
  const meant = members.filter((m) => chosen.people.includes(m.person_id) || m.groups.some((g) => chosen.groups.includes(g)))
  const on = meant.filter((m) => m.rings && !allMuted(m))
  const phones = on.map((m) => m.devices.filter((d) => d.platform !== 'web' && !isMuted(d)).length)
  return {
    phones: phones.reduce((a, n) => a + n, 0),
    withoutPhone: phones.filter((n) => n === 0).length,
    off: meant.length - on.length,
  }
}

/** The answer to an order. `again`: it went out before and its answer got lost, so «none» then means
 *  «already sent». */
export type Order = Omit<Out<'DispatchOut'>, 'alarm_id'> & { again: boolean }

/** Which sentence says how it went; never a plain «sent». */
export function outcomeKey(r: Pick<Order, 'mode' | 'outcome' | 'again'>): 'notLive' | 'again' | 'none' | 'partial' | 'all' {
  if (r.mode !== 'live') return 'notLive'
  if (r.outcome === 'none') return r.again ? 'again' : 'none'
  return r.outcome
}

/** The alarm an Einsatz was opened from (`source_ref`). ⚠️ By its id alone: a place or a time that fits proves nothing. */
export const alarmOf = (sourceRef: string, alarms: readonly StationAlarm[]) =>
  alarms.find((a) => a.id === sourceRef && a.mode === 'live')
