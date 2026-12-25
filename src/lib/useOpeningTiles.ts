import { useLayoutEffect, useRef } from 'react'
import type { Map as MlMap, StyleSpecification } from 'maplibre-gl'
import type { BaseRaster } from './baseRasters'

// The base map's tiles while the opening cover hides the Karte (components/MapLayers).

/** Between the style a map was born with (./baseRasters · firstMapStyle) and its loading, the
 *  theme, the base or the link can move – the daylight at the Einsatzort flips the theme right after
 *  the workspace mounts. The raster is then painted, or hidden before it asks for a tile, as
 *  MapLayers draws it by now (`rasters`). ⚠️ Never taken out: `<Layer>` would add it again on top of the
 *  overlays, and an opaque base would lie over them. ⚠️ Said again with every change of the look: a
 *  `<Layer>` that finds its layer in the map takes it as it is, so a change between the style's
 *  loading and that first render of the layers would reach the map from nowhere else. */
export function useBornStyle(map: MlMap | undefined, born: StyleSpecification | undefined, rasters: readonly BaseRaster[]) {
  const latest = useRef(rasters)
  useLayoutEffect(() => { latest.current = rasters })
  const look = JSON.stringify(rasters.map(({ id, shown, paint }) => [id, shown, paint]))
  useLayoutEffect(() => {
    if (!map || !born?.layers.length) return
    const check = () => {
      for (const { id, paint } of born.layers) {
        const now = latest.current.find((r) => `l-${r.id}` === id)
        map.setLayoutProperty(id, 'visibility', now?.shown ? 'visible' : 'none')
        // what it was born with and is not painted with any more goes back to MapLibre's own value
        const keys = Object.keys({ ...paint, ...now?.paint }) as (keyof BaseRaster['paint'])[]
        for (const key of keys) map.setPaintProperty(id, key, now?.paint[key])
      }
    }
    if (map.getStyle()) { check(); return }
    map.once('style.load', check)
    return () => { map.off('style.load', check) }
  }, [map, born, look])
}
