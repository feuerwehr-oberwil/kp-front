import { useEffect } from 'react'
import { useMap } from 'react-map-gl/maplibre'

/** A map that stays mounted while something covers it leaves the Tab order with everything on it:
 *  the canvas took the focus behind the Checkliste, and the arrow keys then moved the Karte unseen.
 *  The instance stays live – only its container's `inert` changes. For a child of `<Map>`: it mounts
 *  with every new instance, before `load`, and the canvas is a Tab stop from the start. */
export function useMapOffScreen(offScreen: boolean) {
  const map = useMap().current
  useEffect(() => {
    const el = map?.getContainer()
    if (el) el.inert = offScreen
  }, [map, offScreen])
}
