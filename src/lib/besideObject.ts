// Where the editor of ONE small mark (symbol, note, Form) stands on a very wide screen: beside that
// mark, on the Karte and on the plans, not in the lane at the far edge. CtxShell wears it when its
// editor asks (`beside`); a drawing's editor never does.
//
// It is placed when it opens and then stands still. Only a surface that came to rest
// (`surfaceSettled`) makes it look again, and it moves only when it covers its object or a message,
// or left the screen. With no free side it goes back to the lane and stays there until it
// closes. (Ebenen is never there with it: opening it on the Karte closes the editor, and a plan has
// none.) 06-contextpanel · `.ctx[data-near]` does the painting; without that attribute it is
// today's docked panel, for the camera maths too (panelNudge · LANE_PANEL).

import { useEffect, useLayoutEffect, type RefObject } from 'react'
import { VERY_WIDE_QUERY } from './breakpoints'

interface Rect { left: number; top: number; right: number; bottom: number }

/** air between the object and the editor */
const GAP = 16
/** …and between the editor and what else floats there */
const AIR = 10
/** the editor's head stands level with the object: its icon tile's centre from the panel's top */
const HEAD = 40

const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

/**
 * The editor's left/top, or null where no side of the object has room. A fresh editor goes right,
 * else left; a standing one (`at`) keeps its place while that is free, else takes the nearer side.
 */
export function spotBeside({ object, size, free, blocked = [], at }: {
  /** null = off screen: nothing to keep clear of, and no side to stand on */
  object: Rect | null
  size: { w: number; h: number }
  /** where the editor may stand */
  free: Rect
  /** what else floats there: the message strip */
  blocked?: readonly Rect[]
  at?: { left: number; top: number }
}): { left: number; top: number } | null {
  const clear = ({ left, top }: { left: number; top: number }, things: readonly Rect[]) =>
    left >= free.left && left + size.w <= free.right && !things.some((b) => overlaps(b, { left, top, right: left + size.w, bottom: top + size.h }))
  if (at && clear(at, object ? [object, ...blocked] : blocked)) return at
  if (!object) return null
  const level = (object.top + object.bottom) / 2 - HEAD
  const tops = [level, ...blocked.flatMap((b) => [b.bottom + AIR, b.top - AIR - size.h])]
    .map((top) => Math.max(free.top, Math.min(top, free.bottom - size.h)))
    .sort((a, b) => Math.abs(a - level) - Math.abs(b - level))
  const sides = [object.right + GAP, object.left - GAP - size.w]
  if (at) sides.sort((a, b) => Math.abs(a - at.left) - Math.abs(b - at.left))
  return sides.flatMap((left) => tops.map((top) => ({ left, top }))).find((s) => clear(s, blocked)) ?? null
}

