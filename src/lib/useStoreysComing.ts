import { useEffect, useState } from 'react'

/** Longer than a normal pass: the sheets are asked one by one, then the pages are measured
 *  (floorPackBinding · PACK_TRIM_MS). */
export const STOREYS_WAIT_MS = 8000

/**
 * May the Gebäude's storeys still come up by themselves? While true, «Gebäude» says it is loading
 * and does not offer the Umrisse: «Übernehmen» there would put a bare outline in the place of the
 * station's plan. `open` = no stack yet, and not yet known that there will be none. Bounded, so
 * without a network the outline can still be picked. Called by IncidentWorkspace.
 */
export function useStoreysComing(open: boolean): boolean {
  const [over, setOver] = useState(false)
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => setOver(true), STOREYS_WAIT_MS)
    return () => { clearTimeout(t); setOver(false) }
  }, [open])
  return open && !over
}
