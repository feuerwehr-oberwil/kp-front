// How a connector's health READS: broken, too long ago, or fine.
//
// ⚠️ The server serves the two timestamps RAW and derives no staleness at all, on purpose
// (backend · `_polling_connector`): «der letzte Erfolg war im Juni» is a judgement about how
// often THIS station expects that connector to fire, and a window invented in the backend would
// either call a quiet Traccar dead or call a dead Divera fine. So the windows live here, one per
// connector, each a generous multiple of its own cadence — long enough that a single missed tick
// or a redeploy is not an alarm, short enough that a rotated key is visible the same shift.

import { appConfig } from './adminAppConfig'
import type { SystemConnector } from './systemTypes'

/** How long a connector may go without a successful run before the card calls it stale.
 *  Alarms poll every 2 min, the Mannschaft runs nightly. */
const STALE_AFTER_MS: Record<string, number> = {
  divera_alarms: 15 * 60_000,
  // asked only while an Einsatz runs (backend scheduler · _vehicle_samples_sweep): between two, an old
  // success is a quiet week and no fault. A failed poll still shows, through its error.
  traccar: Infinity,
  divera_personnel: 2 * 24 * 60 * 60_000,
  // Polled hourly by default (roster.snapshotIntervalMin); a quarter of a day without one
  // success is a feed that stopped, not a slow one.
  roster_snapshot: 6 * 60 * 60_000,
}

/** Does this connector record health at all? The polling rows do; the webhook/push rows carry
 *  nulls, and a «zuletzt erfolgreich: —» under those would be a fact they never claimed. */
export const pollsFor = (id: string): boolean => id in STALE_AFTER_MS

/** What one polling connector's health READS as. Red = broken (the last attempt failed), amber =
 *  warning (it worked, but too long ago), grey = configured and not yet heard from. */
export function connectorHealth(conn: SystemConnector, now: number): {
  tone: 'on' | 'off' | 'warn' | 'err'
  state: string
} {
  const C = appConfig.copy.admin.system
  if (!conn.configured) return { tone: 'off', state: C.notConfigured }
  if (conn.lastError) return { tone: 'err', state: C.connOffline }
  if (!conn.lastSuccess) return { tone: 'off', state: C.connNeverRan }
  const age = now - new Date(conn.lastSuccess).getTime()
  const window = STALE_AFTER_MS[conn.id]
  if (Number.isFinite(age) && window != null && age > window) return { tone: 'warn', state: C.connStale }
  return { tone: 'on', state: C.connOnline }
}

/** An area's state as a badge tone. `unchanged` is a success — the folder simply had nothing
 *  new in it, which is what almost every poll finds. */
export function areaTone(status: string): 'on' | 'off' | 'warn' | 'err' {
  if (status === 'ok' || status === 'unchanged') return 'on'
  if (status === 'auth_failed' || status === 'error') return 'err'
  if (status === 'pending') return 'off'
  return 'warn'
}
