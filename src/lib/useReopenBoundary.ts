import { useMemo, useState } from 'react'
import type { LifecycleBoundary } from './reopenClocks'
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
export function useReopenBoundary(running: boolean, boundary: LifecycleBoundary | null): LifecycleBoundary | null {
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
