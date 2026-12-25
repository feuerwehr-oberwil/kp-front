import { useEffect, useReducer, useState } from 'react'

/** every pointer that is down anywhere on the page – a drag's own handler may stop the event */
const down = new Set<number>()
let listening = false
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('pointerdown', (e) => { if (e.isPrimary) down.clear(); down.add(e.pointerId) }, true)
  for (const end of ['pointerup', 'pointercancel'] as const) window.addEventListener(end, (e) => { down.delete(e.pointerId) }, true)
}

/**
 * `next`, except that a value `holds` names stays as it was while a finger or a mouse button is down:
 * what a gesture measures by must not change under it. The change comes with the release.
 */
export function useHeldWhilePressed<T>(next: T, holds: (was: T, next: T) => boolean): T {
  const [was, setWas] = useState(next)
  const [, released] = useReducer((n: number) => n + 1, 0)
  const keep = was !== next && down.size > 0 && holds(was, next)
  if (was !== next && !keep) setWas(next)
  useEffect(listen, [])
  useEffect(() => {
    if (!keep) return
    const ends = ['pointerup', 'pointercancel'] as const
    let timer = 0
    // Caught on the way down, as a drag's own handler may stop the event – and answered after it, as
    // that release still writes by the held value.
    const onEnd = () => { clearTimeout(timer); timer = window.setTimeout(() => { if (!down.size) released() }) }
    ends.forEach((end) => window.addEventListener(end, onEnd, true))
    return () => { clearTimeout(timer); ends.forEach((end) => window.removeEventListener(end, onEnd, true)) }
  }, [keep])
  return keep ? was : next
}
