import { useEffect, useRef } from 'react'
import { noteKpRueckDerived, type KpRueckLink } from './incidents'

/** Long enough that typing in the Rapport sends one count, not one per field. */
const SETTLE_MS = 2000
const RETRY_MS = 30_000
/** The server refuses a longer name, and the count with it. */
const NAME_MAX = 200

/** Tells the server what only a device can derive for KP Rück: how many details the Rapport misses, and
 *  the Einsatzleiter drawn on the Karte. Also before the two are connected, for nobody may have the
 *  Einsatz open when they are. Said once at the start and then only when THIS device's own values
 *  change, so two devices that count differently do not take turns. One request at a time, so an older
 *  one never arrives last. A failed try goes again after RETRY_MS. */
export function useKpRueckReport({ id, link, enabled, open, leader }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
  open: number
  leader: string | null | undefined
}) {
  /** What the server holds from this device; '' while a try is under way or failed. */
  const said = useRef('')
  /** Done when the request under way is. */
  const sending = useRef(Promise.resolve())
  const name = [...(leader ?? '')].slice(0, NAME_MAX).join('') || null
  const on = enabled && !!link && link.status !== 'released'
  useEffect(() => {
    if (!on) {
      said.current = '' // the server forgets it, as with an Übung
      return
    }
    const now = JSON.stringify([id, open, name])
    if (said.current === now) return
    let replaced = false
    const say = () => {
      said.current = ''
      sending.current = sending.current.then(async () => {
        if (replaced) return
        try {
          await noteKpRueckDerived(id, { report_open: open, leader: name })
          if (!replaced) said.current = now
        } catch {
          if (!replaced) timer = setTimeout(say, RETRY_MS)
        }
      })
    }
    let timer = setTimeout(say, SETTLE_MS)
    return () => { replaced = true; clearTimeout(timer) }
  }, [id, on, open, name])
}
