import { useLayoutEffect, useRef } from 'react'
import type { LayerSpecification, Map as MlMap, StyleSpecification } from 'maplibre-gl'

// The base map's tiles from the map's first moment (components/MapLayers).

/** One layer of a base as MapLayers draws it by now. */
export interface BaseLayerLook { id: string; shown: boolean; paint: LayerSpecification['paint'] }

/** Between the style a map was born with (./baseRasters · firstMapStyle) and its loading, the
 *  theme, the base or the link can move – the daylight at the Einsatzort flips the theme right after
 *  the workspace mounts. The base is then painted, or hidden before it asks for a tile, as
 *  MapLayers draws it by now (`looks`). ⚠️ Never taken out: `<Layer>` would add it again on top of the
 *  overlays, and an opaque base would lie over them. ⚠️ Said again with every change of the look: a
 *  `<Layer>` that finds its layer in the map takes it as it is, so a change between the style's
 *  loading and that first render of the layers would reach the map from nowhere else. */
export function useBornStyle(map: MlMap | undefined, born: StyleSpecification | undefined, looks: readonly BaseLayerLook[]) {
  const latest = useRef(looks)
  useLayoutEffect(() => { latest.current = looks })
  const look = JSON.stringify(looks)
  useLayoutEffect(() => {
    if (!map || !born?.layers.length) return
    const check = () => {
      for (const { id, paint } of born.layers) {
        const now = latest.current.find((l) => l.id === id)
        map.setLayoutProperty(id, 'visibility', now?.shown ? 'visible' : 'none')
        // what it was born with and is not painted with any more goes back to MapLibre's own value
        const keys = Object.keys({ ...paint, ...now?.paint }) as string[]
        for (const key of keys) map.setPaintProperty(id, key as never, (now?.paint as Record<string, unknown> | undefined)?.[key] as never)
      }
    }
    if (map.getStyle()) { check(); return }
    map.once('style.load', check)
    return () => { map.off('style.load', check) }
  }, [map, born, look])
}
