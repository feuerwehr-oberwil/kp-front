import { useRef, type CSSProperties, type ReactNode } from 'react'
import { appConfig } from '../config/appConfig'
import { useKeyboardInset } from '../lib/useKeyboardInset'
import { useSwipeDismiss } from '../lib/overlays/swipeDismiss'
import { useFieldFirst } from '../lib/overlays/fieldFirst'
import { PHONE_QUERY } from '../lib/breakpoints'
import { useBackLayer } from '../lib/overlays/layer'
import { useBesideObject } from '../lib/besideObject'
import { readsStrip, useReaderRef } from '../lib/laneVars'

/**
 * The drag gesture behind the phone bottom sheet, as handlers any element can wear.
 *
 * ⚠️ Extracted from the grip itself (2026-08-11) so the WHOLE HEADER can be dragged, not just the
 * 44×5px bar. On a phone that bar is the only way to enlarge the detail sheet, and it is both the
 * smallest target on the surface and the one nothing about the layout points at — people push the
 * header, which is what a bottom sheet trains them to do everywhere else, and nothing happens.
 *
 * `tapToggles` separates the two surfaces: the grip is a control and nothing else, so a tap on it
 * flips half ↔ full. The header carries a title and a ✕, so a tap there must stay a tap — it only
 * resizes when the finger actually travels.
 *
 * The `.ctx` editors keep their height as a DOM class (`.sheet-full`, see lib/sheetPeek for why).
 * A sheet whose height is React state instead — the Karte's object sheet (components/karte ·
 * KartePanel, 17.10.2026) — passes `sheet` (the selector of its root), `full` and `onFull`, and
 * the same gesture reports the snap instead of toggling the class. `onTap` is that sheet's
 * header: a tap on its peek opens it, and the late synthesized click is swallowed like the
 * grip's (it would land on whatever the grown sheet left under the finger).
 */
export function useSheetDrag({ onClose, tapToggles, sheet = '.ctx', full, onFull, onTap, closeBelow = 0.4 }: {
  onClose?: () => void
  tapToggles: boolean
  /** the sheet root the drag resizes (default: the `.ctx` editors) */
  sheet?: string
  /** controlled height: the sheet is full now… */
  full?: boolean
  /** …and the gesture asks for this height (instead of toggling `.sheet-full` on the root) */
  onFull?: (full: boolean) => void
  /** a tap that did not travel, on a surface that does not toggle */
  onTap?: () => void
  /** a full sheet pulled below this share of the screen closes at once instead of halving —
   *  lower for a sheet whose small height is a short peek, not a half */
  closeBelow?: number
}) {
  // `h`: the height the finger asks for now; `live`: whether the sheet follows it on screen
  const drag = useRef<{ y0: number; h0: number; h: number; el: HTMLElement; moved: boolean; full: boolean; live: boolean } | null>(null)
  const tapped = useRef(false)
  const setFull = (el: HTMLElement, f: boolean) => { if (onFull) onFull(f); else el.classList.toggle('sheet-full', f) }

  const down = (e: React.PointerEvent<HTMLElement>) => {
    tapped.current = false
    // ⚠️ Never start a drag on something that is itself pressable. The header holds the close
    // button (and, on some editors, the colour swatches) — swallowing their pointerdown would
    // trade one broken gesture for another.
    const pressable = (e.target as HTMLElement).closest('button, a, input, select, textarea, [role="button"]')
    if (pressable && pressable !== e.currentTarget) return
    // `closest('.ctx')` rather than parentElement: the handlers now sit on two different
    // children of the sheet, and one of them is not a direct child on every editor.
    const el = e.currentTarget.closest(sheet) as HTMLElement | null
    if (!el) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // while the finger is down the sheet must track it 1:1 — .sheet-dragging disables the
    // height transition; releasing re-enables it so the snap to half/full eases smoothly
    el.classList.add('sheet-dragging')
    const h0 = el.getBoundingClientRect().height
    // only a BOTTOM sheet follows the finger: on a tablet the `.ctx` is a side card whose header
    // carries the same drag, and its height is the stylesheet's (15-mobile sizes it on a phone only)
    const live = typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches
    drag.current = { y0: e.clientY, h0, h: h0, el, moved: false, full: onFull ? !!full : el.classList.contains('sheet-full'), live }
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    const dy = d.y0 - e.clientY
    if (Math.abs(dy) > 4) d.moved = true
    d.h = Math.max(110, Math.min(window.innerHeight * 0.92, d.h0 + dy))
    // ⚠️ `height` on the sheet itself, never an inherited custom property: `--sheet-h` written
    // here restyled the whole sheet on every move (KP phone, 29.11.2026, CPU ÷4: 153 elements,
    // ~12.5 ms a frame; `height` restyles 2, ~2 ms). Taken off again on release, so the snap's
    // `.sheet-full` and the keyboard's max-height (CtxShell · --kb-inset) own the height after.
    if (d.live) d.el.style.height = `${d.h}px`
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    if (!d) return
    d.el.classList.remove('sheet-dragging')
    const h = d.h
    if (d.live) d.el.style.removeProperty('height')
    if (!d.moved) {
      if (tapToggles) setFull(d.el, !d.full) // tap: half ↔ full
      else if (onTap) { tapped.current = true; onTap() }
      return
    }
    // DIRECTION-based snap — a short pull is enough (no need to drag the whole distance):
    // up ≥40px → full; down ≥40px → half→dismiss, full→half (or dismiss on a deep pull);
    // a smaller drift keeps the current state.
    const delta = h - d.h0
    if (delta > 40) { setFull(d.el, true); return }
    if (delta < -40) {
      if (!d.full || h < window.innerHeight * closeBelow) { onClose?.(); return }
      setFull(d.el, false)
    }
  }

  return {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: up,
    onPointerCancel: up,
    // suppress the synthesized click after touchend: the toggle resizes the sheet away
    // from under the finger, so the late click would hit the MAP at the same coords and
    // deselect — closing the sheet the user just meant to resize
    onTouchEnd: (e: React.TouchEvent) => {
      if (drag.current || tapToggles || tapped.current) e.preventDefault()
      tapped.current = false
    },
  }
}

