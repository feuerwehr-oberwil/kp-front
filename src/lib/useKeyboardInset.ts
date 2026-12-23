import { type CSSProperties, useEffect, useRef, useState } from 'react'
import { isTypingTarget } from './hotkeys'
import { fullViewHeight } from './iosKeyboard'

/**
 * Inline style for a modal frame while the keyboard is up — `undefined` at 0, so a surface
 * without a keyboard renders byte-identical DOM. `marginBottom` lifts a bottom-anchored (phone)
 * sheet; a centred sheet ignores the margin and reads `--kb-inset` instead, riding up and
 * capping its height in CSS (`.is-kb`, 13-incident.css). The shared Sheet/Overlay apply it.
 */
export function keyboardLift(inset: number): CSSProperties | undefined {
  return inset > 0 ? ({ marginBottom: keyboardMargin(inset), '--kb-inset': `${inset}px` } as CSSProperties) : undefined
}

/**
 * The bottom margin that stands a bottom-anchored sheet ON the keyboard: `--vv-foot`, the hidden
 * foot of the layout viewport (lib/useViewportPan, written per frame), with the committed keyboard
 * height as the fallback where no workspace publishes it (login, admin).
 *
 * ⚠️ Not `inset` (30.09.2026, staging phone pass: «check this strange gap»). `inset` is the
 * keyboard's height, and it is only the right lift while iOS has NOT panned the page: iOS pans the
 * visual viewport by `offsetTop` to reveal a caret, and a sheet lifted by the whole keyboard then
 * stood exactly that pan above the keys, the blurred page showing between. The foot is
 * `full height − offsetTop − vv.height` — the keyboard LESS the pan — so the sheet's bottom is the
 * visible band's bottom whatever iOS did. The HEIGHT caps keep the whole keyboard (`--kb-inset`):
 * a sheet never taller than the band is what keeps the caret on screen, and that is what stops
 * the pan/re-aim loop the note on `useKeyboardInset` describes (it came from a cap that
 * subtracted the pan too).
 */
export function keyboardMargin(inset: number): string {
  return `var(--vv-foot, ${inset}px)`
}

/**
 * Height (px) the on-screen keyboard currently occupies, via the VisualViewport API.
 * 0 when no keyboard is shown. Lets a bottom sheet lift its content above the iOS/Android
 * keyboard instead of hiding behind it.
 *
 * ⚠️ It measures the KEYBOARD only — `full height - visualViewport.height` — and deliberately
 * NOT `visualViewport.offsetTop`. offsetTop is how far the visual viewport has been scrolled
 * inside the layout viewport, and iOS moves it continuously while it scrolls a focused field
 * into view. Subtracting it fed that motion straight back into the sheet's margin: the sheet
 * moved, iOS re-scrolled to keep the caret visible, which moved the sheet again. On a phone
 * with a photo attached — where the composer is already at its max height — that loop is the
 * «typing in the Verlauf glitches out» report from the 09.08. Einsatz.
 *
 * …and it only believes that arithmetic while a text field holds the caret — see
 * `keyboardInsetNow` for the two iOS readings that otherwise pass for a keyboard.
 *
 * Two more guards against the same class of jitter:
 *   · updates are coalesced into one animation frame, so a burst of scroll events costs one
 *     re-render rather than a dozen;
 *   · a change under `MIN_STEP` px is ignored, so the address bar sliding or a one-line field
 *     growing never moves the sheet. A keyboard opening or closing is always far larger.
 *
 * ⚠️ ANDROID measures through the VirtualKeyboard API instead. index.html opts into
 * `interactive-widget=overlays-content`, and on Android that stops the keyboard from resizing
 * EITHER viewport — `innerHeight - visualViewport.height` reads 0 with the keyboard fully up,
 * which is how the Journaleintrag composer sat behind it (Feldtest 09.09.). Chromium's
 * `navigator.virtualKeyboard.boundingRect` is the one place that geometry still exists. iOS lacks
 * the API, so index.html takes the key away there (Safari follows it since 27.3) and the
 * visual-viewport arithmetic stays true.
 */
