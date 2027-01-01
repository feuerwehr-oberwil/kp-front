import { useEffect, useRef } from 'react'
import { noteKpRueckDerived, type KpRueckLink } from './incidents'

/** Long enough that typing in the Rapport sends one count, not one per field. */
const SETTLE_MS = 2000

/** Tells the server what only a device can derive for KP Rück while the Einsatz is connected: how
 *  many details the Rapport misses, and the Einsatzleiter drawn on the Karte. Said once at the
 *  start and then only when THIS device's own values change, so two devices that count differently
 *  do not take turns. A failed try goes again with the next list poll (`link` is a new object). */
export function useKpRueckReport({ id, link, enabled, open, leader }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
  open: number
  leader: string | null | undefined
}) {
  const said = useRef('')
  useEffect(() => {
    if (!enabled || !link || link.status === 'released') return
    const now = JSON.stringify([id, open, leader || null])
    if (said.current === now) return
    const timer = setTimeout(() => {
      noteKpRueckDerived(id, { report_open: open, leader: leader || null })
        .then(() => { said.current = now })
        .catch(() => { /* the next poll tries again */ })
    }, SETTLE_MS)
    return () => clearTimeout(timer)
  }, [id, link, enabled, open, leader])
}
