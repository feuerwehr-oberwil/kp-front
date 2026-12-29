// One alarm out of its two sources: what the phone received (there at once, without the station) and
// what the station says (who comes, and what another phone of this member answered).
import type { CrewAnswer, CrewPhoneAlarm } from '../lib/native/crewPhone'
import type { AlarmGroup, ServerAlarm } from './api'

/** An answer given in a browser that the station has not taken yet. The phone app has a queue of its own. */
export interface PendingAnswer { alarmId: string; answer: CrewAnswer; at: string }

export interface CrewAlarm {
  id: string
  test: boolean
  title: string
  address: string
  text: string
  groups: string[]
  place: [number, number] | null
  at: string
  /** the station ended it */
  closed: boolean
  answer: CrewAnswer | null
  /** the answer is on this phone only */
  unsent: boolean
  /** the station did not take the last answer given here; `answer` is what it has instead */
  refused: boolean
  /** this phone's own receipt, null = the push did not reach it */
  received: { rang: boolean } | null
  /** null = the station has not told yet */
  counts: ServerAlarm['counts'] | null
  /** names, for an officer only */
  coming: string[] | null
  /** for an officer only */
  alarmGroups: AlarmGroup[] | null
  /** key of the group to call next: a hint by the station's own rule, null = none */
  nextGroup: string | null
}

/** As long as the station waits for an answer when nobody ends the alarm (docs/crew.md). */
const OPEN_MS = { alarm: 6 * 3_600_000, test: 10 * 60_000 }

export const isOpen = (a: CrewAlarm, now: number) => !a.closed && now - Date.parse(a.at) < OPEN_MS[a.test ? 'test' : 'alarm']

/** The alarm that must be on the screen: open and without an answer, the newest first. */
export const asking = (alarms: readonly CrewAlarm[], now: number) => alarms.filter((a) => isOpen(a, now) && !a.answer)

/** Newest first. `waiting`: the phone still holds answers the station has not taken. `refused`: ids of
 *  alarms whose last answer from here it will never take. */
export function mergeAlarms(server: readonly ServerAlarm[], phone: readonly CrewPhoneAlarm[], pending: readonly PendingAnswer[], waiting: boolean, refused: readonly string[] = []): CrewAlarm[] {
  const one = (s: ServerAlarm | undefined, p: CrewPhoneAlarm | undefined): CrewAlarm | null => {
    // ⚠️ the texts and the end come from the higher `rev`: a push may be ahead of the station or behind it
    const text = s && p ? (s.rev >= p.rev ? s : p) : s ?? p
    if (!text) return null
    const given = pending.find((a) => a.alarmId === text.id)?.answer
    const no = !given && (!!p?.refused || refused.includes(text.id))
    const own = no ? undefined : p?.answer
    const kept = given ?? (waiting && own !== s?.my_answer ? own : undefined)
    return {
      id: text.id,
      test: s?.kind === 'test' || p?.kind === 'test',
      title: text.title, address: text.address, text: text.text,
      groups: s?.groups ?? (p?.group ? [p.group] : []),
      place: text.lat !== null && text.lng !== null ? [text.lng, text.lat] : null,
      at: s?.dispatched_at ?? p?.received_at ?? '',
      closed: text.kind === 'standdown' || !!s?.closed_at,
      answer: kept ?? s?.my_answer ?? own ?? null,
      unsent: !!kept,
      refused: no,
      received: p ? { rang: p.rang } : null,
      counts: s?.counts ?? null,
      coming: s?.coming ?? null,
      alarmGroups: s?.alarm_groups ?? null,
      nextGroup: s?.next_group ?? null,
    }
  }
  const ids = new Set([...server, ...phone].map((a) => a.id))
  return [...ids].flatMap((id) => one(server.find((a) => a.id === id), phone.find((a) => a.id === id)) ?? [])
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
