import { useLayoutEffect, useReducer, useRef } from 'react'

/**
 * A counter that steps once after a commit in which `read()` answers something new – for a memo'd
 * child that has to see a change no prop carries. Read after EVERY commit of the host (before the
 * paint) while `enabled`, so `read` must be cheap; the first read is the baseline and steps nothing,
 * and a read after a disabled spell compares with the last one before it.
 *
 * Usage: workspace/MapStage · FreezableMapView – the floating chrome's boxes (components/useLabelPass
 * · chromeKey), which the Karte's label pass walls its labels off from: the chrome moves with the
 * workspace (a rail, the share chips), and the Karte no longer renders with every workspace commit.
 */
export function useChangeTick(read: () => string, enabled: boolean): number {
  const [tick, step] = useReducer((n: number) => n + 1, 0)
  const last = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!enabled) return
    const now = read()
    if (last.current !== null && now !== last.current) step()
    last.current = now
  })
  return tick
}