/** Where the editor's surface is seen: its own side of a split view (lib/splitView), else the screen. */
function paneOf(panel: HTMLElement): Rect {
  const pane = 'splitMap' in document.documentElement.dataset ? panel.closest('.map-pane, .page-pane')?.getBoundingClientRect() : null
  return pane ?? { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
}

/** What the selected object covers on screen: its marker with halo, grips and caption. A Gebäude
 *  draws an object that spans storeys once on each: the first copy on screen counts. */
function selectedRect(panel: HTMLElement): Rect | null {
  const board = panel.closest('.whiteboard')
  const screen = paneOf(panel)
  return [...(board ?? document).querySelectorAll(board ? '.wb-anno.sel' : '.marker.sel')].map((sel) => {
    const rects = [sel, ...sel.querySelectorAll('*')].map((p) => p.getBoundingClientRect()).filter((r) => r.width && r.height)
    return {
      left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
    }
  }).find((r) => overlaps(r, screen)) ?? null
}

/** Layout boxes, not painted ones: an editor still popping in already counts at full size. */
const boxOf = (el: HTMLElement): Rect => {
  const host = el.offsetParent?.getBoundingClientRect()
  const left = (host?.left ?? 0) + el.offsetLeft, top = (host?.top ?? 0) + el.offsetTop
  return { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight }
}

/** the editors standing beside their object now */
const standing = new Set<(anew?: boolean) => void>()

/** The Karte or a plan came to rest (pan, zoom, an object's drop). Read a frame later,
 *  with what the gesture's end rendered. `anew`: the pane itself changed (the split view's edge), so an
 *  editor that kept its place in it may stand far from its object and looks for one as if just opened. */
export function surfaceSettled(anew = false) {
  if (standing.size) requestAnimationFrame(() => standing.forEach((look) => look(anew)))
}

/** A plan moved without a gesture (wheel, zoom buttons, «Einpassen», «Zentrieren») rests when no
 *  step follows, as the Karte's wheel does; with a finger down (`pointers`) the gesture's own end
 *  says so (useBoardGestures · trackUp). */
export function useBoardSettled(pointers: RefObject<ReadonlyMap<number, unknown>>, scale: number, pos: { x: number; y: number }) {
  useEffect(() => {
    if (!standing.size) return
    const t = setTimeout(() => { if (!pointers.current.size) surfaceSettled() }, 200)
    return () => clearTimeout(t)
  }, [pointers, scale, pos])
}

/** Stand the editor beside its object from VERY_WIDE_QUERY up; below it nothing happens. */
export function useBesideObject(ref: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const el = ref.current
    const wide = () => window.matchMedia?.(VERY_WIDE_QUERY).matches
    if (!el || !on || !wide()) return
    // the foot stays above the keyboard and the lane's end however tall the editor grows
    const grown = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => el.style.setProperty('--near-h', `${el.offsetHeight}px`))

    // its own listener: one editor can open before the last one has closed
    const resized = () => surfaceSettled()
    const look = (anew = false) => {
      if (!wide()) { dock(); return }
      const at = standing.has(look) && !anew ? boxOf(el) : undefined
      delete el.dataset.near
      const lane = boxOf(el)
      const cap = parseFloat(getComputedStyle(el).maxHeight)
      el.dataset.near = ''
      const nav = document.querySelector<HTMLElement>('.navrail')
      const blocked = [...document.querySelectorAll<HTMLElement>('.ml')].filter((b) => b.offsetWidth).map(boxOf)
      const pane = paneOf(el).left
      const spot = spotBeside({
        object: selectedRect(el), size: { w: el.offsetWidth, h: el.offsetHeight }, at,
        free: { left: (pane || (nav ? boxOf(nav).right : 0)) + AIR, right: lane.right, top: lane.top, bottom: Number.isFinite(cap) ? lane.top + cap : window.innerHeight - GAP },
        blocked,
      })
      if (!spot) { dock(); return }
      if (spot !== at) {
        const over = blocked.filter((b) => b.left < spot.left + el.offsetWidth && b.right > spot.left)
        const host = el.offsetParent?.getBoundingClientRect()
        el.style.setProperty('--near-x', `${Math.round(spot.left - (host?.left ?? 0))}px`)
        el.style.setProperty('--near-y', `${Math.round(spot.top - (host?.top ?? 0))}px`)
        el.style.setProperty('--near-lid', `${Math.max(0, ...over.map((b) => Math.round(b.bottom + AIR - lane.top)))}px`)
      }
      if (standing.has(look)) return
      standing.add(look)
      grown?.observe(el)
      window.addEventListener('resize', resized)
    }
    const dock = () => {
      delete el.dataset.near
      standing.delete(look)
      grown?.disconnect()
      window.removeEventListener('resize', resized)
    }
    look()
    // a mark put down just now joins the map after this commit
    const late = standing.has(look) ? 0 : requestAnimationFrame(() => look())
    return () => { cancelAnimationFrame(late); dock() }
  }, [ref, on])
}
