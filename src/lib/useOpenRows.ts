import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react'
import { glideRow, holdRow, isGliding, rowInView } from './rowGlide'

/** a row that changes its height this soon after a tap in it changes because of the tap (ms) */
const TAP_MS = 500
/** a list a finger set in motion rests after this long without a scroll event (ms) */
const REST_MS = 150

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
 * finger had scrolled the row out of view before, or moves the list right now. `inset` = px that something sticky covers at the port's
 * top, `foot` = what to keep free at its bottom.
 */
export function useOpenRows({ enabled, port, list, point, placeOf, inset, foot }: {
  enabled: boolean
  port: RefObject<HTMLElement | null>; list: RefObject<HTMLElement | null>
  point?: { id: string; nonce: number } | null
  placeOf: (id: string) => string | number | undefined
  inset: () => number
  foot: () => number
}): { openRows: ReadonlySet<string>; setRowOpen: (id: string, open: boolean) => void; touch: (e: SyntheticEvent) => void } {
  const [openRows, setOpenRows] = useState<ReadonlySet<string>>(() => new Set())
  // what stood at the tap, for the movement the next commit makes
  const tapped = useRef<{ id: string; height?: number; scrollTop: number } | null>(null)
  const last = useRef<{ id: string; place?: string | number } | null>(null)
  const seen = useRef<number | undefined>(undefined)
  const stop = useRef<(() => void) | null>(null)
  const inView = useRef(false)
  const height = useRef(0)
  const tapAt = useRef(-Infinity)
  // when a finger or a wheel last moved the list, its momentum included
  const fingerAt = useRef(-Infinity)
  const fingerMoves = () => performance.now() - fingerAt.current < REST_MS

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
    if (id) { last.current = { id, place: placeOf(id) }; tapAt.current = performance.now(); fingerAt.current = -Infinity }
  }
  const lastOpen = () => (last.current && openRows.has(last.current.id) ? rowOf(last.current.id) : null)
  const keep = useRef(() => {})
  const readInView = useRef(() => {})
  const keepInView = () => {
    const row = lastOpen()
    if (!row || !port.current || !list.current || isGliding(port.current)) return
    const grewByTap = row.offsetHeight > height.current && performance.now() - tapAt.current < TAP_MS
    height.current = row.offsetHeight
    if (!fingerMoves() && (grewByTap ? !rowInView(port.current, row, inset(), foot()) : inView.current && !rowInView(port.current, row, inset()))) {
      stop.current?.()
      stop.current = glideRow({ port: port.current, list: list.current, row, inset: inset(), foot: foot(), before: { scrollTop: port.current.scrollTop }, onEnd: () => keep.current() })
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
    const moved = !pointed && was && openRows.has(was.id) && placeOf(was.id) !== was.place ? was.id : null
    if (moved) last.current = { id: moved, place: placeOf(moved) }
    const id = pointed ?? tap?.id ?? moved
    const row = id && rowOf(id)
    if (!row) { keepInView(); return }
    stop.current?.()
    height.current = row.offsetHeight
    stop.current = glideRow({
      port: port.current, list: list.current, row, inset: inset(), foot: foot(), onEnd: () => keep.current(),
      to: id !== pointed ? undefined : openRows.has(id) ? 'top' : 'middle',
      before: tap?.id === id ? tap : { scrollTop: port.current.scrollTop },
    })
    inView.current = true
  })

  // a card grows by its own state too, without a commit up here: watch the port and all that stands in it
  const watched = useRef<{ els: Element[]; end: () => void } | null>(null)
  useLayoutEffect(() => {
    keep.current = keepInView
    readInView.current = () => { const row = lastOpen(); if (row && port.current) inView.current = rowInView(port.current, row, inset()) }
    const el = port.current
    const els = enabled && openRows.size > 0 && el ? [el, ...el.children] : []
    const old = watched.current
    if (els.length === (old?.els.length ?? 0) && els.every((e, i) => e === old?.els[i])) return
    old?.end()
    watched.current = null
    if (!el || !els.length) return
    const onFinger = () => { fingerAt.current = performance.now(); tapAt.current = -Infinity }
    const onScroll = () => {
      if (isGliding(el)) return
      if (fingerMoves()) fingerAt.current = performance.now()
      readInView.current()
    }
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => keep.current())
    els.forEach((e) => ro?.observe(e))
    el.addEventListener('touchmove', onFinger, { passive: true }); el.addEventListener('wheel', onFinger, { passive: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    watched.current = { els, end: () => {
      ro?.disconnect()
      el.removeEventListener('touchmove', onFinger); el.removeEventListener('wheel', onFinger); el.removeEventListener('scroll', onScroll)
    } }
  })
  useEffect(() => () => { watched.current?.end(); watched.current = null }, [])

  return { openRows, setRowOpen, touch }
}
