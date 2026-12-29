// Whom an alarm by hand rings, and how an order went.
import type { Out } from '../lib/api/wire'

export type Member = Out<'MemberOut'>
export type StationAlarm = Out<'StationAlarm'>
export const STATION_ALARMS = '/api/crew/station/alarms'

export interface Chosen { groups: readonly string[]; people: readonly string[] }

type Phone = Member['devices'][number]

/** An iPhone that rings while its ring switch is on; the station's own `rings` means loud as well.
 *  Without a push token (`registered`) no alarm reaches it, whatever it allows. */
const ringsWithSound = (d: Phone) => d.platform === 'ios' && d.registered && !d.muted && d.checks.notifications && d.checks.battery && !d.checks.loud

/** What the operator's list says about a person's phones; the best one counts. */
export function phoneWord(m: Member): 'off' | 'muted' | 'ready' | 'withSound' | 'silent' | 'invited' | 'noPhone' {
  if (!m.devices.length) return m.invite_open_until ? 'invited' : 'noPhone'
  if (!m.rings) return 'off'
  if (m.muted) return 'muted'
  if (m.phone_ready) return 'ready'
  return m.devices.some(ringsWithSound) ? 'withSound' : 'silent'
}

/** What the station's list says before the sender is asked: the phones it would ring, and how many
 *  people are left out (no phone, or not switched on for alarms, by the station or by themselves). */
export function reach(members: readonly Member[], chosen: Chosen) {
  const meant = members.filter((m) => chosen.people.includes(m.person_id) || m.groups.some((g) => chosen.groups.includes(g)))
  const on = meant.filter((m) => m.rings && !m.muted)
  const phones = on.map((m) => m.devices.filter((d) => d.platform !== 'web' && !d.muted).length)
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
