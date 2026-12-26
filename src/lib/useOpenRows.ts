import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { glideRow, holdRow, isGliding, rowInView } from './rowGlide'

/** room under a row that the list scrolled into view (px) */
const FOOT = 16
/** a row that changes its height this soon after a tap in it changes because of the tap (ms) */
const TAP_MS = 500

/**
 * The rows of a list that unfold in place: which stand open, and every movement the list makes on
 * its own (lib/rowGlide) – one owner, so that no two scrolls pull at it. Every row, closed or open,
 * carries `data-row={id}` on its element; the list's element gets `onClickCapture={touch}`.
 *
 * `point` is «show THIS one» from elsewhere, once per nonce: an open row goes to the top, a closed
 * one to the middle and stays closed. `placeOf` names the section a row stands in: when the open row
 * that was touched last changes it, the list follows it there; a row another device moves does not
 * pull the list along.
 *
 * The open row touched or pointed at last stays in view: when it grows (its Verlauf opens), when
 * something above it pushes it down or when the port gets shorter, the list follows – unless the
 * finger had scrolled the row out of view before. `inset` = px that something sticky covers at the port's top.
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
  const inView = useRef(false)
  const tapAt = useRef(-Infinity)

  const rowOf = (id: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)
  const setRowOpen = (id: string, open: boolean) => {
    if (openRows.has(id) === open) return
    const row = rowOf(id), height = row?.offsetHeight
    // a glide that still runs lets go of its row's height: the tapped one stays where it is
    if (port.current && row) holdRow(port.current, row, () => stop.current?.())
    tapped.current = { id, height, scrollTop: port.current?.scrollTop ?? 0 }
    last.current = { id, place: placeOf(id) }
    setOpenRows((rows) => { const next = new Set(rows); if (open) next.add(id); else next.delete(id); return next })
  }
  const touch = (e: SyntheticEvent) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-row]')?.dataset.row
    if (id) { last.current = { id, place: placeOf(id) }; tapAt.current = performance.now() }
  }
  const lastOpen = () => (last.current && openRows.has(last.current.id) ? rowOf(last.current.id) : null)
  const keepInView = () => {
    const row = lastOpen()
    if (!row || !port.current || !list.current || isGliding(port.current)) return
    if (!rowInView(port.current, row, inset()) && (inView.current || performance.now() - tapAt.current < TAP_MS)) {
      stop.current?.()
      stop.current = glideRow({ port: port.current, list: list.current, row, inset: inset(), foot: FOOT, before: { scrollTop: port.current.scrollTop } })
      inView.current = true
    } else inView.current = rowInView(port.current, row, inset())
  }

  // after EVERY commit: a row changes its section through the data, not through this hook
  useLayoutEffect(() => {
    const tap = tapped.current, was = last.current
    tapped.current = null
    if (!enabled) { seen.current = point?.nonce; stop.current?.(); return }
    // a row – or a list – that is not there yet is shown once it is
    if (!port.current || !list.current) return
    const pointed = point && point.nonce !== seen.current && rowOf(point.id) ? point.id : null
    if (pointed) { seen.current = point?.nonce; last.current = { id: pointed, place: placeOf(pointed) } }
    const moved = was && openRows.has(was.id) && placeOf(was.id) !== was.place ? was.id : null
    if (moved) last.current = { id: moved, place: placeOf(moved) }
    const id = pointed ?? tap?.id ?? moved
    const row = id && rowOf(id)
    if (!row) { keepInView(); return }
    stop.current?.()
    stop.current = glideRow({
      port: port.current, list: list.current, row, inset: inset(), foot: FOOT,
      to: id !== pointed ? undefined : openRows.has(id) ? 'top' : 'middle',
      before: tap?.id === id ? tap : { scrollTop: port.current.scrollTop },
    })
    inView.current = true
  })

  // a card grows by its own state too, without a commit up here
  const keep = useRef(keepInView)
  const scrolled = useRef(() => {})
  useLayoutEffect(() => {
    keep.current = keepInView
    scrolled.current = () => {
      const row = lastOpen()
      if (row && port.current && !isGliding(port.current)) inView.current = rowInView(port.current, row, inset())
    }
  })
  const anyOpen = enabled && openRows.size > 0
  useEffect(() => {
    const portEl = port.current, listEl = list.current
    if (!anyOpen || !portEl || !listEl) return
    const onScroll = () => scrolled.current()
    portEl.addEventListener('scroll', onScroll, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => keep.current())
    ro?.observe(portEl); ro?.observe(listEl)
    return () => { portEl.removeEventListener('scroll', onScroll); ro?.disconnect() }
  }, [anyOpen, port, list])

  return { openRows, setRowOpen, touch }
}
