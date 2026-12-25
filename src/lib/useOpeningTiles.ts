import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Map as MlMap, StyleSpecification } from 'maplibre-gl'
import { TILES_AT_ONCE, TILES_FADE, type TileFade } from './baseRasters'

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
 *  the workspace mounts. A raster that is no longer the one on screen goes before its first tile is
 *  asked for; MapLayers' `<Source>` then adds the right one, as on every other map. */
export function useBornStyle(map: MlMap | undefined, born: StyleSpecification | undefined, now: () => StyleSpecification) {
  const latest = useRef(now)
  useLayoutEffect(() => { latest.current = now })
  useLayoutEffect(() => {
    if (!map || !born?.layers.length) return
    const check = () => {
      if (JSON.stringify(latest.current()) === JSON.stringify(born)) return
      for (const l of born.layers) if (map.getLayer(l.id)) map.removeLayer(l.id)
      for (const id of Object.keys(born.sources)) if (map.getSource(id)) map.removeSource(id)
    }
    if (map.getStyle()) { check(); return }
    map.once('style.load', check)
    return () => { map.off('style.load', check) }
  }, [map, born])
}
