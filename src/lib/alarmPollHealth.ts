import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReadinessKey, ReadinessRow } from './alarmReadiness'

// Did the open app reach the server? The Karte head shows «Alarmabruf aktiv» (owner pick UX journeys B3·6, 25.11.2026 – karte/AlarmReadiness · AlarmReadyPill).
// The two always-on watches that bring an alarm to the screen report every round here: the
// incident list (useIncidentWatch – an Einsatz that opened by itself, every account) and the
// Divera pool (useDiveraWatch – an untaken dispatch, editors). Both ask the same server, so the
// last answer of either one is the device's answer. Nothing is stored: a reload starts unknown.

/** Green only while the last good answer is younger than this – two rounds of the 30 s watch. */
export const READY_MAX_AGE_MS = 60_000

export interface AlarmPollHealth {
  /** when a watch round last reached the server */
  okAt: number | null
  /** whether the last round reached the server (`false` = it failed or was served from the
   *  device's cache); kept as the outcome, not a time – two rounds can end in the same millisecond */
  lastOk: boolean | null
}

let health: AlarmPollHealth = { okAt: null, lastOk: null }
const listeners = new Set<() => void>()

/** A watch round ended: `ok` = the server answered. */
export function markAlarmPoll(ok: boolean, now = Date.now()): void {
  health = ok ? { okAt: now, lastOk: true } : { ...health, lastOk: false }
  for (const fn of listeners) fn()
}

/** `ready` while the last round reached the server less than 60 s ago, `down` once a round failed
 *  after it or it is older, `null` before any round has answered (the sign shows nothing). */
export function pollReadiness(h: AlarmPollHealth, now: number): 'ready' | 'down' | null {
  if (h.lastOk == null) return null
  if (!h.lastOk || h.okAt == null) return 'down'
  return now - h.okAt < READY_MAX_AGE_MS ? 'ready' : 'down'
}

export interface NativeReadiness { offline: boolean; alarm: boolean }

/** Red without a connection, on every device. Web is amber while push is known to be missing
 *  (`pushMissing`): the open app hears an alarm, the locked device does not. Native stays amber until
 *  its offline copy and alarm are ready. */
export function readinessTone(connection: 'ready' | 'down', device?: NativeReadiness | null, pushMissing = false) {
  if (connection === 'down') return 'down'
  if (device === undefined && pushMissing) return 'warn'
  return device === undefined || (device?.offline && device.alarm) ? 'ready' : 'warn'
}

/** Is push KNOWN to be missing on this browser: refused, never allowed, not registered, or a station
 *  that sends none (`available` false)? Never while the station's answer is open (`available` null),
 *  after «Mitteilungen ausschalten», or for a session without an account of its own.
 *  `'settling'`: allowed but not registered – the page may be registering right now (lib/push). */
export function pushMissing(rows: readonly ReadinessRow[], c: { available: boolean | null; optedOut: boolean; account: boolean }): boolean | 'settling' {
  if (c.available == null || c.optedOut || !c.account) return false
  if (!c.available) return true
  const red = (key: ReadinessKey) => rows.some((r) => r.key === key && r.state === 'red')
  return red('permission') || (red('subscription') && 'settling')
}

/** How long a page may take to register before «not registered» is said. */
const REGISTER_HOLD_MS = 10_000

/** `pushMissing` over time: a registration that may still be under way counts as unknown for
 *  REGISTER_HOLD_MS; one shown as missing stays so until it goes through. */
export function useSettled(missing: boolean | 'settling'): boolean {
  const [said, setSaid] = useState(false)
  useEffect(() => {
    if (!missing) return
    const t = setTimeout(() => setSaid(true), missing === 'settling' ? REGISTER_HOLD_MS : 0)
    return () => clearTimeout(t)
  }, [missing])
  if (!missing && said) setSaid(false)
  return missing === true || (missing === 'settling' && said)
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const read = () => health

/** The health and its readiness, re-read every 5 s so a watch that stopped answering turns the
 *  sign red without a round of its own. */
export function useAlarmPollHealth(): AlarmPollHealth & { state: 'ready' | 'down' | null } {
  const h = useSyncExternalStore(subscribe, read, read)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(t)
  }, [])
  // a good answer newer than the last tick is fresh at once, not 5 s later
  return { ...h, state: pollReadiness(h, Math.max(now, h.okAt ?? 0)) }
}
