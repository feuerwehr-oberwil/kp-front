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
 * if the commit of that tap takes the focused button away, the row's new button gets the focus,
 * without scrolling. The request ends with that commit, so a later change never moves the focus.
 * The list's element carries `listRef` and each row `data-person`.
 */
export function useMovedRow(states: ReadonlyMap<string, string>, shown: readonly { id: string }[], on: boolean, listRef: RefObject<HTMLElement | null>) {
  const last = useRef<ReadonlyMap<string, string> | null>(null)
  const tapped = useRef<{ id: string; button: Element } | null>(null)
  const [moved, setMoved] = useState<{ id: string } | null>(null)

  useLayoutEffect(() => {
    const before = last.current
    last.current = states
    if (!on || !before) return
    const changed = shown.filter(({ id }) => before.has(id) && before.get(id) !== states.get(id))
    if (!changed.length) return
    setMoved(changed.length === 1 ? { id: changed[0].id } : null)
  }, [on, states, shown])

  // on every commit: the first one after a tap is the tap's own
  useLayoutEffect(() => {
    const tap = tapped.current
    tapped.current = null
    if (!tap || tap.button.isConnected || document.activeElement !== document.body) return
    const row = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-person]') ?? [])].find((el) => el.dataset.person === tap.id)
    row?.querySelector('button')?.focus({ preventScroll: true })
  })

  useEffect(() => {
    if (!moved) return
    const t = setTimeout(() => setMoved(null), MOVED_MS)
    return () => clearTimeout(t)
  }, [moved])

  const keepFocus = (id: string) => {
    const button = document.activeElement
    tapped.current = button?.closest<HTMLElement>('[data-person]')?.dataset.person === id ? { id, button } : null
  }
  return { moved: on ? moved?.id ?? null : null, keepFocus }
}
