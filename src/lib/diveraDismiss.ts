// Per-device dismissal of the Meldeleiste's «Neuer Alarm» row (localStorage `kp.divera.dismissed`).
// Its ✕ puts THE ROW away on this device, nothing else (owner, 17.11.2026: «Just list it, no hidden
// state»): it NEVER archives/removes the dispatch for the crew (that would be a server-side,
// everyone-sees-it delete), and the alarm stays listed in the «Einsätze» lists – home's and the
// Einsatz menu – as an alarm nobody opened (`waitingAlarms`) until it is taken or 3 h old.
import type { DiveraAlarm } from './incidents'

const KEY = 'kp.divera.dismissed'
const CAP = 50 // keep the tiny pref bounded

export function loadDismissedAlarms(): Set<number> {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]') as number[])
  } catch {
    return new Set()
  }
}

/** Add `id` to this device's dismissed set (bounded) and return the new set. */
export function dismissAlarm(id: number): Set<number> {
  const ids = [...loadDismissedAlarms().add(id)].slice(-CAP)
  try {
    localStorage.setItem(KEY, JSON.stringify(ids))
  } catch {
    /* private mode — dismissal is best-effort, session-only then */
  }
  return new Set(ids)
}

const HOUR_MS = 60 * 60 * 1000
const ALARM_MAX_AGE_MS = 3 * HOUR_MS // only surface dispatches < 3h old
/** How long after its alarm time a closed alarm stays listed – as long as the server serves it
 *  (backend · divera.AUTO_OPEN_MAX_AGE); a tablet without a connection keeps its last list. */
const CLOSED_MAX_AGE_MS = 24 * HOUR_MS
/** Is an alarm that arrived at `at` (ISO) still inside the 3-h window its row stands in? Also the
 *  window of a hidden «Alarm aktualisiert»'s menu row (lib/alarmUpdate · alarmUpdateHidden). */
export function inAlarmWindow(at: string, now = Date.now(), maxAge = ALARM_MAX_AGE_MS): boolean {
  // age < 3h; no lower bound so minor server/device clock skew can't hide a fresh alarm
  const age = now - new Date(at).getTime()
  return Number.isFinite(age) && age < maxAge
}

/** When the alarm went out (ISO): an alarm that reached the board late says its own time, not the
 *  arrival. Without one, or with one no clock can show, the arrival. */
export function alarmedAt(a: DiveraAlarm): string {
  const at = new Date((a.ts_create ?? 0) * 1000)
  return at.getTime() > 0 ? at.toISOString() : a.received_at
}

/** The alarms waiting to be opened, as the «Einsätze» lists carry them, the latest dispatch first:
 *  on the board for less than 3 h (the pool holds only untaken ones, but keeps them for ever),
 *  whether or not the row was ✕-ed here. A closed one (`closed`) until 24 h after its alarm. */
export function waitingAlarms(alarms: DiveraAlarm[], now = Date.now()): DiveraAlarm[] {
  return alarms
    .filter((a) => a.closed ? inAlarmWindow(alarmedAt(a), now, CLOSED_MAX_AGE_MS) : inAlarmWindow(a.received_at, now))
    .sort((a, b) => Date.parse(alarmedAt(b)) - Date.parse(alarmedAt(a)))
}

/** The pool alarms the Meldeleiste row can actually show: not dismissed on this device, younger than 3 h,
 *  and not over before the board heard of them (`closed` – those are only listed).
 *  ⚠️ Whoever asks «is the alarm row busy» asks THIS, never the raw pool – the pool endpoint has
 *  no age limit, and one stale or ×-ed alarm used to hide the «Neuer Einsatz» row for good
 *  (sweep 09.11.2026, UX.6). */
export function shownAlarms(alarms: DiveraAlarm[], dismissed: ReadonlySet<number>, now = Date.now()): DiveraAlarm[] {
  return waitingAlarms(alarms, now).filter((a) => !a.closed && !dismissed.has(a.divera_id))
}