/** px below which a viewport change is not a keyboard appearing or disappearing */
const MIN_STEP = 40

interface VirtualKeyboardLike extends EventTarget {
  overlaysContent: boolean
  boundingRect: DOMRectReadOnly
}

function virtualKeyboard(): VirtualKeyboardLike | undefined {
  return (navigator as Navigator & { virtualKeyboard?: VirtualKeyboardLike }).virtualKeyboard
}

/** The keyboard height RIGHT NOW — one reading, no subscription. VirtualKeyboard API first
 *  (the only truthful source under `overlays-content`), visual viewport otherwise.
 *
 *  ⚠️ The visual-viewport branch is a PROXY, not a measurement — `full height - vv.height` is
 *  «something is covering or scaling the viewport», and on iOS (the only platform that takes this
 *  branch) two things that are not a keyboard read exactly like one:
 *
 *   · a PINCH-ZOOMED page. `vv.height` is in visual pixels, so at scale 2 it is half the layout
 *     height and the arithmetic claims half the screen is keyboard — for as long as the zoom
 *     lasts. Safari grants pinch-zoom whatever the viewport meta says, and a map app gets
 *     zoomed by accident, so `× scale` is what turns that reading back into 0.
 *   · a keyboard that is CLOSING while a dialog mounts (tap «Bearbeiten» in a surface whose
 *     field had focus). The subscription starts mid-animation, its one-off first reading commits
 *     the outgoing keyboard's height, and the `focusout` that would have corrected it fired
 *     before the listener existed — so «Einsatzdaten bearbeiten» opened capped to
 *     `100dvh - kb` and stayed in the upper half of the iPad (Feldtest 10.09.).
 *
 *  Hence the focus test: no caret in a text field, no keyboard — whatever the geometry says.
 *  It is deliberately NOT applied to the VirtualKeyboard branch, which reports the real thing.
 *
 *  ⚠️ Measured from the app's FULL height (`fullViewHeight`, lib/iosKeyboard), never the live
 *  `innerHeight` (18.10.2026, the installed iPhone app — the Karte's review rounds 9–10): with the
 *  keys up, a touch makes iOS collapse `innerHeight` to the visual viewport (793 → 424, also in
 *  steps) and scroll the window by the rest, while the frame `position: fixed` is laid out in stays
 *  793 tall. `innerHeight − vv.height` then read 0 — «no keyboard» — and every Einsatz sheet left
 *  the keys mid-sentence (e2e/einsatz-keyboard.mjs). Safari tabs never collapse: there both agree. */
export function keyboardInsetNow(): number {
  const vk = virtualKeyboard()
  if (vk) return Math.max(0, Math.round(vk.boundingRect?.height ?? 0))
  const vv = window.visualViewport
  if (!vv || !isTypingTarget(document.activeElement)) return 0
  return Math.max(0, Math.round(fullViewHeight() - vv.height * (vv.scale || 1)))
}

/** How much of the LAYOUT viewport's foot is out of sight right now: from the bottom of the layout
 *  viewport (where every `position: fixed` bottom is measured from) up to the bottom of what the
 *  screen actually shows. With the VirtualKeyboard API that is the overlaid keyboard (Android does
 *  not pan under `overlays-content`); on iOS it is the keyboard LESS the pan iOS applied to reveal
 *  the caret (`offsetTop`), i.e. `full height − (offsetTop + height)`. Same focus test as
 *  `keyboardInsetNow` — no caret, no keyboard — and a pinch-zoomed page, where the band arithmetic
 *  does not hold in layout pixels, falls back to the keyboard's height as before. The layout
 *  viewport's bottom is the full height (`fullViewHeight`), for the same reason as there: the
 *  installed app's collapse shrinks `innerHeight`, not the frame the sheets stand in. */
