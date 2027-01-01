import { useEffect, useState } from 'react'
import type { LayerDef } from '../types'
import { isNativeApp } from './nativePlatform'

/** What this phone holds of the deployment's layers (lib/native/heldLayers), read each time `open` turns true.
 *  Empty in a browser and until the store has answered. */
export function useHeldLayers(open: boolean, layers: readonly LayerDef[]): ReadonlyMap<string, 'held' | 'missing'> {
  const [held, setHeld] = useState<ReadonlyMap<string, 'held' | 'missing'>>(() => new Map())
  // by value: a layer that is switched on or off is a new list, and asks nothing again
  const files = JSON.stringify(layers.map(({ id, geojson }) => [id, geojson ?? null]))
  useEffect(() => {
    if (!open || !isNativeApp()) return
    let alive = true
    void import('./native/heldLayers')
      .then((m) => m.heldLayers(JSON.parse(files) as [string, string | null][]))
      .then((next) => { if (alive) setHeld(next) }, () => {})
    return () => { alive = false }
  }, [open, files])
  return held
}
