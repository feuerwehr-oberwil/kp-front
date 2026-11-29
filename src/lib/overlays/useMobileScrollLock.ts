/*
 * **Mobile modal scrolling** (01.10.2026): `useMobileScrollLock` prevents background touch
 * scrolling and edge chaining while `Sheet` / `Overlay` is open, without making portalled
 * pickers inert. Inner vertical lists and the composer's native horizontal suggestions keep
 * their gestures. The composer's mobile Pendenz / time menus retain the sentence's caret for
 * pointer picks (`Menu · keepFocusRef`); keyboard navigation still moves focus into the menu.
 *
 * ⚠️ ONE decision per TOUCH, read off its whole travel since touchstart (10.10.2026, owner's
 * iPhone: «Neuer Eintrag»'s suggestion row could not be scrolled). The lock used to judge every
 * touchmove on its own few pixels — and the FIRST move of a sideways swipe is often 1px down and
 * 1px across, which read as vertical; over a sheet body with nowhere to go vertically that move
 * was `preventDefault`ed, and on iOS a cancelled first touchmove cancels the native pan for the
 * whole touch. So now:
 *   · a touch that STARTS inside `[data-swipe-ignore]` (the suggestion row, the photo zoom, the
 *     pinned Trupps) is never blocked — that surface owns its gesture;
 *   · until the finger has travelled `AXIS_SLOP_PX`, the touch passes if it could scroll along
 *     EITHER axis (a horizontal scroller under it, or a vertical one with room that way), and is
 *     blocked only where nothing could move;
 *   · past the slop its axis is locked for the rest of the touch (a dead tie stays undecided), and
 *     each move is judged on that axis — so a sideways drag over plain text, or any drag over the
 *     bare backdrop, is still cancelled (the chaining guard this hook exists for).
 * Sideways, «can scroll» means the element scrolls horizontally at all, either way: nothing behind
 * a sheet scrolls sideways, so there is no chaining to guard against, and a jittery first move
 * towards the row's start must not kill a swipe towards its end.
 *
 * ⚠️ …and since 28.10.2026 the same holds vertically INSIDE the dialog (owner's iPhone, sweep #20:
 * «in Anderes Objekt … the list isn't scrollable»): a scroller with room EITHER way is never
 * cancelled, at its top or at its end (`anyWay`, the rule the Karte's lists proved in review round
 * 11, `useScrollOnlyIn`). Cancelling a move towards an edge was the rubber-band guard — and on iOS
 * the cancelled first move killed the list's scroll for the whole touch, the same «never scrolls»
 * the Karte had. What is still cancelled: the backdrop, and a sheet where nothing under the finger
 * scrolls. The edges are `overscroll-behavior`'s, and the root's (02-base · `none`) ends any chain.
 * The pull-to-close at a body's top is no longer this lock's job either: the sheet claims that
 * touch itself (swipeDismiss · rule 3's ⚠️), only while it really is a pull.
 * A touch that starts on a slider (`role="slider"`, components/Slider) is never cancelled: its drag
 * is the value (sweep #18 – the native range under this lock «didn't function like a slider»).
 */

import { useEffect, type RefObject } from 'react'
import { useIsPhone } from '../useIsPhone'

/** Travel (px, either axis) after which a touch's axis is locked. Below it the touch is judged
 *  on both axes at once — the first touchmove is the one iOS keys its native pan on. */
export const AXIS_SLOP_PX = 6

/** What the lock reads off one element on the way up from where the touch started. */
export interface ScrollBox {
  overflowX: string
  overflowY: string
  /** scrollTop */
  top: number
  /** scrollWidth − clientWidth */
  maxX: number
  /** scrollHeight − clientHeight */
  maxY: number
}

export type TouchAxis = 'x' | 'y' | 'both'

/** The axis a touch moves along, from its total travel since touchstart (`dx`/`dy` = start minus
 *  now, i.e. positive scrolls content right/down). `null` while it has not moved. */
export function touchAxis(dx: number, dy: number): TouchAxis | null {
  const ax = Math.abs(dx), ay = Math.abs(dy)
  if (ax === 0 && ay === 0) return null
  return ax > ay ? 'x' : ay > ax ? 'y' : 'both'
}

/** May this touch pan natively? Pure — the hook below feeds it the DOM. */
export function touchMayScroll({ axis, dy, ignored, inModal, chain, anyWay = false }: {
  axis: TouchAxis
  /** total vertical travel since touchstart, start minus now */
  dy: number
  /** the touch started inside `[data-swipe-ignore]` */
  ignored: boolean
  /** the touch started inside the dialog or one of its portalled pickers */
  inModal: boolean
  /** the start target and its ancestors up to <body>, innermost first */
  chain: readonly ScrollBox[]
  /** vertically, room in EITHER direction will do — the dialog lock (the head of this file);
   *  without it the vertical direction is judged (the Karte's typing lock, lib/iosKeyboard) */
  anyWay?: boolean
}): boolean {
  if (ignored) return true
  if (!inModal) return false
  const scrolls = (overflow: string) => /(auto|scroll)/.test(overflow)
  const x = () => chain.some((b) => scrolls(b.overflowX) && b.maxX > 0)
  // no vertical travel yet (a first move a pixel sideways, review round 5): room EITHER way will do
  // — the direction is judged on the next move, and cancelling this one would kill the pan
  const y = () => chain.some((b) => scrolls(b.overflowY) && b.maxY > 0
    && (anyWay || dy === 0 ? b.top > 0 || b.top < b.maxY : (dy < 0 && b.top > 0) || (dy > 0 && b.top < b.maxY)))
  return axis === 'x' ? x() : axis === 'y' ? y() : x() || y()
}

