import { useEffect, useState } from 'react'
import type { LngLat } from '../types'
import { cellOf, loadCell, ringsAround, useHouses } from './karte/outlines'
import { ringAt } from './karte/places'

/** The intake flag uses the Karte's building-tap rule. Only its resting cell needs OSM outlines. */
export function usePickedBuilding(at: LngLat | null): LngLat[] | null {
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
  if (!at) return null
  const osm = cell && cell.key === key ? cell.rings : undefined
  return ringAt(ringsAround(houses, osm, at), at)
}
