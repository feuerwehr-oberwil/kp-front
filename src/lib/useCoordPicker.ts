import { useEffect, useState } from 'react'
import type { LngLat, MapCamera } from '../types'
import { useLiveValue, type LiveValue } from './liveValue'

// Coordinate picker, extracted from App's god component. Ephemeral state (never saved):
// a one-shot crosshair that reads out LV95/WGS84 for a point on the map.

export type CoordMode = 'off' | 'aim' | 'set'

export interface CoordPicker {
  mode: CoordMode
  setMode: (m: CoordMode) => void
  aim: LngLat | null
  setAim: (c: LngLat | null) => void
  picked: LngLat | null
  setPicked: (c: LngLat | null) => void
  /** the toolbar button: off→aim, aim→off (cancel), set→off (done). A locked point is never
   *  cycled back into aiming — that re-armed the crosshair behind the operator's back and
   *  swallowed the next map tap (02.09.); a new point is the button pressed twice. */
  cycle: () => void
}

/**
 * One-shot coordinate crosshair: `off` (hidden) → `aim` (follows cursor) → `set` (locked
 * on click) → `off` again. Every exit — the toolbar button, the readout's ✕, Escape — is
 * `setMode('off')`; nothing leads from `set` back into `aim`. When the create-incident form
 * requests a location, `createPickActive` drops straight into aim. What the read-out shows is
 * `useCoordReadout`, in the read-out's own leaf.
 */
export function useCoordPicker(createPickActive: boolean): CoordPicker {
  const [mode, setMode] = useState<CoordMode>('off')
  const [aim, setAim] = useState<LngLat | null>(null)
  const [picked, setPicked] = useState<LngLat | null>(null)

  // when the create form requests a map location, drop into the aim tool; the caller's
  // onPick reports the coordinate back up and the form reopens with it
  useEffect(() => {
    if (createPickActive) { setMode('aim'); setAim(null); setPicked(null) }
  }, [createPickActive])

  const cycle = () => {
    setAim(null); setPicked(null)
    setMode((m) => (m === 'off' ? 'aim' : 'off'))
  }
  return { mode, setMode, aim, setAim, picked, setPicked, cycle }
}

/** The point the read-out shows: the locked pick (set), the crosshair – or, before the cursor has
 *  moved, the map centre (aim) – or nothing (off). ⚠️ Call it in the read-out's leaf
 *  (workspace/MapControls · CoordReadout): the centre is `camera`, a store that moves on every pan
 *  end, so the host of the picker never renders for it. */
export function useCoordReadout(coord: CoordPicker, camera: LiveValue<MapCamera>): LngLat | null {
  const center = useLiveValue(camera).center
  return coord.mode === 'set' ? coord.picked : coord.mode === 'aim' ? (coord.aim ?? center) : null
}
