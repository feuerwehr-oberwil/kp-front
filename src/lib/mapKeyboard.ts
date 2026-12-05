import { useEffect } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { isTypingTarget } from './hotkeys'

/** Keep MapLibre's own KeyboardHandler off while a text field owns focus — the map must not
 *  zoom/pan on a «+», «-» or an arrow that is being TYPED (components/MapView explains why a
 *  listener on the field cannot do it). Idempotent, so it is safe to call from a focus event and
 *  from every render. */
export function syncMapKeyboard(map: MlMap | null | undefined): void {
  if (!map?.keyboard) return
  if (isTypingTarget(document.activeElement)) map.keyboard.disable()
  else map.keyboard.enable()
}

/**
 * `syncMapKeyboard` after every commit of the host – the backstop for a focused field that is
 * simply REMOVED, which fires no focusout in Chrome (the Rapport's guest-name input, a closing
 * sheet): every such removal is a commit, so this reopens the map's keys.
 *
 * Usage: components/MapView (its own renders) and workspace/MapStage · FreezableMapView (every
 * workspace commit – the map itself no longer renders for each of them).
 */
export function useMapKeyboardBackstop(map: () => MlMap | null | undefined): void {
  useEffect(() => { syncMapKeyboard(map()) })
}
