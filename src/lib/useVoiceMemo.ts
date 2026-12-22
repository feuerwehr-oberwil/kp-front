import { useEffect, useRef, useState } from 'react'
import { recordMic, type MicTake } from './micTake'
import { useLatest } from './useLatest'

// Voice-memo recording lifecycle, extracted from App's god component, over the shared recorder
// (lib/micTake). The caller persists the finished clip (journal row, upload, audit emit) via
// `onClip`.

export interface VoiceMemo {
  recording: boolean
  recStartedAt: number | null
  /** hold-to-start (latches); no-op if already recording */
  start: () => Promise<void>
  /** tap-to-stop; if the mic grant is still pending, stops as soon as it arrives */
  stop: () => void
}

/**
 * `onClip` fires once a recording finishes, with its object-URL + duration. It is read
 * through a ref so the latest closure is always used (no stale captures), while still
 * letting the caller snapshot any start-time context it needs before calling `start()`.
 */
export function useVoiceMemo(onClip: (clip: { url: string; secs: number }) => void): VoiceMemo {
  const take = useRef<MicTake | null>(null)
  const asking = useRef(false)
  const alive = useRef(true)
  const stopWhenReady = useRef(false)
  const [recStartedAt, setRecStartedAt] = useState<number | null>(null)
  const onClipRef = useLatest(onClip) // keep the latest callback (no stale capture)

  // Drop any in-progress memo + release the mic when the component unmounts (e.g. an
  // incident switch), so the microphone never stays hot in the background – nor starts to, when
  // the permission prompt is answered only afterwards (lib/micTake).
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; take.current?.drop() }
  }, [])

  const start = async () => {
    if (asking.current || take.current) return
    asking.current = true
    stopWhenReady.current = false
    const t = await recordMic(() => alive.current)
    asking.current = false
    if (!t) return
    take.current = t
    setRecStartedAt(t.startedAt)
    void t.ended.then((clip) => {
      take.current = null
      setRecStartedAt(null)
      if (clip) onClipRef.current(clip)
    })
    if (stopWhenReady.current) t.stop() // stop tapped before the mic was granted
  }
  const stop = () => { if (take.current) take.current.stop(); else stopWhenReady.current = true }
  return { recording: recStartedAt != null, recStartedAt, start, stop }
}
