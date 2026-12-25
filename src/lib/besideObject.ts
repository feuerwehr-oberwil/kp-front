// Where a `.ctx` editor stands on a very wide screen: beside the object it edits, not in the lane at
// the far edge (components/SheetGrip · CtxShell wears it, so symbols, notes, Formen and drawings on
// the Karte and on the plans all follow one rule).
//
// It is placed ONCE, when it opens, and then stands still: a pan, a zoom or a drag of the object
// does not carry it along. Only when that movement has ended and the object lies under it does it
// move, to the nearer free side. While the object is being dragged the editor is see-through and
// takes no pointer (06-contextpanel · `body.geom-dragging`), so it never catches the drop.
//
// The placed editor wears `data-near`. ⚠️ Camera maths that keeps things clear of the editor's lane
// must ask for `LANE_PANEL` (lib/panelNudge), or a selection pans the map away from a panel that
// stands in the middle of it.

import { useLayoutEffect, type RefObject } from 'react'

/** the screens where the way from the object to the edge lane is long */
const BESIDE_QUERY = '(min-width: 2200px)'

interface Rect { left: number; top: number; right: number; bottom: number }

/** air between the object and the editor */
const GAP = 16
/** half the side of the square kept clear around a tapped point */
const TAP_PAD = 48
/** farther than this from the tap, «beside the object» is no longer near the hand (a long hose) */
const REACH = 480
/** the editor's head stands level with the object: its icon tile's centre from the panel's top */
const HEAD = 40
/** a tap older than this did not open the editor */
const TAP_MS = 2000
/** how often a standing editor looks whether the object came to rest under it */
const CHECK_MS = 250

const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/**
 * The editor's left/top, or null where neither side of the object nor of the tap has room – the
 * caller leaves the editor where it is. `from` (a placed editor's left edge) picks the side that
 * moves it least; a fresh one goes right, or for a wide object to the side nearer the tap.
 */
export function spotBeside({ object, tap, size, free, blocked = [], from }: {
  object: Rect | null
  tap: { x: number; y: number } | null
  size: { w: number; h: number }
  /** where the editor may stand */
  free: Rect
  /** strips that hang from the top of `free`: the editor starts below one it would cross */
  blocked?: readonly Rect[]
  from?: number
}): { left: number; top: number; beside: 'object' | 'tap' } | null {
  const sides = (r: Rect) => [r.right + GAP, r.left - GAP - size.w].filter((l) => l >= free.left && l + size.w <= free.right)
  const nearest = (lefts: number[], to: (left: number) => number) => lefts.reduce<number | null>((best, l) => (best == null || to(l) < to(best) ? l : best), null)
  const at = (left: number, y: number, beside: 'object' | 'tap') => {
    const top = Math.max(free.top, ...blocked.filter((b) => b.left < left + size.w && b.right > left).map((b) => b.bottom + 10))
    return { left, top: clamp(y - HEAD, top, Math.max(top, free.bottom - size.h)), beside }
  }
  if (object) {
    const reach = (left: number) => (tap ? Math.max(left - tap.x, tap.x - left - size.w, 0) : 0)
    const lefts = sides(object).filter((l) => reach(l) <= REACH)
    const left = nearest(lefts, from == null ? reach : (l) => Math.abs(l - from))
    const y = tap && tap.y >= object.top && tap.y <= object.bottom ? tap.y : (object.top + object.bottom) / 2
    if (left != null) return at(left, y, 'object')
  }
  if (!tap) return null
  const left = sides({ left: tap.x - TAP_PAD, right: tap.x + TAP_PAD, top: tap.y, bottom: tap.y })[0]
  return left == null ? null : at(left, tap.y, 'tap')
}

// The press that opened the editor lies before its mount, so it is noted here for whoever asks.
const press = { x: 0, y: 0, at: -Infinity, down: false }
if (typeof window !== 'undefined') {
  const opts = { capture: true, passive: true }
  window.addEventListener('pointerdown', (e) => {
    press.down = true
    if (e.target instanceof Element && e.target.closest('.maplibregl-map, .whiteboard') && !e.target.closest('.ctx')) {
      press.x = e.clientX; press.y = e.clientY; press.at = performance.now()
    }
  }, opts)
  for (const end of ['pointerup', 'pointercancel', 'blur'] as const) window.addEventListener(end, () => { press.down = false }, opts)
}

/** What the selected object covers on screen: its marker with halo and caption, or the grips of a
 *  drawing. Null when it draws neither (a drawing in a read-only session) or is off screen. */
function selectedRect(panel: HTMLElement): Rect | null {
  const board = panel.closest('.whiteboard')
  const parts = board
    ? board.querySelectorAll('.wb-anno.sel, .wb-anno.sel *, .wb-vertex')
    : document.querySelectorAll('.marker.sel, .marker.sel *, .draw-handle')
  const out: Rect = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity }
  for (const p of parts) {
    const r = p.getBoundingClientRect()
    if (!r.width || !r.height) continue
    out.left = Math.min(out.left, r.left); out.right = Math.max(out.right, r.right)
    out.top = Math.min(out.top, r.top); out.bottom = Math.max(out.bottom, r.bottom)
  }
  return overlaps(out, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }) ? out : null
}

