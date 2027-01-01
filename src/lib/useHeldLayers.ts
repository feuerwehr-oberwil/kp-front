import { useEffect, useState } from 'react'
import type { LayerDef } from '../types'
import { useLayerData } from './layerData'
import { isNativeApp } from './nativePlatform'
import { visibleInterval } from './visibleInterval'

type Held = ReadonlyMap<string, 'held' | 'missing'>
/** The downloads behind the panel (worker cache, map tiles) tell nobody when one file is done. */
const LOOK_AGAIN_MS = 3_000

/** What this phone holds of the deployment's layers (lib/native/heldLayers), kept current while `open`: looked up
 *  every LOOK_AGAIN_MS and at once when a layer's own load ends. Empty in a browser and until the store has answered. */
export function useHeldLayers(open: boolean, layers: readonly LayerDef[]): Held {
  const [held, setHeld] = useState<Held>(() => new Map())
  const loads = useLayerData()
  // by value: a progress step or a toggle is a new list, and asks nothing again
  const files = JSON.stringify(layers.map(({ id, geojson }) => [id, geojson ?? null]))
  const ended = layers.filter(({ id }) => { const load = loads.get(id); return load && load.state !== 'loading' }).map(({ id }) => id).join()
  useEffect(() => {
    if (!open || !isNativeApp()) return
    let alive = true
    const look = () => void import('./native/heldLayers')
      .then((m) => m.heldLayers(JSON.parse(files) as [string, string | null][]))
      .then((next) => { if (alive) setHeld((was) => JSON.stringify([...was].sort()) === JSON.stringify([...next].sort()) ? was : next) }, () => {})
    const stop = visibleInterval(look, LOOK_AGAIN_MS)
    return () => { alive = false; stop() }
  }, [open, files, ended])
  return held
}
