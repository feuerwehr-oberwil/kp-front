import { useEffect, useState, useSyncExternalStore } from 'react'
import type { ReadinessKey, ReadinessRow } from './alarmReadiness'
import { onPushRegistration, pushRegistration, pushSubscribed, type Registration } from './push'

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

/** Is push KNOWN to be missing on this browser: refused, never allowed, not registered, or its
 *  subscription gone (`held` false)? A registration under way is unknown until its result is in, however
 *  long it takes. Never where the station sends no push (nobody can change that on the device), while
 *  its answer is open (`available` null), after «Mitteilungen ausschalten», or without an account. */
export function pushMissing(rows: readonly ReadinessRow[], c: {
  available: boolean | null; optedOut: boolean; account: boolean; registration: Registration | null; held: boolean | null
}): boolean {
  if (!c.available || c.optedOut || !c.account) return false
  const red = (key: ReadinessKey) => rows.some((r) => r.key === key && r.state === 'red')
  if (red('permission')) return true
  if (!c.registration || c.registration === 'pending') return false
  return c.registration === 'failed' || c.held === false || red('subscription')
}

/** The rows as the sign says it: a registration known to be missing is red with its «Erneuern», whatever
 *  date the device's record holds. While the permission is what is missing, that row stands for it. */
export function liveRows(rows: readonly ReadinessRow[], missing: boolean): readonly ReadinessRow[] {
  if (!missing || rows.some((r) => r.key === 'permission' && r.state === 'red')) return rows
  return rows.map((r) => (r.key === 'subscription' && r.state === 'ok' ? { ...r, state: 'red', fix: 'renew', sub: 'none', at: null } : r))
}

/** the last look, one for every surface: the sign and its open details never say two things */
let lastSeen: { registration: Registration | null; held: boolean | null } | null = null
const seenListeners = new Set<() => void>()
const onSeen = (fn: () => void) => { seenListeners.add(fn); return () => { seenListeners.delete(fn) } }
const readSeen = () => lastSeen

/** What `pushMissing` asks of the browser: this page's registration, and whether it holds a
 *  subscription – looked at again whenever `again` moves. `held` is unknown right after a
 *  registration ended, until it was looked at. */
export function usePushState(again: unknown): { registration: Registration | null; held: boolean | null } {
  const registration = useSyncExternalStore(onPushRegistration, pushRegistration, pushRegistration)
  const seen = useSyncExternalStore(onSeen, readSeen, readSeen)
  useEffect(() => {
    let alive = true
    void pushSubscribed().then((held) => {
      if (!alive || (lastSeen?.held === held && lastSeen.registration === registration)) return
      lastSeen = { registration, held }
      for (const fn of seenListeners) fn()
    })
    return () => { alive = false }
  }, [registration, again])
  return { registration, held: seen?.registration === registration ? seen.held : null }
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