export function keyboardFootNow(): number {
  const vk = virtualKeyboard()
  if (vk) return Math.max(0, Math.round(vk.boundingRect?.height ?? 0))
  const vv = window.visualViewport
  if (!vv || !isTypingTarget(document.activeElement)) return 0
  if (Math.abs((vv.scale || 1) - 1) > 0.01) return keyboardInsetNow()
  return Math.max(0, Math.round(fullViewHeight() - vv.offsetTop - vv.height))
}

/** Where the USABLE screen ends right now, in fixed-position coordinates — the number placement
 *  code (ComboMenu) measures «room below» against. With the VirtualKeyboard API it is the layout
 *  viewport minus the overlaid keyboard; otherwise the visual viewport's bottom edge, offsetTop
 *  included (iOS scrolls the visual viewport while aiming a caret, and fixed elements stay in
 *  LAYOUT coordinates — dropping offsetTop under-measures the room). */
export function visibleViewportBottom(): number {
  const vk = virtualKeyboard()
  if (vk) return window.innerHeight - Math.max(0, Math.round(vk.boundingRect?.height ?? 0))
  const vv = window.visualViewport
  return vv ? vv.offsetTop + vv.height : window.innerHeight
}

/** `enabled` lets a surface that stays MOUNTED while closed (the shared Sheet/Overlay, whose
 *  `open` is parent state) listen only while it is actually on screen; while disabled it reads 0. */
export function useKeyboardInset(enabled = true): number {
  const [inset, setInset] = useState(0)
  // the last value we COMMITTED, read inside the listener without re-subscribing it
  const committed = useRef(0)
  useEffect(() => {
    const vv = window.visualViewport
    const vk = virtualKeyboard()
    if (!enabled || (!vv && !vk)) return
    // idempotent, and only states what index.html's `interactive-widget=overlays-content`
    // already asked for — but the API only reports geometry once this flag is set from script
    if (vk) vk.overlaysContent = true
    let frame = 0
    const measure = () => {
      frame = 0
      const kb = keyboardInsetNow()
      // treat anything below the step as «no change» — EXCEPT the way back to 0: iOS can close
      // the keyboard in stages (or land a hair off), and a swallowed final step left a dialog
      // permanently squeezed to the top half of the screen (Feldtest 08.09., «Tastatur fehlt»)
      if (kb !== 0 && Math.abs(kb - committed.current) < MIN_STEP) return
      if (kb === committed.current) return
      committed.current = kb
      setInset(kb)
    }
    const update = () => { if (!frame) frame = requestAnimationFrame(measure) }
    // iOS does not always fire a visualViewport event for a dismissal (scroll-to-dismiss, the
    // accessory hide key inside a focus trap) — re-measure a beat after focus leaves any field,
    // once mid-animation and once after it has settled
    let late: ReturnType<typeof setTimeout>[] = []
    const onFocusOut = () => {
      late.forEach(clearTimeout)
      late = [setTimeout(update, 250), setTimeout(update, 700)]
    }
    vv?.addEventListener('resize', update)
    vv?.addEventListener('scroll', update)
    vk?.addEventListener('geometrychange', update)
    window.addEventListener('focusout', onFocusOut)
    // …and the mirror image: a field taking focus while the keyboard is ALREADY up (a sheet
    // opened out of another one, a field focused on mount) resizes no viewport, so the reading
    // that now passes the focus test above has to be asked for.
    window.addEventListener('focusin', update)
    update()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      late.forEach(clearTimeout)
      vv?.removeEventListener('resize', update)
      vv?.removeEventListener('scroll', update)
      vk?.removeEventListener('geometrychange', update)
      window.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('focusin', update)
      // a sheet that closes with the keyboard up must not reopen lifted by a stale value
      committed.current = 0
      setInset(0)
    }
  }, [enabled])
  return inset
}
