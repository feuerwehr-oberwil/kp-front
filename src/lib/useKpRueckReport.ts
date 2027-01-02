import { useEffect, useRef } from 'react'
import { noteKpRueckDerived, type KpRueckLink } from './incidents'

/** Long enough that typing in the Rapport sends one count, not one per field. */
const SETTLE_MS = 2000
const RETRY_MS = 30_000

/** Tells the server what only a device can derive for KP Rück: how many details the Rapport misses, and
 *  the Einsatzleiter drawn on the Karte. Also before the two are connected, for nobody may have the
 *  Einsatz open when they are. Said once at the start and then only when THIS device's own values change, so two devices that count differently
 *  do not take turns. A failed try goes again after RETRY_MS. */
export function useKpRueckReport({ id, link, enabled, open, leader }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
  open: number
  leader: string | null | undefined
}) {
  /** What the server holds from this device; '' while a try is under way or failed. */
  const said = useRef('')
  const on = enabled && !!link && link.status !== 'released'
  useEffect(() => {
    if (!on) {
      said.current = '' // the server forgets it, as with an Übung
      return
    }
    const now = JSON.stringify([id, open, leader || null])
    if (said.current === now) return
    let replaced = false
    const say = () => {
      said.current = ''
      noteKpRueckDerived(id, { report_open: open, leader: leader || null }).then(
        () => { if (!replaced) said.current = now },
        () => { if (!replaced) timer = setTimeout(say, RETRY_MS) },
      )
    }
    let timer = setTimeout(say, SETTLE_MS)
    return () => { replaced = true; clearTimeout(timer) }
  }, [id, on, open, leader])
}