const rectOf = (sel: string) => document.querySelector(sel)?.getBoundingClientRect()

/** Stand the editor beside its object on a very wide screen; below that width nothing happens. */
export function useBesideObject(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = ref.current
    const wide = window.matchMedia?.(BESIDE_QUERY)
    if (!el || !wide) return
    let timer: ReturnType<typeof setInterval> | undefined
    let beside: 'object' | 'tap' | null = null
    /** the object's centre when the editor was last placed, and at the last look */
    let placedAt = '', seenAt = ''
    /** the press that opened the editor, until the editor stands with its object measured: a
     *  drawing's grips can render a frame after it */
    let opening: { x: number; y: number } | null = null
    let frame = 0

    const unplace = () => {
      delete el.dataset.near
      for (const p of ['left', 'right', 'top', 'max-height']) el.style.removeProperty(p)
      beside = null
    }
    const centre = (r: Rect | null) => (r ? `${Math.round((r.left + r.right) / 16)},${Math.round((r.top + r.bottom) / 16)}` : '')

    /** the stylesheet's lane, read with the editor back in it: its right edge, top and foot */
    const lane = (host: DOMRect) => {
      const { cssText } = el.style
      for (const p of ['left', 'right', 'top', 'max-height']) el.style.removeProperty(p)
      const top = host.top + el.offsetTop
      const max = parseFloat(getComputedStyle(el).maxHeight)
      const out = { right: host.left + el.offsetLeft + el.offsetWidth, top, bottom: Number.isFinite(max) ? top + max : window.innerHeight - 16, h: el.offsetHeight }
      el.style.cssText = cssText
      return out
    }

    const place = (object: Rect | null, tap: { x: number; y: number } | null) => {
      const host = (el.offsetParent ?? document.documentElement).getBoundingClientRect()
      const box = lane(host)
      const layers = rectOf('.app.mode-plans .layers-card')
      const strip = rectOf('.ml')
      const spot = spotBeside({
        object, tap, size: { w: el.offsetWidth, h: box.h },
        free: { left: (rectOf('.navrail')?.right ?? 6) + 10, right: layers ? Math.min(box.right, layers.left - 10) : box.right, top: box.top, bottom: box.bottom },
        blocked: strip?.width ? [strip] : [],
        from: beside && !opening ? host.left + el.offsetLeft : undefined,
      })
      if (object) opening = null
      if (!spot) return
      el.dataset.near = ''
      el.style.right = 'auto'
      el.style.left = `${Math.round(spot.left - host.left)}px`
      el.style.top = `${Math.round(spot.top - host.top)}px`
      el.style.maxHeight = `${Math.round(box.bottom - spot.top)}px`
      beside = spot.beside
      placedAt = centre(object)
    }

    /** a standing editor moves only when everything is at rest and something lies under it */
    const look = () => {
      const object = selectedRect(el)
      const now = centre(object)
      const resting = now === seenAt && !press.down
      seenAt = now
      if (!resting) return
      if (!beside || opening) { if (object) place(object, opening); return }
      const me = el.getBoundingClientRect()
      const covers = [beside === 'object' ? object : null, rectOf('.ml'), rectOf('.app.mode-plans .layers-card')].some((r) => r && overlaps(me, r))
      // a control of the editor that grows the object must not push the editor from under the hand
      const inHand = now === placedAt && (el.matches(':hover') || el.contains(document.activeElement))
      if (covers && !inHand) place(object, null)
    }

    /** the content got taller: up, so the foot stays above the lane's foot */
    const fit = () => {
      if (!beside) return
      const host = (el.offsetParent ?? document.documentElement).getBoundingClientRect()
      const box = lane(host)
      const top = clamp(host.top + el.offsetTop, box.top, Math.max(box.top, box.bottom - box.h))
      el.style.top = `${Math.round(top - host.top)}px`
      el.style.maxHeight = `${Math.round(box.bottom - top)}px`
    }
    const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)

    const sync = () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
      grown?.disconnect()
      unplace()
      if (!wide.matches) return
      opening = performance.now() - press.at < TAP_MS ? { x: press.x, y: press.y } : null
      place(selectedRect(el), opening)
      if (opening) frame = requestAnimationFrame(() => { const late = selectedRect(el); if (opening && late) place(late, opening) })
      timer = setInterval(look, CHECK_MS)
      for (const child of el.children) grown?.observe(child)
      for (const child of el.querySelectorAll('.ctx-body > *')) grown?.observe(child)
    }
    sync()
    wide.addEventListener('change', sync)
    window.addEventListener('resize', sync)
    return () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
      grown?.disconnect()
      wide.removeEventListener('change', sync)
      window.removeEventListener('resize', sync)
      unplace()
    }
  }, [ref])
}
