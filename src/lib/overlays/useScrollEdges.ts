import { useEffect, useState, type RefObject } from 'react'

/** Which ends of a vertical scroller hide something: ` more-top`, ` more-bottom`, both or ''. Append
 *  it to the scroller's class; its stylesheet fades that end (`.confirm-body` in 08-toasts). The
 *  rails measure theirs, on either axis, in lib/useRail. */
export function useScrollEdges(ref: RefObject<HTMLElement | null>): string {
  const [edges, setEdges] = useState('')
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setEdges(`${el.scrollTop > 1 ? ' more-top' : ''}${el.scrollTop + el.clientHeight < el.scrollHeight - 1 ? ' more-bottom' : ''}`)
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (ro) { ro.observe(el); for (const c of Array.from(el.children)) ro.observe(c) }
    return () => { el.removeEventListener('scroll', update); ro?.disconnect() }
  }, [ref])
  return edges
}
