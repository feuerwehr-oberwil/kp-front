// «Üben» player: the clip manifest under `base`, as the player's three states. UebenPlayer calls it
// once; `retry` (the failed state's «Nochmals versuchen») loads it again.

import { useEffect, useEffectEvent, useState } from 'react'
import { loadManifest, startClip, type Clip, type ClipManifest } from './clips'
import { readSeen } from './seen'

export type ManifestLoad = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; manifest: ClipManifest }

/**
 * Loads the manifest again whenever `base` or `start` changes, or on `retry`. Each load that lands
 * calls `onStart` with the clip to open on (clips · startClip, from what this device has seen),
 * together with the ready state. A load overtaken by a newer one, or by unmount, is dropped.
 */
export function useClipManifest(base: string, start: string | undefined, onStart: (first: Clip | undefined) => void) {
  const [load, setLoad] = useState<ManifestLoad>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const started = useEffectEvent(onStart)

  useEffect(() => {
    let live = true
    loadManifest(base).then(
      (manifest) => {
        if (!live) return
        setLoad({ state: 'ready', manifest })
        started(startClip(manifest, readSeen(), start))
      },
      () => { if (live) setLoad({ state: 'failed' }) },
    )
    return () => { live = false }
  }, [base, start, attempt])

  const retry = () => { setLoad({ state: 'loading' }); setAttempt((n) => n + 1) }
  return { load, retry }
}
