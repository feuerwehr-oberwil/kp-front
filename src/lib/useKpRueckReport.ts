import { useEffect, useMemo, useRef } from 'react'
import { noteKpRueckDerived, type KpRueckLink } from './incidents'

/** Long enough that typing in the Rapport sends one count, not one per field. */
const SETTLE_MS = 2000
const RETRY_MS = 30_000
const NONE: string[] = []

/** Tells the server what only a device can derive for KP Rück while the Einsatz is connected: how
 *  many details the Rapport misses, the Einsatzleiter drawn on the Karte, and the photos. Said once at the
 *  start and then only when THIS device's own values change, so two devices that count differently
 *  do not take turns. A failed try goes again after RETRY_MS. */
export function useKpRueckReport({ id, link, enabled, open, leader, photoUrls = NONE }: {
  id: string
  link: KpRueckLink | null | undefined
  enabled: boolean
  open: number
  leader: string | null | undefined
  /** the photos of the Verlauf and the Beilagen; one still on this device is not one yet */
  photoUrls?: string[]
}) {
  /** What the server holds from this device; '' while a try is under way or failed. */
  const said = useRef('')
  const on = enabled && !!link && link.status !== 'released'
  const photos = useMemo(() => {
    const ids = photoUrls.flatMap((url) => /^\/api\/media\/([0-9a-f-]{36})$/.exec(url)?.[1] ?? [])
    return [...new Set(ids)].sort().join(' ')
  }, [photoUrls])
  useEffect(() => {
    if (!on) return
    const now = JSON.stringify([id, open, leader || null, photos])
    if (said.current === now) return
    let replaced = false
    const say = () => {
      said.current = ''
      noteKpRueckDerived(id, { report_open: open, leader: leader || null, photos: photos ? photos.split(' ') : [] }).then(
        () => { if (!replaced) said.current = now },
        () => { if (!replaced) timer = setTimeout(say, RETRY_MS) },
      )
    }
    let timer = setTimeout(say, SETTLE_MS)
    return () => { replaced = true; clearTimeout(timer) }
  }, [id, on, open, leader, photos])
}
