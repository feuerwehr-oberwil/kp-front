import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { useMap } from 'react-map-gl/maplibre'
import type { Map as MlMap } from 'maplibre-gl'
import type { Drawing, Entity, LngLat } from '../types'
import { linesOnObjects } from './lineAttachments'
import { glide } from './reducedMotion'
import { GLIDE_MS, samePlace, useRemoteChanges } from './remoteChanges'
import type { useHeldMarker } from './useHeldMarker'

/** Is `at` in the picture `map` shows? */
export function inPicture(map: Pick<MlMap, 'project' | 'getContainer'>, at: LngLat): boolean {
  const { x, y } = map.project(at)
  const { clientWidth, clientHeight } = map.getContainer()
  return x >= 0 && y >= 0 && x <= clientWidth && y <= clientHeight
}

const NO_LINES: readonly Drawing[] = []

/** Is `id` a Trupp, or a symbol a Trupp is docked to? */
export const holdsTrupp = (entities: readonly Entity[], id: string) =>
  entities.some((e) => e.kind === 'team' && (e.id === id || e.dockedTo === id))

/**
 * Draws the symbols another device moved: each Marker stands at its old place while somebody writes,
 * then travels to the new one – with reduced movement it is there at once. Only the Marker is
 * seated; the symbol's own coordinate (`entities`) is the new one from the first render, it is where
 * every glide ends, and a hand that takes the Marker ends this at once (lib/useHeldMarker · hold).
 * ⚠️ A Trupp never waits and never glides, and neither does a symbol a Trupp is docked to: nobody may
 * look for a Trupp at an old place. A symbol with a docked Leitung (`lines`) is the same: the Leitung
 * is drawn to its merged place, and the two stay together.
 * A move from outside the picture to outside it is not drawn.
 */
export function useRemoteGlide(markers: Pick<ReturnType<typeof useHeldMarker>, 'seat' | 'seatedAt' | 'unseat'>, entities: readonly Entity[], lines: readonly Drawing[] = NO_LINES) {
  const { held, items } = useRemoteChanges()
  const map = useMap().current?.getMap()
  /** the changes that wait, travel or arrived, by key, each with what ends it at its own place */
  const ends = useRef(new Map<string, { travels: boolean; end: () => void }>())
  const arrive = useEffectEvent((id: string, to: LngLat) => markers.unseat(id, entities.find((e) => e.id === id)?.coord ?? to))
  const seen = useEffectEvent((from: LngLat, to: LngLat) => !map || inPicture(map, from) || inPicture(map, to))
  // before the paint that shows the new coordinate, or the symbol flashes there first
  useLayoutEffect(() => {
    const now = new Set(items.map((i) => i.key))
    // …or it was moved on here meanwhile (a group, a Form by its handles): that hand decides
    const atOnce = (id: string, to: LngLat) => holdsTrupp(entities, id) || linesOnObjects(lines, [id]).length > 0
      || entities.some((e) => e.id === id && e.coord && !samePlace(e.coord, to))
    for (const [key, { end }] of ends.current) if (!now.has(key)) { end(); ends.current.delete(key) }
    for (const { key, id, from, to } of items) {
      const known = ends.current.get(key)
      if (atOnce(id, to)) { known?.end(); ends.current.set(key, { travels: true, end: () => {} }); continue }
      if (!from || known?.travels || (known && held)) continue
      if (!known) markers.seat(id, from)
      if (held) { ends.current.set(key, { travels: false, end: () => arrive(id, to) }); continue }
      if (!seen(from, to)) { arrive(id, to); ends.current.set(key, { travels: true, end: () => {} }); continue }
      const stop = glide(GLIDE_MS, (t) => {
        if (markers.seatedAt(id)) markers.seat(id, [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t])
      }, () => arrive(id, to))
      ends.current.set(key, { travels: true, end: () => { stop(); arrive(id, to) } })
    }
  }, [held, items, entities, lines, markers])
  useLayoutEffect(() => {
    const all = ends.current
    return () => { for (const { end } of all.values()) end(); all.clear() }
  }, [])
}
