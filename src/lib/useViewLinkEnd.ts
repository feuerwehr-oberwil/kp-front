import { useEffect, useState } from 'react'
import { exchangeLinkToken, type LinkFailure } from './incidentLink'

/** Why a Rapport link's open page lost its session: its 90 days are over, somebody took the link
 *  back, or only the session ran out (`error`, which offers «Erneut versuchen»). The link itself
 *  knows, so it is asked once; undefined until it has answered (link/LinkApp). */
export function useViewLinkEnd(token: string): LinkFailure | undefined {
  const [reason, setReason] = useState<LinkFailure>()
  useEffect(() => {
    let alive = true
    void exchangeLinkToken(token).then((r) => {
      if (alive) setReason(r.ok || r.reason === 'awaiting' ? 'error' : r.reason)
    })
    return () => { alive = false }
  }, [token])
  return reason
}
