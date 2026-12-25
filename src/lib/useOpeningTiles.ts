import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Map as MlMap, StyleSpecification } from 'maplibre-gl'
import { TILES_AT_ONCE, TILES_FADE, type BaseRaster, type TileFade } from './baseRasters'

// The base map's tiles while the opening cover hides the Karte (components/MapLayers).

/** After the cover's own fade, so the repaint does not land in it. */
const TILE_FADE_BACK_MS = 1_000

/**
 * The paint that says how a raster tile appears: it fades in (300 ms), but not while the opening
 * cover hides the map. MapLibre reports `idle` only once the last tile's fade is over, and the cover
 * waits for that `idle`: every start stood 300 ms behind a picture that was already whole. The fade
 * is back a moment after the first `idle`, for the pans and zooms that follow.
 */
export function useTileFade(map: MlMap | undefined, underCover: boolean): TileFade {
  const [fade, setFade] = useState<TileFade>(underCover ? TILES_AT_ONCE : {})
  const instant = fade === TILES_AT_ONCE
  useEffect(() => {
    if (!instant || !map) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const settled = () => { timer = setTimeout(() => setFade(TILES_FADE), TILE_FADE_BACK_MS) }
    map.once('idle', settled)
    return () => { map.off('idle', settled); clearTimeout(timer) }
  }, [instant, map])
  return fade
}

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
