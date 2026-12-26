import { useEffect, useMemo, useState } from 'react'
import { Source, Layer, useMap } from 'react-map-gl/maplibre'
import type { LayerDef, LayerId } from '../types'
import { appConfig } from '../config/appConfig'
import { loadHydrantEdge, type OutlineSet } from '../lib/api/stationReference'
import { shownBase } from '../lib/baseRasters'
import { isHydrantLayer } from '../lib/karte/places'
import { useLayerData } from '../lib/layerData'
import { themeToken } from '../lib/themeToken'
import { useNightTheme } from '../lib/useNightTheme'
import { useNetworkLink } from '../lib/useOnline'

/**
 * The thin line where the station's hydrant data ends (backend app/hydrant_edge), with its name along
 * it: beyond it «no hydrant» is «no data». There while a Hydranten Ebene is drawn, under its symbols;
 * asked the first time one is, and drawn from the device's copy offline. MapView mounts it on both
 * maps (`hydrantEdge`), never in an incident link's session, which may not read the station.
 */
export function HydrantEdge({ layers, isVisible }: { layers: readonly LayerDef[]; isVisible: (id: LayerId) => boolean }) {
  const map = useMap().current?.getMap()
  const loads = useLayerData()
  const online = useNetworkLink()
  const night = useNightTheme()
  const drawn = layers.find((l) => isHydrantLayer(l) && isVisible(l.id) && (l.opacity ?? 100) > 0 && loads.get(l.id)?.state === 'ready')
  const [area, setArea] = useState<OutlineSet | null>(null)
  const wanted = !!drawn && !area
  useEffect(() => {
    if (!wanted) return
    let alive = true
    loadHydrantEdge().then((set) => { if (alive) setArea(set) }, () => {}) // refused: no line, as before
    return () => { alive = false }
  }, [wanted])
  const line = useMemo(() => area && {
    type: 'Feature' as const, properties: {}, geometry: { type: 'MultiLineString' as const, coordinates: area.geometry.coordinates.flat() },
  }, [area])
  if (!drawn || !line) return null

  const photo = shownBase(layers, { isVisible, online })?.icon === 'sat'
  const ink = photo ? '#ffffff' : themeToken('--ink-dim', '#424d5e')
  const below = map?.getLayer(`l-${drawn.id}`) ? `l-${drawn.id}` : undefined
  return (
    <Source id="s-hydrant-edge" type="geojson" data={line}>
      <Layer id="l-hydrant-edge" type="line" beforeId={below} layout={{ 'line-join': 'round' }}
        paint={{ 'line-color': ink, 'line-width': photo ? 2 : 1.4, 'line-opacity': photo || night ? 0.9 : 0.65 }} />
      <Layer id="l-hydrant-edge-name" type="symbol" beforeId={below} minzoom={13.5}
        layout={{
          'symbol-placement': 'line', 'symbol-spacing': 420, 'text-field': appConfig.copy.karte.hydrantEdge,
          'text-font': ['NotoSans-Regular'], 'text-size': 11.5, 'text-offset': [0, 0.95], 'text-max-angle': 30,
        }}
        paint={{ 'text-color': ink, 'text-halo-color': photo || night ? '#000000' : '#ffffff', 'text-halo-width': 1.4 }} />
    </Source>
  )
}
