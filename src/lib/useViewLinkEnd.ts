import { useEffect, useState } from 'react'
import { exchangeLinkToken } from './incidentLink'

/** Why a Rapport link's open page lost its session: its 90 days are over, or somebody took the link
 *  back. The link itself knows, so it is asked once; undefined until it has answered (link/LinkApp). */
export function useViewLinkEnd(token: string): 'expired' | 'invalid' | undefined {
  const [reason, setReason] = useState<'expired' | 'invalid'>()
  useEffect(() => {
    let alive = true
    void exchangeLinkToken(token).then((r) => { if (alive) setReason(!r.ok && r.reason === 'expired' ? 'expired' : 'invalid') })
    return () => { alive = false }
  }, [token])
  return reason
}
