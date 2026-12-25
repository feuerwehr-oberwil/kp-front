import { useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { glideRow } from './rowGlide'

/**
 * The rows of a list that unfold in place: which stand open, and every movement the list makes on
 * its own (lib/rowGlide) – one owner, so that no two scrolls pull at it. Every row, closed or open,
 * carries `data-row={id}` on its element; the list's element gets `onClickCapture={touch}`.
 *
 * `point` is «show THIS one» from elsewhere, once per nonce: an open row goes to the top, a closed
 * one to the middle and stays closed. `placeOf` names the section a row stands in: when the open row
 * that was touched last changes it, the list follows it there; a row another device moves does not
 * pull the list along. `inset` = px that something sticky covers at the port's top.
 */
export function useOpenRows({ enabled, port, list, point, placeOf, inset }: {
  enabled: boolean
  port: RefObject<HTMLElement | null>; list: RefObject<HTMLElement | null>
  point?: { id: string; nonce: number } | null
  placeOf: (id: string) => string | number | undefined
  inset: () => number
}): { openRows: ReadonlySet<string>; setRowOpen: (id: string, open: boolean) => void; touch: (e: SyntheticEvent) => void } {
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set())
  // what stood at the tap, for the movement the next commit makes
  const tapped = useRef<{ id: string; height?: number; scrollTop: number } | null>(null)
  const last = useRef<{ id: string; place?: string | number } | null>(null)
  const seen = useRef<number | undefined>(undefined)
  const stop = useRef<(() => void) | null>(null)

  const rowOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)
  const topOf = (id: string) => rowOf(id)?.getBoundingClientRect().top ?? 0
  const setRowOpen = (id: string, open: boolean) => {
    if (openRows.has(id) === open) return
    const el = port.current, height = rowOf(id)?.offsetHeight, top = topOf(id)
    stop.current?.()
    // a glide that was still running let go of its row's height: the tapped one stays where it is
    if (el) el.scrollTop += topOf(id) - top
    tapped.current = { id, height, scrollTop: el?.scrollTop ?? 0 }
    last.current = { id, place: placeOf(id) }
    setOpenRows((rows) => { const next = new Set(rows); if (open) next.add(id); else next.delete(id); return next })
  }
  const touch = (e: SyntheticEvent) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row
    if (id) last.current = { id, place: placeOf(id) }
  }

  // after EVERY commit: a row changes its section through the data, not through this hook
  useLayoutEffect(() => {
    const tap = tapped.current, was = last.current
    tapped.current = null
    if (!enabled || !port.current || !list.current) { seen.current = point?.nonce; stop.current?.(); return }
    // a row that is not in the list yet is shown once it is
    const pointed = point && point.nonce !== seen.current && rowOf(point.id) ? point.id : null
    if (pointed) seen.current = point?.nonce
    const moved = was && openRows.has(was.id) && placeOf(was.id) !== was.place ? was.id : null
    if (moved) last.current = { id: moved, place: placeOf(moved) }
    const id = pointed ?? tap?.id ?? moved
    const row = id && rowOf(id)
    if (!row) return
    stop.current?.()
    stop.current = glideRow({
      port: port.current, list: list.current, row, inset: inset(), foot: 16,
      to: id !== pointed ? undefined : openRows.has(id) ? 'top' : 'middle',
      before: tap?.id === id ? tap : { scrollTop: port.current.scrollTop },
    })
  })

  return { openRows, setRowOpen, touch }
}
