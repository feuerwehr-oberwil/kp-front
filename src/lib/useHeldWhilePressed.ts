import { useEffect, useReducer, useState } from 'react'

/** every pointer that is down anywhere on the page – a drag's own handler may stop the event */
const down = new Set<number>()
/** the holds to look again once no pointer is down */
const waiting = new Set<() => void>()
/** pointer `id` is up, or – without one – all of them are */
function lift(id?: number) {
  if (id == null) down.clear()
  else if (!down.delete(id)) return
  if (!down.size) waiting.forEach((look) => look())
}
let listening = false
function listen() {
  if (listening) return
  listening = true
  // Caught on the way down, as a drag's own handler may stop the event.
  window.addEventListener('pointerdown', (e) => { if (e.isPrimary) down.clear(); down.add(e.pointerId) }, true)
  for (const end of ['pointerup', 'pointercancel'] as const) window.addEventListener(end, (e) => lift(e.pointerId), true)
  // The release can be missed (outside the window, on a removed node): then the next word of the pointer
  // says that no button is down. ⚠️ A lost capture alone is no release – a chip drawn anew on another
  // storey loses it under the finger, with the button still down.
  for (const word of ['lostpointercapture', 'pointermove'] as const) window.addEventListener(word, (e) => { if (!e.buttons) lift(e.pointerId) }, true)
  // another window or app took over: no release comes here (a field's own blur does not bubble)
  window.addEventListener('blur', () => lift())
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
  // a surface that goes takes its gesture along: the next one starts with nothing held
  useEffect(() => { listen(); return () => { down.clear() } }, [])
  useEffect(() => {
    if (!keep) return
    let timer = 0
    // answered after the event, as that release still writes by the held value
    const look = () => { clearTimeout(timer); timer = window.setTimeout(() => { if (!down.size) released() }) }
    waiting.add(look)
    return () => { clearTimeout(timer); waiting.delete(look) }
  }, [keep])
  return keep ? was : next
}
