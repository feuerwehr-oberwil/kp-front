import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { glideRow } from './rowGlide'

/**
 * The rows of a list that unfold in place: which stand open, and the one movement each change makes
 * (lib/rowGlide). Every row, closed or open, carries `data-row={id}` on its element.
 *
 * `point` is «show THIS one» from elsewhere, once per nonce: an open row goes to the top; a closed
 * one stays closed. `placeOf` names the section a row stands in: when the last opened row changes
 * it, the list follows it there. `inset` = px that something sticky covers at the port's top.
 */
export function useOpenRows({ enabled, port, list, point, placeOf, inset }: {
  enabled: boolean
  port: RefObject<HTMLElement | null>; list: RefObject<HTMLElement | null>
  point?: { id: string; nonce: number } | null
  placeOf: (id: string) => string | undefined
  inset: () => number
}): { openRows: ReadonlySet<string>; setRowOpen: (id: string, open: boolean) => void } {
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set())
  // what stood at the tap, for the movement the next commit makes
  const tapped = useRef<{ id: string; height?: number; scrollTop: number } | null>(null)
  const last = useRef<{ id: string; place?: string } | null>(null)
  const seen = useRef<number | undefined>(undefined)
  const end = useRef<(() => void) | null>(null)

  const rowOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)
  const setRowOpen = (id: string, open: boolean) => {
    if (openRows.has(id) === open) return
    end.current?.()
    tapped.current = { id, height: rowOf(id)?.offsetHeight, scrollTop: port.current?.scrollTop ?? 0 }
    setOpenRows((rows) => { const next = new Set(rows); if (open) next.add(id); else next.delete(id); return next })
  }

  // after EVERY commit: a row changes its section through the data, not through this hook
  useLayoutEffect(() => {
    const tap = tapped.current, was = last.current
    tapped.current = null
    const parked = point && point.nonce !== seen.current && openRows.has(point.id) ? point.id : null
    seen.current = point?.nonce
    if (!enabled || !port.current || !list.current) return
    const moved = was && openRows.has(was.id) && placeOf(was.id) !== was.place ? was.id : null
    const id = parked ?? tap?.id ?? moved
    if (!id) return
    last.current = openRows.has(id) ? { id, place: placeOf(id) } : null
    const row = rowOf(id)
    if (!row) return
    end.current?.()
    end.current = glideRow({
      port: port.current, list: list.current, row, park: id === parked, inset: inset(), foot: 16,
      before: tap?.id === id ? tap : { scrollTop: port.current.scrollTop },
    })
  })

  return { openRows, setRowOpen }
}
