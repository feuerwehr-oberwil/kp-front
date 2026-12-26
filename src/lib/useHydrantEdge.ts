import { useEffect, useState } from 'react'
import { loadHydrantEdge, type OutlineSet } from './api/stationReference'
import { useNetworkLink } from './useOnline'

/** The area the station has hydrant data for, asked once per `source` – the hydrant files on the map,
 *  null while they are not all there. Null until it arrives, and when there is none or the station
 *  refuses it; a «none» is asked again the next time the files are on, or with the network back. */
export function useHydrantEdge(source: string | null): OutlineSet | null {
  const [held, setHeld] = useState<{ source: string; area: OutlineSet } | null>(null)
  const online = useNetworkLink()
  const wanted = source !== held?.source ? source : null
  useEffect(() => {
    if (!wanted) return
    let alive = true
    loadHydrantEdge().then((area) => { if (alive && area) setHeld({ source: wanted, area }) }, () => {}) // refused: no line
    return () => { alive = false }
  }, [wanted, online])
  return held && held.source === source ? held.area : null
}
