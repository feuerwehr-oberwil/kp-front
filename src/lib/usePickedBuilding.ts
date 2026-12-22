import { useEffect, useState } from 'react'
import type { LngLat } from '../types'
import { buildingAt, cellOf, loadCell, useHouses, type Outlines } from './karte/outlines'

/** The building under the intake flag (the Karte's building-tap rule) and the outlines it was found
 *  in, which say whose an address point is (mapPickAddress · addressOn). Only the resting cell needs
 *  OSM outlines. */
export function usePickedBuilding(at: LngLat | null): { building: LngLat[] | null; outlines: Outlines } {
  const houses = useHouses()
  const key = at ? cellOf(at) : null
  const [cell, setCell] = useState<{ key: string; rings: LngLat[][] } | null>(null)
  useEffect(() => {
    if (!key) return
    let current = true
    void loadCell(key).then((rings) => {
      if (current) setCell({ key, rings })
    }).catch(() => {})
    return () => { current = false }
  }, [key])
  const outlines = { houses, osm: cell && cell.key === key ? cell.rings : undefined }
  return { building: at && buildingAt(outlines, at), outlines }
}