/** The pickers portal beside the dialog, so they share its scrolling allowance – and so does a
 *  ConfirmCard (`alertdialog`) asked from inside the sheet: its body scrolls (08-toasts ·
 *  `.confirm-body`), and without it here a swipe in it read as the background and was cancelled. */
const MODAL = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .combo-menu'
/** A touch that starts here owns its gesture and is never cancelled: a surface that says so, and
 *  a slider (the app's own, and a native range should one ever come back). */
const OWN_GESTURE = '[data-swipe-ignore], [role="slider"], input[type="range"]'

/** The start target and its ancestors up to <body> (or up to and including `until`), innermost
 *  first, as the lock reads them. */
export function scrollChain(from: Element, until?: Element): ScrollBox[] {
  const chain: ScrollBox[] = []
  let node: Element | null = from
  while (node && node !== document.body) {
    const css = getComputedStyle(node)
    chain.push({
      overflowX: css.overflowX, overflowY: css.overflowY, top: node.scrollTop,
      maxX: node.scrollWidth - node.clientWidth, maxY: node.scrollHeight - node.clientHeight,
    })
    if (node === until) break
    node = node.parentElement
  }
  return chain
}

/** ONE touch, judged over its whole travel (the head of this file): `start` on touchstart with
 *  what the touch started in, then `blocks` on every touchmove says whether that move must be
 *  cancelled. Shared by this lock and the Karte's typing lock (lib/iosKeyboard · useTypingLock,
 *  review round 5: it judged each move on its own and killed a list scroll whose first move was a
 *  pixel sideways). */
export function touchGate({ anyWay = false }: { anyWay?: boolean } = {}) {
  let x0 = 0, y0 = 0, lastY = 0, target: Element | null = null, ignored = false, inModal = false
  let locked: 'x' | 'y' | null = null
  return {
    start(e: TouchEvent, where: { ignored: boolean; inModal: boolean }) {
      x0 = e.touches[0]?.clientX ?? 0
      y0 = lastY = e.touches[0]?.clientY ?? 0
      target = e.target instanceof Element ? e.target : null
      ignored = where.ignored
      inModal = where.inModal
      locked = null
    },
    blocks(e: TouchEvent): boolean {
      const touch = e.touches[0]
      if (!touch || e.touches.length !== 1 || ignored) return false
      const dx = x0 - touch.clientX, dy = y0 - touch.clientY
      const step = lastY - touch.clientY
      lastY = touch.clientY
      const axis = touchAxis(dx, dy)
      if (!locked && !axis) return false
      // a tie at the slop stays undecided — it locks on the first move that has a dominant axis
      if (!locked && axis !== 'both' && axis && Math.max(Math.abs(dx), Math.abs(dy)) >= AXIS_SLOP_PX) locked = axis
      // the AXIS comes from the whole travel; once it is locked, the vertical DIRECTION is this
      // move's own (a list that hit its end on the way up must still scroll back down in the
      // same touch), falling back to the total when the move has no vertical part
      const along = locked === 'y' && step !== 0 ? step : dy
      const chain = inModal && target ? scrollChain(target) : []
      return !touchMayScroll({ axis: locked ?? 'both', dy: along, ignored, inModal, chain, anyWay })
    },
  }
}

/** Trap touch scrolling in the open sheet and its portalled pickers, without making them inert:
 *  the backdrop never scrolls, a scroller in the sheet always may (the head of this file). */
export function useMobileScrollLock(open: boolean) {
  const phone = useIsPhone()
  useEffect(() => {
    if (!open || !phone) return
    const gate = touchGate({ anyWay: true })
    const start = (e: TouchEvent) => {
      const target = e.target instanceof Element ? e.target : null
      gate.start(e, { ignored: !!target?.closest(OWN_GESTURE), inModal: !!target?.closest(MODAL) })
    }
    const move = (e: TouchEvent) => { if (gate.blocks(e) && e.cancelable) e.preventDefault() }
    document.addEventListener('touchstart', start, { passive: true })
    document.addEventListener('touchmove', move, { passive: false })
    return () => {
      document.removeEventListener('touchstart', start)
      document.removeEventListener('touchmove', move)
    }
  }, [open, phone])
}

/** The background guard for ONE sheet that is not a dialog (the Karte's search and Gefahrgut
 *  sheets, KarteKeySheet): a touchmove that starts in `body` (a selector inside `ref`) is cancelled
 *  only when NOTHING between the finger and the sheet can scroll at all — keyboard or not. A list
 *  with room is never touched: its edges are `overscroll-behavior`'s (Karte.module.css · .keyBody).
 *
 *  Why the guard (review round 6, owner on the iPhone, the search with nothing typed: «without
 *  typing it fails»): `overscroll-behavior` only holds on a box that overflows, so iOS handed a drag
 *  over a too-short list on to the page and the whole sheet moved. Why only that (review round 11):
 *  rounds 6–10 also cancelled a drag at a list's top or end, by direction, and on iOS a cancelled
 *  first touchmove kills the list's native scroll for the whole touch — the owner's list «never
 *  scrolls». Touches outside `body` (the grab bar, the field line) are left to their own handlers
 *  (useSwipeDismiss), and so is anything marked `[data-swipe-ignore]`. */
export function useScrollOnlyIn(ref: RefObject<HTMLElement | null>, body: string) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let from: Element | null = null
    const start = (e: TouchEvent) => {
      const target = e.target instanceof Element ? e.target : null
      from = target?.closest(body) && !target.closest('[data-swipe-ignore]') ? target : null
    }
    const move = (e: TouchEvent) => {
      if (!from || !e.cancelable || e.touches.length !== 1) return
      if (!touchMayScroll({ axis: 'both', dy: 0, ignored: false, inModal: true, chain: scrollChain(from, el) })) e.preventDefault()
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
    }
  }, [ref, body])
}
