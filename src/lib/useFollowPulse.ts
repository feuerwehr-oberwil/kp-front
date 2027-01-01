// The followed Leitung's one pulse on the Karte (components/FollowLineLayer): a short light runs the
// line once, from its first point to its last. Painted straight onto the layer, so no frame renders.
// A Plan runs the same pulse in CSS (09-whiteboard · .wb-follow-pulse).
import { useEffect, type RefObject } from 'react'
import type { ExpressionSpecification, Map as MapLibreMap } from 'maplibre-gl'
import { appConfig } from '../config/appConfig'

const CLEAR = 'rgba(0,0,0,0)'
/** the pulse's length, as a share of the line */
const TAIL = 0.12
/** the line's gradient with the pulse's front at `p` (0…1 along the line; past 1 it has run off) */
const pulseAt = (p: number): ExpressionSpecification => ['step', ['line-progress'], CLEAR, p - TAIL, appConfig.drawing.follow.pulse, p, CLEAR]
/** the gradient before the run – one constant, so a render never repaints it */
export const NO_PULSE = pulseAt(0)

/** Run the pulse on the line layer `layerId` once per mount; not at all under reduced motion. */
export function useFollowPulse(map: RefObject<MapLibreMap | null>, layerId: string) {
  useEffect(() => {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    let frame = 0
    const from = performance.now()
    const run = (now: number) => {
      const p = Math.min(1, (now - from) / appConfig.drawing.follow.pulseMs) * (1 + TAIL)
      const m = map.current
      if (m?.getLayer(layerId)) m.setPaintProperty(layerId, 'line-gradient', pulseAt(p))
      if (p < 1 + TAIL) frame = requestAnimationFrame(run)
    }
    frame = requestAnimationFrame(run)
    return () => cancelAnimationFrame(frame)
  }, [map, layerId])
}
