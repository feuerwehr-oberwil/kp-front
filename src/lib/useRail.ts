import { useEffect, useInsertionEffect, useRef, useState, type ComponentProps, type PointerEvent } from 'react'
import { afterPaint } from './idle'
import { clampRailWidth, snapExpanded } from './navRail'
import type { RailLabels } from './prefs'
import { claimRootVar, setRootVar } from './rootVar'
import { scrollBehavior } from './reducedMotion'

// The rail MECHANIC, shared by the left NavRail and the right ToolRail: edge-of-scroll
// tracking, the "scroll for more" nudge, keeping the active item revealed, publishing the live
// width as a CSS custom property, and the drag grip. The two rails are the same object in two
// mirror images — they were 63 byte-identical lines apart, and every fix to one had to be
// re-applied to the other by hand. What stays in the components is what actually differs: their
// content, their copy, and where the expanded state is STORED (NavRail per mount, ToolRail in a
// module-scoped value so it survives a surface switch).
//
// The pure half — the clamp and the snap point — lives in lib/navRail.ts and is tested there.

export interface RailOptions {
  /** the CSS custom property this rail publishes on <html>: `--rail-w` (left) / `--vrail-w`
   *  (right). Every neighbour offsets itself off it with calc(), so it is a wire name — see the
   *  consumers in 06-contextpanel.css, 08-toasts.css, 09-whiteboard.css and the surface shells. */
  varName: `--${string}`
  /** the collapsed width to publish — RAIL_COMPACT, or RAIL_LABELLED while the words are on */
  compactW: number
  /** the committed expanded width */
  wideW: number
  /** how far a drag may pull the rail (default: `wideW`). The right rail lets go further than it
   *  snaps to, so a pull past the snap point still tracks the finger. */
  maxW?: number
  /** which edge the grip sits on: a 'left' rail grows as the pointer moves right, a 'right' rail
   *  (anchored to the right edge, opening leftward) grows as it moves left */
  side: 'left' | 'right'
  /** the committed expanded state and its setter — owned by the component, because where it is
   *  stored is a per-rail decision */
  expanded: boolean
  setExpanded: (v: boolean) => void
  /** device pref (lib/prefs · railLabels): with the words on there is nothing left to expand, so
   *  an expanded rail collapses and the chevron + grip go away (the CSS hides the grip) */
  labels?: RailLabels
  /** how many items the scroller holds — re-measures the edges when the list grows or shrinks */
  itemCount: number
  /** selector of the lit item inside the scroller, e.g. `.nav-item.on` */
  activeSelector: string
  /** changes whenever the lit item may have moved (surface · plan · tool), so the reveal looks
   *  again. A string rather than a deps array: a fresh array every render would reveal on every
   *  render, and a spread deps list is not statically checkable. */
  revealKey: string
  /** class toggled on <html> for the length of a drag, so rail-tracking overlays can drop their
   *  easing and stay locked to the edge instead of rubber-banding behind it */
  dragClass?: string
  /** drop the published width when the rail unmounts. The right rail does (its two surfaces each
   *  mount their own, and a value from the other one must not leak across); the left rail does
   *  not — removing `--rail-w` would fall back to the token's 60px and every surface beside it
   *  would jump. */
  releaseOnUnmount?: boolean
}

/**
 * Which way this rail scrolls, and where it stands on that axis.
 *
 * Both rails are a vertical COLUMN on tablet/desktop and a horizontal BAR on a phone, and the
 * stylesheet is what decides — so the axis is read off the laid-out element (`flex-direction`)
 * rather than re-derived from a breakpoint the JS would then have to keep in step with
 * `PHONE_QUERY`. Comparing overflow on both axes is NOT the same test: a column whose label runs
 * a pixel wide would call itself a bar.
 */
function railAxis(el: HTMLElement) {
  const row = getComputedStyle(el).flexDirection === 'row'
  return {
    row,
    band: row ? el.clientWidth : el.clientHeight,
    full: row ? el.scrollWidth : el.scrollHeight,
    at: row ? el.scrollLeft : el.scrollTop,
  }
}

