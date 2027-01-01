import { useSyncExternalStore } from 'react'
import type { LiveValue } from './liveValue'
import type { MapCamera } from '../types'

/** The Karte's bearing FRAME BY FRAME, for the few read-outs that must turn with the map while a
 *  finger is still twisting it (the wind arrow, 24.09.2026: «only live-rotate the wind direction
 *  on map rotation» – it used to settle on release, so the arrow pointed the wrong way for the
 *  whole gesture; the compass needle, 03.10.2026: «live-update the compass while rotating
 *  similar to the wind direction» – MapViewsMenu · CompassGlyph).
 *
 *  ⚠️ A module store and not App state on purpose: MapView deliberately does NOT hand every
 *  rotate frame up (`onView` fires on move END), because that re-rendered all of
 *  IncidentWorkspace per frame. A subscriber here re-renders only itself.
 *  …and not MapView state either (KP phone, 29.11.2026): a rotate frame rendered all of MapView and
 *  every marker. Its bearing settles on moveend like the zoom; what must turn WITH the finger – a
 *  ground-pinned glyph (components/EntityMarker), a hose's Teilstück fork, a line's letters, a
 *  screen-placed read-out (MapView's twist leaves) – reads this in its own leaf.
 *
 *  `null` while no Karte is mounted – a reader then falls back to the bearing it was given. */
let bearing: number | null = null
const listeners = new Set<() => void>()

export function setLiveBearing(next: number | null): void {
  if (next === bearing) return
  bearing = next
  listeners.forEach((l) => l())
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

const read = () => bearing

/** The live Karte bearing, or `fallback` while no Karte is mounted. */
export function useLiveBearing(fallback: number): number {
  return useSyncExternalStore(subscribe, read, read) ?? fallback
}

const readNone = () => null

/** `useLiveBearing` for a reader that turns with the map only sometimes (a marker whose glyph is
 *  ground-pinned – components/EntityMarker): while `on` is false it stays at `fallback` and a
 *  rotate frame does not render it at all. */
export function useLiveBearingIf(on: boolean, fallback: number): number {
  return useSyncExternalStore(subscribe, on ? read : readNone, on ? read : readNone) ?? fallback
}

/** The bearing a read-out BESIDE the map turns by (the wind arrow – TopBar · WeatherBadge, the
 *  compass – MapViewsMenu · CompassGlyph): the live one while a Karte is mounted, else the host's
 *  last settled one. `camera` keeps it after the Karte unmounts (an error boundary takes the map,
 *  the top bar stays – the arrow pointed north-up there, review of #902). Only a rotation renders
 *  the reader: a pan's move end leaves the bearing as it was. */
export function useMapBearing(camera: LiveValue<MapCamera>): number {
  const settled = useSyncExternalStore(camera.subscribe, () => camera.get().bearing, () => camera.get().bearing)
  return useLiveBearing(settled)
}

/** Is the map turned away from north? «Nach Norden» and the Karte home's compass only
 *  stand then: on a north-up map they do nothing. Half a degree, not zero: a
 *  keyboard turn back or a flyTo lands near 0, not exactly on it. */
export const isTurned = (bearing: number) => Math.abs(((bearing + 540) % 360) - 180) >= 0.5
