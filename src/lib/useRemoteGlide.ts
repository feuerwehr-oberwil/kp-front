import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useMap } from 'react-map-gl/maplibre'
import type { Map as MlMap } from 'maplibre-gl'
import type { Entity, LngLat } from '../types'
import { teamDockHost } from './docking'
import { glide } from './reducedMotion'
import { GLIDE_MS, useRemoteChanges } from './remoteChanges'
import type { useHeldMarker } from './useHeldMarker'

/** Is `at` in the picture `map` shows? */
export function inPicture(map: Pick<MlMap, 'project' | 'getContainer'>, at: LngLat): boolean {
  const { x, y } = map.project(at)
  const { clientWidth, clientHeight } = map.getContainer()
  return x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight
}

/**
 * Draws the symbols another device moved: each Marker stands at its old place while somebody writes,
 * then travels to the new one – with reduced movement it is there at once. Only the Marker is
 * seated; the symbol's own coordinate (`entities`) is the new one from the first render, it is where
 * every glide ends, and a hand that takes the Marker ends this at once (lib/useHeldMarker · hold).
 * While a Trupp is in alarm (`still`) every Marker stands at its own place.
 * A move from outside the picture to outside it is not drawn, nor is a docked Trupp's: it stands at
 * its host.
 */
export function useRemoteGlide(markers: Pick<ReturnType<typeof useHeldMarker>, 'seat' | 'seatedAt' | 'unseat'>, entities: readonly Entity[]) {
  const { held, still, items } = useRemoteChanges()
  const map = useMap().current?.getMap()
  /** the changes that wait, travel or arrived, by key, each with what ends it at its own place */
  const ends = useRef(new Map<string, { travels: boolean; end: () => void }>())
  const docked = useEffectEvent((id: string) => entities.some((e) => e.id === id && teamDockHost(e, entities)))
  const arrive = useEffectEvent((id: string, to: LngLat) => {
    const e = entities.find((x) => x.id === id)
    markers.unseat(id, (e && (teamDockHost(e, entities) ?? e).coord) ?? to)
  })
  const seen = useEffectEvent((from: LngLat, to: LngLat) => !map || inPicture(map, from) || inPicture(map, to))
  // before the paint that shows the new coordinate, or the symbol flashes there first
  useLayoutEffect(() => {
    const now = new Set(items.map((i) => i.key))
    for (const [key, { end }] of ends.current) if (!now.has(key)) { end(); ends.current.delete(key) }
    for (const { key, id, from, to } of items) {
      const known = ends.current.get(key)
      if (still) { known?.end(); ends.current.set(key, { travels: true, end: () => {} }); continue }
      if (!from || known?.travels || (known && held) || (!known && docked(id))) continue
      if (!known) markers.seat(id, from)
      if (held) { ends.current.set(key, { travels: false, end: () => arrive(id, to) }); continue }
      if (!seen(from, to)) { arrive(id, to); ends.current.set(key, { travels: true, end: () => {} }); continue }
      const stop = glide(GLIDE_MS, (t) => {
        if (markers.seatedAt(id)) markers.seat(id, [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t])
      }, () => arrive(id, to))
      ends.current.set(key, { travels: true, end: () => { stop(); arrive(id, to) } })
    }
  }, [held, still, items, markers])
  useLayoutEffect(() => {
    const all = ends.current
    return () => { for (const { end } of all.values()) end(); all.clear() }
  }, [])
}
