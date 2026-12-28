import { useEffect, useState } from 'react'
import { loadHydrantEdge, type OutlineSet } from './api/stationReference'
import { useNetworkLink } from './useOnline'

/** The area the station has hydrant data for, while the map draws exactly the `drawn` hydrants it was
 *  made from: with an older file, a crop or one Ebene of two there is none. Asked when that number
 *  changes, and while there is none again with the network back; null when the station refuses it. */
export function useHydrantEdge(drawn: number): OutlineSet | null {
  const [area, setArea] = useState<OutlineSet | null>(null)
  const online = useNetworkLink()
  const fits = !!area && area.count === drawn
  const ask = fits ? 0 : drawn
  useEffect(() => {
    if (!ask) return
    let alive = true
    loadHydrantEdge().then((set) => { if (alive) setArea(set) }, () => {}) // refused: no line
    return () => { alive = false }
  }, [ask, online])
  return fits ? area : null
}