/**
 * Drag/tap handle for the phone bottom-sheet presentation of the shared .ctx editors
 * (ContextPanel / DrawEditor / ShapeEditor). Desktop/tablet: CSS-hidden (the panel floats
 * beside the tool rail, unchanged). Phone: the .ctx is a bottom sheet — tap toggles
 * half ↔ full, drag resizes live and snaps on release, and dragging well below the half
 * height closes the sheet (same dismiss gesture as every phone sheet).
 *
 * The header beside it carries the same drag (see `useSheetDrag`), so the target is the whole
 * top of the sheet rather than this bar alone.
 */
export function SheetGrip({ onClose }: { onClose?: () => void }) {
  const drag = useSheetDrag({ onClose, tapToggles: true })
  return (
    <button className="sheet-grip" aria-label={appConfig.copy.sheetGrip} {...drag}>
      <span />
    </button>
  )
}

/**
 * The `.ctx` root shared by ContextPanel, DrawEditor and ShapeEditor. It is NOT an `<Overlay>`,
 * so nothing hands it the keyboard the way lib/overlays hands it to every dialog — it has to ask.
 * `.ctx` is `position: absolute` with a max-height measured against 100dvh, and dvh does not
 * shrink for the iOS keyboard (it never has), so on an iPad the bottom of a tall panel sat behind
 * the keys while its own `.ctx-body` scroller was convinced everything already fit. This publishes
 * the measured keyboard height as `--kb-inset`, which 06-contextpanel.css subtracts from `.ctx`'s
 * max-height (same signal `.ip-sheet` answers in 13-incident.css). No margin lift — an absolutely
 * positioned box hung from `top` ignores it.
 *
 * ⚠️ A pull DOWN anywhere in the sheet closes it (owner, sweep 27.10.2026 #13b: «like the other
 * sheets»), not only a drag on the grip or the header: the root wears `useSwipeDismiss`, the
 * gesture `Sheet` and `Overlay` give every modal bottom sheet — at the top of `.ctx-body` only,
 * never over a control, and only where the `.ctx` IS a bottom sheet (on a tablet it is a side
 * card and the gesture measures itself away).
 *
 * The native back closes it like its ✕ (lib/overlays/layer · useBackLayer – back = Esc, UX pattern
 * sweep 29.11.2026: on a phone the gesture left the Einsatz from an open object). It joins the back
 * stack only: a tap on the live map beside it still selects what it hits, and its Esc stays the
 * surface ladder's (lib/hotkeyRoute).
 *
 * `beside`: on a very wide screen it stands beside the one mark it edits (lib/besideObject).
 *
 * `className` adds each editor's own modifier (DrawEditor/ShapeEditor both add `draw-editor`) —
 * kept a plain string, not a class-list util, because there is only ever the one optional extra.
 */
export function CtxShell({ className, beside = false, onClose, children }: { className?: string; beside?: boolean; onClose: () => void; children: ReactNode }) {
  const kbInset = useKeyboardInset()
  const swipe = useSwipeDismiss({ onClose })
  useBackLayer(true, onClose)
  // the keyboard goes first, as on every modal sheet (overlays/fieldFirst, CONT.5): with Bezeichnung
  // or Notizen focused the first ✕ only puts the keys away, the second closes
  const { onFocusCapture, onClickCapture } = useFieldFirst(true)
  // beside a page its head stands under a strip that takes the Karte's width (21-split)
  const [root, attach] = useReaderRef<HTMLDivElement>(readsStrip)
  useBesideObject(root, beside)
  return (
    <div ref={attach} className={className ? `ctx ${className}` : 'ctx'}
      style={kbInset > 0 ? ({ '--kb-inset': `${kbInset}px` } as CSSProperties) : undefined}
      {...swipe}
      onFocusCapture={onFocusCapture} onClickCapture={onClickCapture}
      // the grip and the header keep THEIR drag (useSheetDrag: half ⇄ full, then away); the pull
      // from the body is the one every other phone sheet answers
      onPointerDown={(e) => { if (!(e.target as Element).closest('.sheet-grip, .ctx-head')) swipe.onPointerDown?.(e) }}>
      {children}
    </div>
  )
}
