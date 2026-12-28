import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import type { TimelineEvent, Trupp } from '../types'
import { clockRestartRowId, clocksAfterReopen, type LifecycleBoundary } from './reopenClocks'
import { serverNowIso } from './serverClock'

/**
 * The boundary the Atemschutz clocks of a RUNNING Einsatz count from (lib/reopenClocks ·
 * clocksAfterReopen); null while it is closed.
 *
 * ⚠️ Right after «Wieder öffnen» the newest boundary in this device's Verlauf is still the close:
 * the reopen row comes with the next Verlauf read – and never, while the device is offline. The
 * alarm used to HOLD for it, all of it, without an end (state-machine survey, 22.12.2026). Now the
 * clocks restart at the moment this device saw the Einsatz run again, until the row gives the
 * server's: a crew inside is asked about from the reopen on, and a Notfall or an Alarmdruck rings
 * without any pause.
 */
function useReopenBoundary(running: boolean, boundary: LifecycleBoundary | null): LifecycleBoundary | null {
  const waiting = running && boundary?.kind === 'closed'
  const [seenAt, setSeenAt] = useState<string | null>(null)
  // set while rendering, so no commit ever shows the alarm the old clocks
  if (waiting !== (seenAt != null)) setSeenAt(waiting ? serverNowIso() : null)
  return useMemo(() => {
    if (!running || !boundary) return null
    if (boundary.kind === 'reopened') return boundary
    return { kind: 'reopened', id: boundary.id, at: seenAt ?? boundary.at, closedAt: boundary.at }
  }, [running, boundary, seenAt])
}

/**
 * The Atemschutz clocks of the open Einsatz across «Wieder öffnen» (lib/reopenClocks): every crew
 * still inside counts from the newest reopen, never across the closed interval, which would ring
 * «Überfällig» the instant it runs again.
 *
 * Two halves. `alarmTrupps` lays the restart over the Trupps at once, for the alarm of every device.
 * And a session that writes the Trupps makes it part of the record: the stored clock, and one
 * Verlauf row per crew under a derived id (three tablets, one row).
 */
export function useReopenClocks({ running, boundary, trupps, canWrite, allTrupps, setTrupps, rows, logRestart }: {
  running: boolean
  /** the newest close / reopen in this device's Verlauf (reopenClocks · latestLifecycle) */
  boundary: LifecycleBoundary | null
  /** the Trupps on the board */
  trupps: Trupp[]
  /** this session writes the Trupps now – not in a replay, which only holds them back */
  canWrite: boolean
  /** …and what it writes: the stored list, the removed ones included */
  allTrupps: Trupp[]
  setTrupps: Dispatch<SetStateAction<Trupp[]>>
  /** the Verlauf as this device holds it, so a crew's row is not written twice here */
  rows: readonly TimelineEvent[]
  logRestart: (t: Trupp, rowId: string) => void
}) {
  const reopened = useReopenBoundary(running, boundary)
  const alarmTrupps = useMemo(() => clocksAfterReopen(trupps, reopened), [trupps, reopened])

  // Idempotent: it settles once the Trupps carry the new time. ⚠️ Only the server's own reopen row
  // is written, never this device's moment (reopenClocks).
  useEffect(() => {
    if (!running || !canWrite || boundary?.kind !== 'reopened') return
    const next = clocksAfterReopen(allTrupps, boundary)
    if (next === allTrupps) return
    setTrupps((ts) => clocksAfterReopen(ts, boundary))
    const logged = new Set(rows.map((r) => r.id))
    next.forEach((t, i) => {
      const rowId = clockRestartRowId(boundary.id, t.id)
      if (t !== allTrupps[i] && !logged.has(rowId)) logRestart(t, rowId)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, canWrite, boundary, allTrupps])

  return {
    alarmTrupps,
    /** the clocks run from this device's own reopen time: what the alarm would write is held until
     *  the server's row is here, as a row's id names its clock */
    ownClock: running && boundary?.kind === 'closed',
  }
}