/** Grip handlers, ready to spread onto the `<button className="…-grip">`. */
type GripProps = Pick<ComponentProps<'button'>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel'>

export function useRail(o: RailOptions) {
  const { varName, compactW, wideW, side, expanded, setExpanded, labels, activeSelector, revealKey } = o
  const maxW = o.maxW ?? wideW
  const [dragging, setDragging] = useState(false)

  /** write the live width so everything that sits beside the rail can follow it via calc() */
  const setRailVar = (px: number) => setRootVar(varName, `${px}px`)

  // The rail scrolls when its list outgrows the band it is given. Without a cue that's invisible,
  // so we mark whichever edge still has content behind it — the fade (and, on the vertical rail,
  // the nudge chevron) hangs off these two flags.
  //
  // ⚠️ The rail is a COLUMN on tablet/desktop and a horizontal BAR on phones, so the axis that
  // scrolls is not fixed. Measuring `scrollTop` alone left both flags false on a phone, and the
  // two bars painted their fade unconditionally instead — a «there is more this way» edge after
  // the LAST tool, on a bar already sitting at its end. So the axis is read off the element
  // (`railAxis`, above) and `top`/`bottom` mean the START/END of whichever one it is.
  const scrollRef = useRef<HTMLDivElement>(null)
  const [edge, setEdge] = useState({ top: false, bottom: false })
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const update = () => {
      const { band, full, at } = railAxis(el)
      const top = at > 1
      const bottom = at + band < full - 1
      setEdge((e) => (e.top === top && e.bottom === bottom ? e : { top, bottom }))
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    if (ro) { ro.observe(el); for (const c of Array.from(el.children)) ro.observe(c) }
    window.addEventListener('resize', update)
    return () => { el.removeEventListener('scroll', update); ro?.disconnect(); window.removeEventListener('resize', update) }
  }, [o.itemCount, expanded])

  // Tapping a "scroll for more" chevron pages by one screenful, keeping ~one item of overlap so
  // nothing is stepped over — EXCEPT when what's left is under a screenful, where it still jumps
  // to the end. That last part is the earlier fix, and it was right for the case it was written
  // for: on a tablet the whole list is one screenful away, so paging over/under-shot.
  //
  // Jumping unconditionally broke the case it was never measured against. On a landscape phone
  // the rail has 289px of band for 576px of content — 4 of 11 surfaces visible — so one tap flew
  // past the middle to the last item, and «Atemschutz», «Anwesenheit» and «Checkliste» were
  // reachable by neither end. The chevron is the entire route to seven surfaces there. The right
  // rail shows 2 of 9 tools at 852×393, where a jump to the end skipped «Symbol».
  //
  // Same axis question as the edges above: on a phone the rail is a bar, so a nudge pages
  // sideways. (Its chevrons are hidden there today — the fade carries the cue on a bar — but the
  // two must not be able to disagree about which way «more» is.)
  const nudge = (dir: 1 | -1) => {
    const el = scrollRef.current
    if (!el) return
    const { row, band, full, at } = railAxis(el)
    const page = Math.max(band - 50, 50)   // a screenful, less one item of overlap
    const rest = dir === 1 ? full - band - at : at
    const to = rest <= page ? (dir === 1 ? full : 0) : at + dir * page
    el.scrollTo({ [row ? 'left' : 'top']: to, behavior: scrollBehavior() })
  }

  // keep the ACTIVE item visible: the phone bottom bar (and a crowded tablet rail) scrolls, and
  // after a switch via deep link — or a thumb-scroll that drifted — the highlighted item could
  // sit outside the visible strip, leaving no "you are here". `nearest` never moves an
  // already-visible item. (Optional call: jsdom has no scrollIntoView.)
  //
  // On a RELOAD this used to leave the bar parked at its start with the restored surface off
  // screen. Two reasons, both handled here:
  //  - the plan tiles are fetched after boot, so on the first pass the restored surface often
  //    isn't in the DOM yet — and once it arrives it lands in the MIDDLE of the list, shifting
  //    everything after it. `revealKey` therefore carries the list length as well as the
  //    selection, so the effect looks again when the tiles land.
  //  - first-frame measurements aren't final (fonts, safe-area insets, the bar's own wrap), so
  //    the one synchronous attempt could compute against a stale width.
  // ⚠️ Only the FIRST reveal after a mount is synchronous. `scrollIntoView` in an effect forces
  // the page's style and layout on the spot, and a tool change is a commit that also opens the
  // detail sheet: the forced pass restyled the whole page (580–850 elements), and the frame did
  // it again (KP phone, 29.11.2026: ~60–70 ms of placing a symbol or ending a Linie at CPU ÷4).
  // Every later reveal waits for the frame (lib/idle · afterPaint), when the layout is clean and
  // the read costs nothing; the active tile was on screen a frame ago anyway.
  const revealedRef = useRef(false)
  useEffect(() => {
    const box = scrollRef.current
    if (!box) return
    const reveal = () => {
      const el = box.querySelector(activeSelector)
      if (!el) return
      // The first reveal after a mount is a jump, not a journey: there is nothing for the eye to
      // follow yet, and a smooth scroll begun during mount gets cut short by the next layout.
      const behavior: ScrollBehavior = revealedRef.current ? scrollBehavior() : 'auto'
      el.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior })
      revealedRef.current = true
    }
    if (!revealedRef.current) reveal()
    return afterPaint(reveal) // once more after layout settles
  }, [revealKey, activeSelector])

  /** commit an expanded state and publish the width that goes with it */
  const apply = (exp: boolean) => { setExpanded(exp); setRailVar(exp ? wideW : compactW) }

  // Publish the width the rail actually shows. The width itself lives in CSS; the offset every
  // neighbour reads lives in the custom property, and the two must not disagree — so this runs
  // when the PREFERENCE changes as well as on mount (a rail remounting already-expanded, which
  // the right rail does on every surface switch, has to publish the WIDE width it shows).
  // ⚠️ Switching the words ON also collapses an expanded rail — its «Einklappen» chevron is gone
  // in that mode, so an expanded rail would be 216px wide with nothing left to close it.
  // ⚠️ An insertion effect: the width is known without measuring, so it goes out with the commit's
  // DOM changes, before the first effect that measures (lib/rootVar).
  const folds = labels === 'short' && expanded
  useInsertionEffect(() => {
    const release = claimRootVar(varName, `${expanded && !folds ? wideW : compactW}px`)
    return o.releaseOnUnmount ? release : undefined
    // pref-driven; `expanded` is read, not tracked: every toggle goes through apply(), which
    // publishes the width itself.
  }, [compactW, labels, varName])
  useEffect(() => { if (folds) setExpanded(false) }, [folds, setExpanded])

  // pull the grip to resize (pointer-capture pattern mirrors lib/useHoldEntry); labels stay
  // hidden during the drag so they never clip mid-resize — they fade in on snap. The start width
  // is the committed one: a drag always begins from a rail at rest, since the previous one ended
  // in a snap back to compact or wide.
  const onGripDown = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId)
    setDragging(true)
    if (o.dragClass) document.documentElement.classList.add(o.dragClass)
    e.currentTarget.dataset.startx = String(e.clientX)
    e.currentTarget.dataset.startw = String(expanded ? wideW : compactW)
  }
  const onGripMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!dragging) return
    const startX = Number(e.currentTarget.dataset.startx), startW = Number(e.currentTarget.dataset.startw)
    const delta = side === 'left' ? e.clientX - startX : startX - e.clientX
    setRailVar(clampRailWidth(startW + delta, compactW, maxW))
  }
  const onGripUp = () => {
    if (!dragging) return
    setDragging(false)
    if (o.dragClass) document.documentElement.classList.remove(o.dragClass)
    const w = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(varName)) || compactW
    apply(snapExpanded(w))   // the midpoint of the shared compact→wide travel, for both rails
  }
  const gripProps: GripProps = { onPointerDown: onGripDown, onPointerMove: onGripMove, onPointerUp: onGripUp, onPointerCancel: onGripUp }

  return { scrollRef, edge, dragging, nudge, apply, gripProps }
}
