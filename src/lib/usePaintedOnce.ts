import { startTransition, useEffect, useState } from 'react'
import { afterPaint } from './idle'

/**
 * False on a mount's first render, true once that frame has painted (lib/idle · afterPaint), set
 * as a transition so a tap in between wins. For a surface that draws its first screen at once and
 * the rest right after (components/Palette: ~150 symbol cells under the fold).
 */
export function usePaintedOnce(): boolean {
  const [painted, setPainted] = useState(false)
  useEffect(() => afterPaint(() => startTransition(() => setPainted(true))), [])
  return painted
}
