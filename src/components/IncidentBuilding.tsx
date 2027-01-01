import { Layer, Source, useMap } from 'react-map-gl/maplibre'
import type { LngLat } from '../types'
import { useIncidentBuilding } from '../lib/incidentBuilding'

/**
 * The Einsatz building on the night Karte: a light outline and a slightly lighter roof, so the eye
 * finds it among dark roofs. Under the base's names and below every symbol and drawing.
 */
export function IncidentBuilding({ at, source, below, opacity }: {
  at: LngLat
  /** the base's vector source with the buildings */
  source: string
  /** the base's first name layer: the building lies under it */
  below: string | undefined
  opacity: number
}) {
  const map = useMap().current?.getMap()
  const rings = useIncidentBuilding(map, source, at)
  if (!rings || !below || !map?.getLayer(below)) return null
  return (
    <Source id="s-base-einsatz" type="geojson" data={{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: rings } }}>
      <Layer id="l-base-einsatz-fill" type="fill" beforeId={below} paint={{ 'fill-color': '#333c44', 'fill-opacity': opacity }} />
      <Layer id="l-base-einsatz-line" type="line" beforeId={below} layout={{ 'line-join': 'round' }}
        paint={{ 'line-color': '#828c96', 'line-opacity': opacity, 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 1.2, 18, 2.4] }} />
    </Source>
  )
}
