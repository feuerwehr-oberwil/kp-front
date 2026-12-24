import { useEffect, useState } from 'react'
import { persistedPendingRows } from './journalStore'

/**
 * The Verlauf rows this device still holds for one Einsatz, read off its persisted outboxes when
 * the caller mounts – for a surface without that Einsatz's live store («Ist das derselbe
 * Einsatz?», components/DuplicateReview). `null` until the read answers. It words a sentence and
 * decides nothing: the count is not kept current while the caller stays mounted.
 */
export function useUnsentRows(incidentId: string): number | null {
  // the id rides with the count, so another Einsatz never shows the previous one's number
  const [read, setRead] = useState<{ id: string; rows: number } | null>(null)
  useEffect(() => {
    let alive = true
    void persistedPendingRows([incidentId]).then((rows) => { if (alive) setRead({ id: incidentId, rows }) })
    return () => { alive = false }
  }, [incidentId])
  return read?.id === incidentId ? read.rows : null
}
