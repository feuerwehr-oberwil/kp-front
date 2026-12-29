import { useEffect, useEffectEvent, useState } from 'react'
import { ApiError, apiPost, isDenial } from './api'

/** How long a reader's page waits before it asks again: its copy was behind, or no answer came. */
const RECHECK_MS = 10_000
/** …and after an answer: the people missing on this page can change without a change it would see. */
const REPEAT_MS = 60_000

/**
 * The signature check for a page whose crew list is cut (a Rapport link): its own hash of `part`
 * would never match, so the server puts the missing people back and answers with the hash a live
 * signature was made for, or null ('' here: no signature matches). `undefined` until it has
 * answered for exactly this content and these signatures (`signatures`, their ids): a new
 * signature on the same content is a new question. No `incidentId` = nothing is asked.
 * `onBehind` runs when the server says this page's crew list is older than the record (409).
 * Used by useReportSignatures · useSignatureLock.
 */
export function useServerScope(incidentId: string | undefined, part: string, signatures: string, onBehind?: () => void): string | undefined {
  const [checked, setChecked] = useState<{ asked: string; scope: string }>()
  const asked = `${signatures}\n${part}`
  const behind = useEffectEvent(() => onBehind?.())
  useEffect(() => {
    if (!incidentId || !part) return
    let alive = true
    let timer: number | undefined
    const ask = () => {
      void apiPost<{ scope: string | null }>(`/api/incidents/${incidentId}/signature-check`, { signed_part: part }).then(
        ({ scope }) => {
          if (!alive) return
          setChecked({ asked, scope: scope ?? '' })
          timer = window.setTimeout(ask, REPEAT_MS)
        },
        (e) => {
          if (!alive || isDenial(e)) return
          if (e instanceof ApiError && e.status === 409) behind()
          timer = window.setTimeout(ask, RECHECK_MS)
        },
      )
    }
    ask()
    return () => { alive = false; window.clearTimeout(timer) }
  }, [incidentId, part, asked])
  return checked?.asked === asked ? checked.scope : undefined
}
