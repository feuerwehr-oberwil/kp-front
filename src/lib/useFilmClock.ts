import { useEffect, useEffectEvent } from 'react'

/** how often the film reports: the Wiedergabe's own frame cadence */
const FRAME_MS = 250

/**
 * Runs a film from the fraction `from` to 1, in `ms` for the whole 0…1, and calls `frame` with where
 * it stands. `run` null = stopped; another number starts it again from the `from` of that render.
 * It runs on elapsed time: a slow device shows fewer frames and ends on the same second.
 */
export function useFilmClock(run: number | null, ms: number, from: number, frame: (f: number) => void) {
  const begin = useEffectEvent(() => from)
  const show = useEffectEvent(frame)
  useEffect(() => {
    if (run === null) return
    const start = begin()
    const t0 = performance.now()
    const id = window.setInterval(() => {
      const f = Math.min(1, start + (performance.now() - t0) / ms)
      if (f >= 1) window.clearInterval(id)
      show(f)
    }, FRAME_MS)
    return () => window.clearInterval(id)
  }, [run, ms])
}
