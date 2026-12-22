import { useEffect, useState } from 'react'
import { TAP_GAP_MS } from './tapDragZoom'

/**
 * The index of a point that was JUST added to a path, for one tap gap (TAP_GAP_MS) — else null.
 *
 * Messen (sweep 27.10.2026 #8): a tap places a measuring point exactly under the finger, so the
 * second press of tap-and-drag landed on that point's own handle and dragged it instead of
 * zooming. The surfaces render the fresh handle click-through (`pointer-events: none`) for this
 * window, so the press reaches the map (MapLibre's tap-and-drag) or the Plan's ink (lib/tapDragZoom ·
 * oneFingerZoom); after it, the handle is an ordinary drag/hold target again. Used by MapView
 * (Lage and Karte) and the Plan's measure nodes (usePlanMeasure).
 *
 * Only an APPENDED point counts: the path grew and its last point is a new one. A point inserted
 * through «+», a deleted or dragged one is not new, and nor is a path that comes BACK – `path`
 * names which path is shown (Messen's mode, the Plan's drawing), and a kept measurement shown
 * again after Esc or another sheet would otherwise make its last node untappable for the gap and
 * an immediate tap would lay a duplicate there (UX sweep 29.11.2026 #10).
 */
export function useFreshPoint<P>(points: readonly P[], path: string | null): number | null {
  const last = points[points.length - 1]
  const [seen, setSeen] = useState({ n: points.length, last, path })
  const [fresh, setFresh] = useState<number | null>(null)
  // adjusting state while rendering (React's own pattern for «derive from a changed prop»)
  if (points.length !== seen.n || last !== seen.last || path !== seen.path) {
    setSeen({ n: points.length, last, path })
    setFresh(path === seen.path && points.length > seen.n && last !== seen.last ? points.length - 1 : null)
  }
  useEffect(() => {
    if (fresh == null) return
    const t = setTimeout(() => setFresh(null), TAP_GAP_MS)
    return () => clearTimeout(t)
  }, [fresh, seen])
  return fresh
}
