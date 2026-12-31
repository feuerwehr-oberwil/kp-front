import { useEffect, useLayoutEffect, useRef } from 'react'
import { useMap } from 'react-map-gl/maplibre'
import type { Map as MlMap } from 'maplibre-gl'

/** MapView's sources that hold the Lage's own drawings; a source is drawn from the worker's answer, not
 *  from the commit that adds it. */
const DRAWING_SOURCES = ['s-draw', 's-draw-join', 's-draw-arrow']

/**
 * The first moments of the map around it (a hook for a child of `<Map>`, like useMapOffScreen):
 *
 * - `onStyled` – its style stands and it can be projected and drawn on, no tile has come yet.
 * - `onDrawn` – it is framed and its drawings are in, tiles or not: the Lage can be read. Told only
 *   once `stands`, i.e. the map can be projected.
 * - `onWhole` – its first COMPLETE frame: every source of the first React pass is in, and every tile
 *   of the view has loaded or failed (MapLibre's `idle`).
 *
 * ⚠️ `onWhole` counts an `idle` only after a commit that follows `load`. A `<Source>` adds itself
 * in a render AFTER the style has loaded, so with a quick base (tiles from the device) the map can
 * be `loaded` and `idle` while the drawings are still on their way – the opening cover would lift
 * off a Karte without its Lage.
 * ⚠️ `loaded` comes from the `onLoad` of `<Map>`, never from a listener in here: the children mount a
 * render after the map exists, and a map with nothing to fetch can have fired its one `load` by then.
 */
export function useMapOpening({ onStyled, stands, onDrawn, loaded, onWhole }: {
  onStyled?: (map: MlMap) => void
  stands: boolean
  onDrawn: () => void
  loaded: boolean
  onWhole: () => void
}) {
  const map = useMap().current?.getMap()
  const told = useRef({ onStyled, onDrawn, onWhole })
  useLayoutEffect(() => { told.current = { onStyled, onDrawn, onWhole } })
  useLayoutEffect(() => {
    if (!map) return
    const styled = () => told.current.onStyled?.(map)
    if (map.getStyle()) { styled(); return }
    map.once('style.load', styled)
    return () => { map.off('style.load', styled) }
  }, [map])
  useEffect(() => {
    if (!map || !stands) return
    const look = () => {
      if (!DRAWING_SOURCES.every((id) => map.getSource(id) && map.isSourceLoaded(id))) return
      map.off('render', look)
      told.current.onDrawn()
    }
    // after the timers of this commit (MapView's fit), so the frame it reads is the framed one
    const timer = setTimeout(() => { try { map.on('render', look); map.triggerRepaint() } catch { /* map gone */ } }, 0)
    return () => { clearTimeout(timer); map.off('render', look) }
  }, [map, stands])
  useEffect(() => {
    if (!map || !loaded) return
    const whole = () => told.current.onWhole()
    // after the timers of this commit (MapView's fit); the repaint, because a map already at rest draws no frame
    const timer = setTimeout(() => { try { map.once('idle', whole); map.triggerRepaint() } catch { /* map gone */ } }, 0)
    return () => { clearTimeout(timer); map.off('idle', whole) }
  }, [map, loaded])
}
