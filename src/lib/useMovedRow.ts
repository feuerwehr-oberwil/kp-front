import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

const MOVED_MS = 4000

/**
 * The row that has just moved to another group of a grouped list: by a tap here, an undo or another
 * device. `moved` is its id for 4 s, for the ring and the group's heading; several at once name none.
 *
 * `states` holds the group of EVERY row, also of those a search hides, so that a row which a filter
 * shows again has not «moved». `on` is false while the list is not grouped; the states are followed
 * all the same.
 *
 * The move mounts the row anew, which drops its focus. Call `keepFocus(id)` in the tap's handler:
 * a row that had the focus gets it back in the new place, without scrolling;
 * `null` when the tap sends the focus elsewhere. The list's element
 * carries `listRef` and each row `data-person`.
 */
export function useMovedRow(states: ReadonlyMap<string, string>, shown: readonly { id: string }[], on: boolean, listRef: RefObject<HTMLElement | null>) {
  const last = useRef<ReadonlyMap<string, string> | null>(null)
  const refocus = useRef<string | null>(null)
  const [moved, setMoved] = useState<{ id: string } | null>(null)

  useLayoutEffect(() => {
    const before = last.current
    last.current = states
    if (!on || !before) return
    const changed = shown.filter(({ id }) => before.has(id) && before.get(id) !== states.get(id))
    if (!changed.length) return
    setMoved(changed.length === 1 ? { id: changed[0].id } : null)
    const back = refocus.current
    if (!changed.some(({ id }) => id === back)) return
    refocus.current = null
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-person]') ?? [])].find((el) => el.dataset.person === back)
    row?.querySelector('button')?.focus({ preventScroll: true })
  }, [on, states, shown, listRef])

  useEffect(() => {
    if (!moved) return
    const t = setTimeout(() => setMoved(null), MOVED_MS)
    return () => clearTimeout(t)
  }, [moved])

  const keepFocus = (id: string | null) => {
    refocus.current = on && listRef.current?.contains(document.activeElement) ? id : null
  }
  return { moved: on ? moved?.id ?? null : null, keepFocus }
}
