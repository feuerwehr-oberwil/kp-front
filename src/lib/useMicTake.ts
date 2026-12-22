import { useCallback, useEffect, useRef, useState } from 'react'
import { recordMic, type MicClip, type MicTake } from './micTake'
import { useLatest } from './useLatest'

/**
 * One recording at a time, for a surface with a start and a stop control (the Verlauf composer).
 *
 * `onClip` gets every finished recording – also one that ended because the surface CLOSED: the
 * recorder hands its data over a moment after the unmount, so the caller decides there whether it
 * is kept. Only `drop` throws a recording away. A microphone prompt still open at the unmount (or
 * at a `drop`) is answered by giving the microphone straight back (lib/micTake).
 */
export function useMicTake(onClip: (clip: MicClip) => void) {
  const [take, setTake] = useState<MicTake | null>(null)
  const [elapsed, setElapsed] = useState(0)
  /** the running take for the functions below, and the open prompt */
  const running = useRef<MicTake | null>(null)
  const asking = useRef<{ wanted: boolean } | null>(null)
  const onClipNow = useLatest(onClip)

  const giveUpAsking = () => {
    if (asking.current) asking.current.wanted = false
    asking.current = null
  }

  /** Resolves with the recording once it runs, null when it does not (refused, or one is under way). */
  const start = useCallback(async (): Promise<MicTake | null> => {
    if (asking.current || running.current) return null
    const ask = { wanted: true }
    asking.current = ask
    const t = await recordMic(() => ask.wanted)
    if (asking.current === ask) asking.current = null
    if (!t) return null
    running.current = t
    setTake(t); setElapsed(0)
    void t.ended.then((clip) => {
      running.current = null
      setTake(null)
      if (clip) onClipNow.current(clip)
    })
    return t
  }, [onClipNow])

  /** End the recording and wait for its clip (`onClip` has had it by then). Null: none ran. */
  const stop = useCallback((): Promise<MicClip | null> => {
    const t = running.current
    if (!t) return Promise.resolve(null)
    t.stop()
    return t.ended
  }, [])

  /** Throw the recording away, or give up on a prompt that is still open. */
  const drop = useCallback(() => { giveUpAsking(); running.current?.drop() }, [])

  useEffect(() => {
    if (!take) return
    const id = setInterval(() => setElapsed(Math.round((Date.now() - take.startedAt) / 1000)), 250)
    return () => clearInterval(id)
  }, [take])
  useEffect(() => () => { giveUpAsking(); running.current?.stop() }, [])

  return { recording: take != null, elapsed, start, stop, drop }
}
